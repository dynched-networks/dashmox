import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  HardDrive,
  Info,
  Layers,
  LoaderCircle,
  RefreshCw,
  Search,
  Server,
  X,
} from 'lucide-react';
import type {
  DiskFormat,
  HostMigrationPlan,
  HostMigrationRequest,
  HostPlanVm,
  MigrationKind,
  MigrationPlan,
  MigrationRun,
  NodeInfo,
  Overview,
  PlanRequest,
  PlanVm,
  StorageInfo,
  VmInfo,
} from '../../shared/types';
import { DEFAULT_MIGRATION_CONCURRENCY, MAX_MIGRATION_CONCURRENCY } from '../../shared/migrations';
import { ApiRequestError, api } from '../api';
import {
  diskFormatLabel,
  formatBandwidth,
  formatBytes,
  formatPercent,
  pluralize,
  storageTypeLabel,
} from '../lib/format';
import { resolveGroupMembers, type VmGroup } from '../lib/groups';
import { Meter, usageTone } from './Meter';
import { Modal } from './Modal';
import { StatusPill } from './Status';

type Step = 1 | 2 | 3;

interface MigrationWizardProps {
  initialVmIds: number[];
  initialKind?: MigrationKind;
  overview: Overview;
  groups: VmGroup[];
  onClose: () => void;
  onStarted: (run: MigrationRun) => void;
}

const STORAGE_STEPS: Array<{ id: Step; title: string; hint: string }> = [
  { id: 1, title: 'Sources', hint: 'Pick VMs or a group' },
  { id: 2, title: 'Target', hint: 'Choose storage and options' },
  { id: 3, title: 'Review', hint: 'Check the plan and run' },
];

const HOST_STEPS: Array<{ id: Step; title: string; hint: string }> = [
  { id: 1, title: 'Sources', hint: 'Pick VMs or a group' },
  { id: 2, title: 'Target host', hint: 'Choose the destination node' },
  { id: 3, title: 'Review', hint: 'Check the plan and run' },
];

function ConcurrencyField({
  id,
  kind,
  value,
  onChange,
  valid,
  valueNumber,
}: {
  id: string;
  kind: MigrationKind;
  value: string;
  onChange: (value: string) => void;
  valid: boolean;
  valueNumber: number;
}) {
  const hint = !valid
    ? null
    : valueNumber === 1
      ? kind === 'host'
        ? 'Migrates one VM at a time.'
        : 'Moves disks for one VM at a time. Disks on the same VM always move one by one.'
      : kind === 'host'
        ? `Migrates up to ${valueNumber} VMs at a time. More parallel migrations add load on both nodes.`
        : `Moves disks for up to ${valueNumber} VMs at a time. Disks on the same VM still move one by one.`;
  return (
    <div className="field">
      <label htmlFor={id}>VMs at a time</label>
      <div className="input-affix">
        <input
          id={id}
          className="input"
          type="number"
          min={1}
          max={MAX_MIGRATION_CONCURRENCY}
          step={1}
          inputMode="numeric"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={!valid}
        />
        <span>VMs</span>
      </div>
      {hint ? (
        <p className="field-hint">{hint}</p>
      ) : (
        <p className="field-error">Enter a whole number from 1 to {MAX_MIGRATION_CONCURRENCY}.</p>
      )}
    </div>
  );
}

function storageIssueForNodes(storage: StorageInfo, nodes: string[]): string | null {
  if (nodes.length === 0) return null;
  const issues: string[] = [];
  for (const node of nodes) {
    const entry = storage.nodes.find((item) => item.node === node);
    if (!entry || !entry.enabled) issues.push(`not configured on ${node}`);
    else if (!entry.active) issues.push(`inactive on ${node}`);
    else if (!entry.content.includes('images')) issues.push(`does not hold VM disks on ${node}`);
  }
  if (issues.length === 0) return null;
  const unique = [...new Set(issues)];
  return unique.slice(0, 2).join(', ') + (unique.length > 2 ? ` +${unique.length - 2} more` : '');
}

function hostNodeIssue(node: NodeInfo, selectedVms: VmInfo[]): string | null {
  if (node.status === 'offline') return 'Node is offline';
  if (node.status !== 'online') return 'Node status is unknown';
  if (selectedVms.length > 0 && selectedVms.every((vm) => vm.node === node.node)) {
    return 'All selected VMs are already on this node';
  }
  return null;
}

function isLiveVm(vm: { status: string }): boolean {
  return vm.status === 'running' || vm.status === 'paused';
}

function ReviewVm({ vm }: { vm: PlanVm }) {
  const moves = vm.disks.filter((disk) => disk.action === 'move').length;
  return (
    <article className={`plan-vm ${vm.blockers.length > 0 ? 'has-blocker' : ''}`}>
      <header className="plan-vm__head">
        <div className="plan-vm__id">
          <span className="plan-vm__avatar">{vm.name.slice(0, 2).toUpperCase()}</span>
          <div>
            <strong>{vm.name}</strong>
            <span>
              VM {vm.vmid} · {vm.node || 'no node'} · {vm.template ? 'template' : vm.type === 'lxc' ? 'container' : vm.status}
            </span>
          </div>
        </div>
        <span className="plan-vm__count">
          {vm.disks.length > 0 ? `${moves} of ${pluralize(vm.disks.length, 'disk')} move` : 'No disks'}
        </span>
      </header>
      {vm.disks.length > 0 && (
        <div className="plan-disks">
          {vm.disks.map((disk) => (
            <div key={disk.key} className={`plan-disk ${disk.action === 'skip' ? 'is-skip' : ''}`}>
              <div className="plan-disk__key">
                <span className="mono-chip">{disk.key}</span>
                {disk.unused && <span className="tiny-tag">unused</span>}
              </div>
              <div className="plan-disk__route">
                <span>{disk.sourceStorage}</span>
                <ArrowRight size={13} />
                <strong>{disk.targetStorage}</strong>
              </div>
              <span className="plan-disk__size">{formatBytes(disk.sizeBytes)}</span>
              <span className={`action-tag action-tag--${disk.action}`}>{disk.action === 'move' ? 'Move' : 'Skip'}</span>
              {(disk.warning || disk.reason) && <p className="plan-disk__note">{disk.warning ?? disk.reason}</p>}
            </div>
          ))}
        </div>
      )}
      {vm.blockers.map((blocker) => (
        <p key={blocker} className="plan-vm__blocker">
          <AlertOctagon size={14} />
          {blocker}
        </p>
      ))}
    </article>
  );
}

function ReviewHostVm({ vm, targetNode }: { vm: HostPlanVm; targetNode: string }) {
  const route = vm.node && vm.node !== targetNode ? `${vm.node} → ${targetNode}` : vm.node || 'no node';
  const kindLabel = vm.template ? 'template' : vm.type === 'lxc' ? 'container' : vm.status;
  return (
    <article
      className={`plan-vm ${vm.blockers.length > 0 ? 'has-blocker' : ''} ${vm.action === 'skip' ? 'is-skip' : ''}`}
    >
      <header className="plan-vm__head">
        <div className="plan-vm__id">
          <span className="plan-vm__avatar">{vm.name.slice(0, 2).toUpperCase()}</span>
          <div>
            <strong>{vm.name}</strong>
            <span>
              VM {vm.vmid} · {kindLabel} · {route}
            </span>
          </div>
        </div>
        <span className="plan-vm__count">
          {vm.action === 'skip'
            ? 'Already here'
            : vm.disks.length > 0
              ? `${pluralize(vm.disks.length, 'disk')} · ${formatBytes(vm.totalBytes)}`
              : 'No disks'}
        </span>
      </header>
      {vm.action === 'skip' ? (
        <p className="plan-vm__skip">
          <Check size={14} />
          {vm.reason}
        </p>
      ) : (
        vm.disks.length > 0 && (
          <div className="plan-disks">
            {vm.disks.map((disk) => {
              const tone = disk.shared === true ? 'ok' : disk.shared === false ? 'danger' : 'muted';
              const tag = disk.shared === true ? 'shared' : disk.shared === false ? 'node-local' : 'unverified';
              return (
                <div key={disk.key} className={`plan-disk plan-disk--host ${disk.shared === false ? 'is-bad' : ''}`}>
                  <div className="plan-disk__key">
                    <span className="mono-chip">{disk.key}</span>
                    {disk.unused && <span className="tiny-tag">unused</span>}
                  </div>
                  <div className="plan-disk__route">
                    <strong>{disk.sourceStorage}</strong>
                    <span className={`share-tag share-tag--${tone}`}>{tag}</span>
                  </div>
                  <span className="plan-disk__size">{formatBytes(disk.sizeBytes)}</span>
                </div>
              );
            })}
          </div>
        )
      )}
      {vm.blockers.map((blocker) => (
        <p key={blocker} className="plan-vm__blocker">
          <AlertOctagon size={14} />
          {blocker}
        </p>
      ))}
    </article>
  );
}

export function MigrationWizard({
  initialVmIds,
  initialKind = 'storage',
  overview,
  groups,
  onClose,
  onStarted,
}: MigrationWizardProps) {
  const selectable = useMemo(
    () => overview.vms.filter((vm) => vm.type === 'qemu' && !vm.template).sort((a, b) => a.vmid - b.vmid),
    [overview.vms],
  );
  const initialSelection = useMemo(() => {
    const allowed = new Set(selectable.map((vm) => vm.vmid));
    return initialVmIds.filter((id) => allowed.has(id));
  }, [initialVmIds, selectable]);

  const [kind, setKind] = useState<MigrationKind>(initialKind);
  const [step, setStep] = useState<Step>(1);
  const [selected, setSelected] = useState<Set<number>>(() => new Set(initialSelection));
  const [search, setSearch] = useState('');
  const [targetStorage, setTargetStorage] = useState('');
  const [targetNode, setTargetNode] = useState('');
  const [deleteSource, setDeleteSource] = useState(true);
  const [format, setFormat] = useState<DiskFormat>('auto');
  const [bwlimit, setBwlimit] = useState('');
  const [concurrency, setConcurrency] = useState(String(DEFAULT_MIGRATION_CONCURRENCY));
  const [planNonce, setPlanNonce] = useState(0);
  const [plan, setPlan] = useState<MigrationPlan | null>(null);
  const [hostPlan, setHostPlan] = useState<HostMigrationPlan | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  // Only QEMU VMs make sense as move sources, so containers and templates do not enter the selection.
  const selectedVms = selectable.filter((vm) => selected.has(vm.vmid));
  const selectedKey = selectedVms.map((vm) => vm.vmid).sort((a, b) => a - b).join(',');
  const selectedNodes = [...new Set(selectedVms.map((vm) => vm.node))];

  // Prune stale IDs if the cluster inventory changes while the wizard is open.
  useEffect(() => {
    setSelected((previous) => {
      const allowed = new Set(selectable.map((vm) => vm.vmid));
      const next = new Set([...previous].filter((id) => allowed.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [selectable]);

  const groupOptions = groups
    .map((group) => ({
      group,
      vms: resolveGroupMembers(group, overview.vms),
    }))
    .filter((item) => item.vms.length > 0);

  const visibleVms = selectable.filter((vm) => {
    const query = search.trim().toLowerCase();
    if (!query) return true;
    return (
      vm.name.toLowerCase().includes(query) ||
      String(vm.vmid).includes(query) ||
      vm.node.toLowerCase().includes(query) ||
      vm.tags.some((tag) => tag.toLowerCase().includes(query))
    );
  });
  const allVisibleSelected = visibleVms.length > 0 && visibleVms.every((vm) => selected.has(vm.vmid));

  const selectedStorage = overview.storages.find((storage) => storage.storage === targetStorage) ?? null;
  const targetIssue = selectedStorage ? storageIssueForNodes(selectedStorage, selectedNodes) : null;
  const targetOptions = overview.storages
    .map((storage) => ({ storage, issue: storageIssueForNodes(storage, selectedNodes) }))
    .sort((a, b) => Number(Boolean(a.issue)) - Number(Boolean(b.issue)) || b.storage.avail - a.storage.avail);

  const nodeOptions = overview.nodes
    .map((node) => {
      const selectedHere = selectedVms.filter((vm) => vm.node === node.node).length;
      return { node, selectedHere, issue: hostNodeIssue(node, selectedVms) };
    })
    .sort((a, b) => Number(Boolean(a.issue)) - Number(Boolean(b.issue)) || a.node.node.localeCompare(b.node.node));
  const selectedNodeOption = nodeOptions.find((item) => item.node.node === targetNode) ?? null;
  const targetNodeIssue = !targetNode
    ? 'Choose an online target node'
    : selectedNodeOption
      ? selectedNodeOption.issue
      : 'Node is not available';

  const bwNumber = Number(bwlimit);
  const bwValid = bwlimit.trim() === '' || (Number.isFinite(bwNumber) && bwNumber >= 0);
  const bwlimitMiB = bwlimit.trim() !== '' && bwValid && bwNumber > 0 ? bwNumber : null;
  const concurrencyNumber = Number(concurrency);
  const concurrencyValid =
    concurrency.trim() !== '' &&
    Number.isInteger(concurrencyNumber) &&
    concurrencyNumber >= 1 &&
    concurrencyNumber <= MAX_MIGRATION_CONCURRENCY;
  const concurrencyValue = concurrencyValid ? concurrencyNumber : DEFAULT_MIGRATION_CONCURRENCY;
  const canBuildStorage = Boolean(selectedKey && targetStorage && !targetIssue && bwValid && concurrencyValid);
  const canBuildHost = Boolean(
    selectedKey && targetNode && selectedNodeOption && !targetNodeIssue && bwValid && concurrencyValid,
  );
  const canBuildRequest = kind === 'host' ? canBuildHost : canBuildStorage;
  const selectedLiveCount = selectedVms.filter(isLiveVm).length;
  const steps = kind === 'host' ? HOST_STEPS : STORAGE_STEPS;

  const changeKind = (next: MigrationKind): void => {
    if (next === kind || starting) return;
    setKind(next);
    setStep(1);
    setPlan(null);
    setHostPlan(null);
    setPlanError(null);
    setPlanLoading(false);
  };

  const toggleVm = (vmid: number): void => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(vmid)) next.delete(vmid);
      else next.add(vmid);
      return next;
    });
  };

  const toggleAllVisible = (): void => {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const vm of visibleVms) {
        if (allVisibleSelected) next.delete(vm.vmid);
        else next.add(vm.vmid);
      }
      return next;
    });
  };

  const groupIsSelected = (vms: VmInfo[]): boolean => vms.every((vm) => selected.has(vm.vmid));
  const toggleGroup = (vms: VmInfo[]): void => {
    const remove = groupIsSelected(vms);
    setSelected((previous) => {
      const next = new Set(previous);
      for (const vm of vms) {
        if (remove) next.delete(vm.vmid);
        else next.add(vm.vmid);
      }
      return next;
    });
  };

  // Build or rebuild the plan whenever the review step is entered or its inputs change.
  useEffect(() => {
    if (step !== 3) return;
    const vmIds = selectedKey ? selectedKey.split(',').map(Number) : [];
    let cancelled = false;

    if (kind === 'storage') {
      if (!canBuildStorage || vmIds.length === 0 || !targetStorage) {
        setPlan(null);
        setHostPlan(null);
        setPlanError('Choose a valid target storage and options before building the plan.');
        setPlanLoading(false);
        return;
      }
      const request: PlanRequest = {
        vmIds,
        targetStorage,
        format,
        deleteSource,
        bwlimitMiB,
        concurrency: concurrencyValue,
      };
      setPlan(null);
      setHostPlan(null);
      setPlanError(null);
      setPlanLoading(true);
      api
        .planMigration(request)
        .then((result) => {
          if (!cancelled) setPlan(result);
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          if (error instanceof ApiRequestError) {
            setPlanError(error.message);
            if (error.plan) setPlan(error.plan);
          } else {
            setPlanError(error instanceof Error ? error.message : 'Could not build the plan.');
          }
        })
        .finally(() => {
          if (!cancelled) setPlanLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }

    if (!canBuildHost || vmIds.length === 0 || !targetNode) {
      setPlan(null);
      setHostPlan(null);
      setPlanError('Choose a valid target node and options before building the plan.');
      setPlanLoading(false);
      return;
    }
    setPlan(null);
    setHostPlan(null);
    setPlanError(null);
    setPlanLoading(true);
    api
      .planHostMigration({ vmIds, targetNode, bwlimitMiB, concurrency: concurrencyValue })
      .then((result) => {
        if (!cancelled) setHostPlan(result);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (error instanceof ApiRequestError) {
          setPlanError(error.message);
          if (error.hostPlan) setHostPlan(error.hostPlan);
        } else {
          setPlanError(error instanceof Error ? error.message : 'Could not build the plan.');
        }
      })
      .finally(() => {
        if (!cancelled) setPlanLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    step,
    kind,
    planNonce,
    selectedKey,
    targetStorage,
    targetNode,
    format,
    deleteSource,
    bwlimitMiB,
    concurrencyValue,
    canBuildStorage,
    canBuildHost,
  ]);

  const handleClose = (): void => {
    if (!starting) onClose();
  };

  const startMigration = async (): Promise<void> => {
    if (starting || !canBuildRequest) return;
    const vmIds = selectedKey ? selectedKey.split(',').map(Number) : [];
    if (vmIds.length === 0) return;

    let storageRequest: PlanRequest | null = null;
    let hostRequest: HostMigrationRequest | null = null;
    if (kind === 'storage') {
      if (!plan?.canStart || !targetStorage) return;
      storageRequest = { vmIds, targetStorage, format, deleteSource, bwlimitMiB, concurrency: concurrencyValue };
    } else {
      if (!hostPlan?.canStart || !targetNode) return;
      hostRequest = { vmIds, targetNode, bwlimitMiB, concurrency: concurrencyValue };
    }

    setStarting(true);
    setPlanError(null);
    try {
      const run =
        kind === 'storage'
          ? await api.startMigration(storageRequest!)
          : await api.startHostMigration(hostRequest!);
      onStarted(run);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setPlanError(error.message);
        if (error.plan) setPlan(error.plan);
        if (error.hostPlan) setHostPlan(error.hostPlan);
      } else {
        setPlanError(error instanceof Error ? error.message : 'Could not start the migration.');
      }
      setStarting(false);
    }
  };

  const canVisitStep = (candidate: Step): boolean => {
    if (candidate === 1) return true;
    if (candidate === 2) return selectedKey.length > 0;
    return canBuildRequest;
  };

  const demo = overview.mode === 'demo';
  const runningCount = selectedVms.filter((vm) => vm.status === 'running').length;
  const movingVmCount = plan ? plan.vms.filter((vm) => vm.disks.some((disk) => disk.action === 'move')).length : 0;

  return (
    <Modal open onClose={handleClose} className="wizard" label="New migration">
      <div className="wizard__shell">
        <aside className="wizard__rail">
          <div className="wizard__rail-head">
            <span className="eyebrow">Migration</span>
            <h2>{kind === 'host' ? 'Move VMs between hosts' : 'Move disks by workload'}</h2>
          </div>

          <div className="wizard-kind" role="group" aria-label="Migration type">
            <button
              type="button"
              className={kind === 'storage' ? 'is-active' : ''}
              onClick={() => changeKind('storage')}
              aria-pressed={kind === 'storage'}
              disabled={starting}
              title="Move VM disks to another storage"
            >
              <HardDrive size={14} />
              Storage move
            </button>
            <button
              type="button"
              className={kind === 'host' ? 'is-active' : ''}
              onClick={() => changeKind('host')}
              aria-pressed={kind === 'host'}
              disabled={starting}
              title="Migrate VMs to another node"
            >
              <Server size={14} />
              Host migration
            </button>
          </div>

          <ol className="wizard-steps">
            {steps.map((item) => {
              const active = step === item.id;
              const done = step > item.id;
              const visitable = canVisitStep(item.id);
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className={`wizard-step ${active ? 'is-active' : ''} ${done ? 'is-done' : ''}`}
                    onClick={() => {
                      if (visitable && !starting) setStep(item.id);
                    }}
                    disabled={!visitable || active || starting}
                    aria-current={active ? 'step' : undefined}
                  >
                    <span className="wizard-step__num">{done ? <Check size={14} /> : item.id}</span>
                    <span className="wizard-step__copy">
                      <strong>{item.title}</strong>
                      <small>{item.hint}</small>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>

          <div className="wizard__summary">
            <span className="mini-label">Run summary</span>
            <dl>
              <div>
                <dt>Sources</dt>
                <dd>{selectedVms.length > 0 ? pluralize(selectedVms.length, 'VM') : 'None yet'}</dd>
              </div>
              {kind === 'storage' ? (
                <>
                  <div>
                    <dt>Target</dt>
                    <dd>{targetStorage || 'Not chosen'}</dd>
                  </div>
                  <div>
                    <dt>Source disks</dt>
                    <dd>{deleteSource ? 'Delete after copy' : 'Keep as unused'}</dd>
                  </div>
                  <div>
                    <dt>Format</dt>
                    <dd>{diskFormatLabel(format)}</dd>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <dt>Target node</dt>
                    <dd>{targetNode || 'Not chosen'}</dd>
                  </div>
                  <div>
                    <dt>Disks</dt>
                    <dd>Shared storage only</dd>
                  </div>
                  <div>
                    <dt>Bandwidth</dt>
                    <dd>{formatBandwidth(bwlimitMiB)}</dd>
                  </div>
                </>
              )}
              <div>
                <dt>VMs at once</dt>
                <dd>{concurrencyValue}</dd>
              </div>
            </dl>
          </div>

          <div className={`wizard__mode ${demo ? 'wizard__mode--demo' : 'wizard__mode--live'}`}>
            <Info size={15} />
            <span>
              {demo
                ? 'Demo sandbox: moves are simulated and reset when the server restarts.'
                : 'Live cluster: confirmed moves call the Proxmox API on your real VMs.'}
            </span>
          </div>
        </aside>

        <section className="wizard__main">
          <button
            type="button"
            className="icon-btn wizard__close"
            onClick={handleClose}
            disabled={starting}
            aria-label="Close migration wizard"
          >
            <X size={18} />
          </button>

          <div className="wizard__content">
            {step === 1 && (
              <>
                <header className="step-head">
                  <span className="eyebrow">Step 1 · Sources</span>
                  <h2>What should move?</h2>
                  <p>
                    Pick individual VMs, or start from a saved workload group. Anything already on the target is skipped
                    automatically.
                  </p>
                </header>

                {groupOptions.length > 0 && (
                  <div className="wizard-block">
                    <div className="wizard-block__head">
                      <h3>
                        <Layers size={15} />
                        Workload groups
                      </h3>
                      <span>Tap a group to add or remove all its VMs</span>
                    </div>
                    <div className="quick-groups">
                      {groupOptions.map(({ group, vms }) => {
                        const active = groupIsSelected(vms);
                        return (
                          <button
                            key={group.id}
                            type="button"
                            className={`quick-group ${active ? 'is-active' : ''}`}
                            style={{ '--group-color': group.color } as CSSProperties}
                            onClick={() => toggleGroup(vms)}
                            aria-pressed={active}
                            title={group.description || group.name}
                          >
                            <span className="quick-group__dot" />
                            <span className="quick-group__copy">
                              <strong>{group.name}</strong>
                              <small>{pluralize(vms.length, 'VM')}</small>
                            </span>
                            <span className="quick-group__indicator">{active && <Check size={13} />}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className={`wizard-block wizard-block--vms ${visibleVms.length === 0 ? 'is-empty' : ''}`}>
                  <div className="wizard-block__head">
                    <h3>
                      <Server size={15} />
                      Virtual machines
                      <span className="count-badge">{selectedVms.length} selected</span>
                    </h3>
                    <button type="button" className="text-link" onClick={toggleAllVisible} disabled={visibleVms.length === 0}>
                      {allVisibleSelected ? 'Clear visible' : 'Select all visible'}
                    </button>
                  </div>
                  <div className="search-box">
                    <Search size={16} />
                    <input
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                      placeholder="Search by name, ID, node, or tag"
                      aria-label="Search VMs"
                    />
                  </div>
                  <div className="pick-list">
                    {visibleVms.length === 0 ? (
                      <div className="mini-empty">No VMs match this search.</div>
                    ) : (
                      visibleVms.map((vm) => {
                        const checked = selected.has(vm.vmid);
                        return (
                          <label key={vm.vmid} className={`pick-row ${checked ? 'is-checked' : ''}`}>
                            <input type="checkbox" checked={checked} onChange={() => toggleVm(vm.vmid)} />
                            <span className="check-box">
                              <Check size={13} />
                            </span>
                            <span className="pick-row__identity">
                              <strong>{vm.name}</strong>
                              <span>VM {vm.vmid}</span>
                            </span>
                            <span className="node-chip">{vm.node}</span>
                            <span className="pick-row__spec">
                              {vm.maxcpu} vCPU · {formatBytes(vm.maxmem)}
                            </span>
                            <StatusPill status={vm.status} />
                          </label>
                        );
                      })
                    )}
                  </div>
                  <p className="field-hint">Containers and templates are not listed. Dashmox migrations currently support QEMU VMs only.</p>
                </div>
              </>
            )}

            {step === 2 && kind === 'storage' && (
              <>
                <header className="step-head">
                  <span className="eyebrow">Step 2 · Target</span>
                  <h2>Where should it land?</h2>
                  <p>Choose a storage that accepts VM disks on every node in your selection.</p>
                </header>

                <div className="wizard-block">
                  <div className="wizard-block__head">
                    <h3>
                      <HardDrive size={15} />
                      Target storage
                    </h3>
                    <span>
                      {selectedNodes.length > 0
                        ? `${pluralize(selectedNodes.length, 'node')} · ${selectedNodes.join(', ')}`
                        : 'No nodes selected'}
                    </span>
                  </div>
                  <div className="target-grid">
                    {targetOptions.map(({ storage, issue }) => {
                      const active = targetStorage === storage.storage;
                      return (
                        <button
                          key={storage.storage}
                          type="button"
                          disabled={Boolean(issue)}
                          className={`target-card ${active ? 'is-active' : ''} ${issue ? 'is-disabled' : ''}`}
                          onClick={() => setTargetStorage(storage.storage)}
                          aria-pressed={active}
                        >
                          <span className="target-card__top">
                            <span className="target-card__name">
                              <strong>{storage.storage}</strong>
                              <span>
                                {storageTypeLabel(storage.type)} · {storage.shared ? 'Shared' : 'Node-local'}
                              </span>
                            </span>
                            <span className="target-card__radio">{active && <Check size={14} />}</span>
                          </span>
                          <Meter value={storage.usedFraction} tone={usageTone(storage.usedFraction)} size="sm" />
                          <span className="target-card__meta">
                            <span>
                              <b>{formatBytes(storage.avail)}</b> free
                            </span>
                            <span>
                              {formatPercent(storage.usedFraction)} used of {formatBytes(storage.total)}
                            </span>
                          </span>
                          {issue && (
                            <span className="target-card__issue">
                              <AlertTriangle size={13} />
                              {issue}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {selectedStorage && targetIssue && (
                    <div className="notice notice--danger">
                      <AlertOctagon size={16} />
                      <div>
                        <strong>Pick another target.</strong> {targetStorage} cannot be used for this selection: {targetIssue}.
                      </div>
                    </div>
                  )}
                </div>

                <div className="wizard-block">
                  <div className="wizard-block__head">
                    <h3>Move options</h3>
                    <span>Applied to every disk in this plan</span>
                  </div>
                  <div className="option-grid">
                    <div className="field option-grid__wide">
                      <label>Source disks after each copy</label>
                      <div className="choice-row">
                        <button
                          type="button"
                          className={`choice ${deleteSource ? 'is-active' : ''}`}
                          onClick={() => setDeleteSource(true)}
                          aria-pressed={deleteSource}
                        >
                          <strong>Delete source</strong>
                          <small>Frees old space. Snapshots can block this in Proxmox.</small>
                        </button>
                        <button
                          type="button"
                          className={`choice ${!deleteSource ? 'is-active' : ''}`}
                          onClick={() => setDeleteSource(false)}
                          aria-pressed={!deleteSource}
                        >
                          <strong>Keep source</strong>
                          <small>Leaves old volumes as unused disks. Keeps using space.</small>
                        </button>
                      </div>
                    </div>

                    <div className="field option-grid__wide">
                      <label>Target format</label>
                      <div className="segmented segmented--four segmented--wide">
                        {(['auto', 'raw', 'qcow2', 'vmdk'] as DiskFormat[]).map((option) => (
                          <button
                            key={option}
                            type="button"
                            className={format === option ? 'is-active' : ''}
                            onClick={() => setFormat(option)}
                            aria-pressed={format === option}
                          >
                            {diskFormatLabel(option)}
                          </button>
                        ))}
                      </div>
                      <p className="field-hint">Auto lets Proxmox pick the best format for the target.</p>
                    </div>

                    <div className="field">
                      <label htmlFor="bwlimit">Bandwidth cap</label>
                      <div className="input-affix">
                        <input
                          id="bwlimit"
                          className="input"
                          type="number"
                          min={0}
                          step={1}
                          inputMode="numeric"
                          placeholder="Unlimited"
                          value={bwlimit}
                          onChange={(event) => setBwlimit(event.target.value)}
                          aria-invalid={!bwValid}
                        />
                        <span>MiB/s</span>
                      </div>
                      {bwValid ? (
                        <p className="field-hint">Blank or 0 means no explicit limit.</p>
                      ) : (
                        <p className="field-error">Enter zero or a positive number.</p>
                      )}
                    </div>

                    <ConcurrencyField
                      id="concurrency"
                      kind="storage"
                      value={concurrency}
                      onChange={setConcurrency}
                      valid={concurrencyValid}
                      valueNumber={concurrencyValue}
                    />
                  </div>
                </div>

                {!deleteSource && (
                  <div className="notice notice--warn">
                    <AlertTriangle size={16} />
                    <div>
                      <strong>Old disks will keep using space.</strong> With Keep source on, Proxmox copies each disk and leaves
                      the original volume on its old storage as an unused disk.
                    </div>
                  </div>
                )}
                {runningCount > 0 && (
                  <div className="notice notice--info">
                    <Info size={16} />
                    <div>
                      <strong>{pluralize(runningCount, 'running VM')} will copy live.</strong> Proxmox keeps these VMs online
                      while it copies their disks. Moves add I/O load and may take longer.
                    </div>
                  </div>
                )}
              </>
            )}

            {step === 2 && kind === 'host' && (
              <>
                <header className="step-head">
                  <span className="eyebrow">Step 2 · Target host</span>
                  <h2>Which node should host them?</h2>
                  <p>Choose an online node. VMs already on that node are skipped, and every disk must use shared storage.</p>
                </header>

                <div className="wizard-block">
                  <div className="wizard-block__head">
                    <h3>
                      <Server size={15} />
                      Target node
                    </h3>
                    <span>
                      {selectedVms.length > 0
                        ? `${pluralize(selectedVms.length, 'VM')} · ${pluralize(selectedNodes.length, 'source node')}`
                        : 'No VMs selected'}
                    </span>
                  </div>
                  <div className="target-grid">
                    {nodeOptions.map(({ node, issue, selectedHere }) => {
                      const active = targetNode === node.node;
                      const memFraction = node.maxmem > 0 ? node.mem / node.maxmem : 0;
                      const cpuFraction = node.cpu ?? 0;
                      return (
                        <button
                          key={node.node}
                          type="button"
                          disabled={Boolean(issue)}
                          className={`target-card ${active ? 'is-active' : ''} ${issue ? 'is-disabled' : ''}`}
                          onClick={() => setTargetNode(node.node)}
                          aria-pressed={active}
                        >
                          <span className="target-card__top">
                            <span className="target-card__name">
                              <strong>{node.node}</strong>
                              <span>
                                {node.status === 'online' ? 'Online' : node.status === 'offline' ? 'Offline' : 'Status unknown'} ·{' '}
                                {node.runningGuests}/{node.guests} guests up · {node.maxcpu} cores
                              </span>
                            </span>
                            <span className="target-card__radio">{active && <Check size={14} />}</span>
                          </span>
                          <div className="node-card__bars">
                            <span>
                              <small>CPU</small>
                              <Meter value={cpuFraction} tone={usageTone(cpuFraction)} size="sm" label={`${node.node} CPU`} />
                            </span>
                            <span>
                              <small>Memory</small>
                              <Meter
                                value={memFraction}
                                tone={usageTone(memFraction)}
                                size="sm"
                                label={`${node.node} memory`}
                              />
                            </span>
                          </div>
                          <span className="target-card__meta">
                            <span>
                              <b>{node.cpu !== null ? formatPercent(node.cpu) : '—'}</b> CPU
                            </span>
                            <span>
                              <b>{formatBytes(node.mem)}</b> used of {formatBytes(node.maxmem)}
                            </span>
                          </span>
                          {selectedHere > 0 && !issue && (
                            <span className="target-card__note">
                              {selectedHere === selectedVms.length
                                ? 'All selected VMs are here'
                                : `${selectedHere} of ${selectedVms.length} selected VMs already here · skipped`}
                            </span>
                          )}
                          {issue && (
                            <span className="target-card__issue">
                              <AlertTriangle size={13} />
                              {issue}
                            </span>
                          )}
                        </button>
                      );
                    })}
                    {nodeOptions.length === 0 && <div className="mini-empty">No cluster nodes are available.</div>}
                  </div>
                  {targetNode && targetNodeIssue && (
                    <div className="notice notice--danger">
                      <AlertOctagon size={16} />
                      <div>
                        <strong>Pick another target node.</strong> {targetNode} cannot be used for this selection:{' '}
                        {targetNodeIssue.charAt(0).toLowerCase() + targetNodeIssue.slice(1)}.
                      </div>
                    </div>
                  )}
                </div>

                <div className="wizard-block">
                  <div className="wizard-block__head">
                    <h3>Move options</h3>
                    <span>Applied to every VM in this plan</span>
                  </div>
                  <div className="option-grid">
                    <div className="field">
                      <label htmlFor="bwlimit-host">Bandwidth cap</label>
                      <div className="input-affix">
                        <input
                          id="bwlimit-host"
                          className="input"
                          type="number"
                          min={0}
                          step={1}
                          inputMode="numeric"
                          placeholder="Unlimited"
                          value={bwlimit}
                          onChange={(event) => setBwlimit(event.target.value)}
                          aria-invalid={!bwValid}
                        />
                        <span>MiB/s</span>
                      </div>
                      {bwValid ? (
                        <p className="field-hint">Blank or 0 means no explicit limit.</p>
                      ) : (
                        <p className="field-error">Enter zero or a positive number.</p>
                      )}
                    </div>

                    <ConcurrencyField
                      id="concurrency-host"
                      kind="host"
                      value={concurrency}
                      onChange={setConcurrency}
                      valid={concurrencyValid}
                      valueNumber={concurrencyValue}
                    />
                  </div>
                </div>

                <div className="notice notice--info">
                  <Info size={16} />
                  <div>
                    <strong>Shared storage is required.</strong> Every disk on the selected VMs must be on shared storage, and
                    the target node must be able to use that storage. Dashmox blocks the plan if a VM has a disk on node-local
                    storage.
                  </div>
                </div>

                {selectedVms.length > 0 && (
                  <div className="notice notice--info">
                    <Info size={16} />
                    <div>
                      {selectedLiveCount > 0 ? (
                        <>
                          <strong>{pluralize(selectedLiveCount, 'running VM')} will migrate live.</strong> Proxmox copies memory
                          while the VM stays online. Expect a short network pause and extra load on both nodes.
                          {selectedVms.length > selectedLiveCount
                            ? ` ${pluralize(selectedVms.length - selectedLiveCount, 'stopped VM')} will migrate offline.`
                            : ''}
                        </>
                      ) : (
                        <>
                          <strong>Stopped VMs migrate offline.</strong> Proxmox moves the VM configuration to the target node.
                          Shared disks stay in place.
                        </>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}

            {step === 3 && (
              <>
                <header className="step-head">
                  <span className="eyebrow">Step 3 · Review</span>
                  <h2>Check the plan before it runs.</h2>
                  <p>Dashmox re-reads the cluster when you open this step and again when you press start.</p>
                </header>

                {planLoading && !plan && !hostPlan && (
                  <div className="plan-loading">
                    <LoaderCircle size={22} className="spin" />
                    <div>
                      <strong>{kind === 'host' ? 'Checking nodes, shared storage, and disks…' : 'Checking storage, space, and disks…'}</strong>
                      <span>Reading fresh cluster facts for {pluralize(selectedVms.length, 'VM')}.</span>
                    </div>
                  </div>
                )}

                {planError && (
                  <div className="notice notice--danger" role="alert">
                    <AlertOctagon size={16} />
                    <div>
                      <strong>The plan could not be completed.</strong> {planError}
                    </div>
                  </div>
                )}

                {kind === 'storage' && plan && (
                  <>
                    <div className={`verdict ${plan.canStart ? 'verdict--ok' : 'verdict--blocked'}`}>
                      <span className="verdict__icon">
                        {plan.canStart ? <CheckCircle2 size={22} /> : <AlertOctagon size={22} />}
                      </span>
                      <div>
                        <strong>{plan.canStart ? 'Plan is ready.' : 'Plan has blockers.'}</strong>
                        <p>
                          {plan.canStart
                            ? `${pluralize(plan.movableDisks, 'disk')} across ${pluralize(movingVmCount, 'VM')} will move to ${plan.targetStorage}.`
                            : 'Fix the blockers below, go back to adjust the options, or rebuild the plan.'}
                        </p>
                      </div>
                    </div>

                    <div className="review-stats">
                      <div className="review-stat">
                        <span>VMs moving</span>
                        <strong>{movingVmCount}</strong>
                      </div>
                      <div className="review-stat">
                        <span>Disks to move</span>
                        <strong>{plan.movableDisks}</strong>
                      </div>
                      <div className="review-stat">
                        <span>Data to copy</span>
                        <strong>{formatBytes(plan.totalBytes)}</strong>
                      </div>
                      <div className="review-stat">
                        <span>Already on target</span>
                        <strong>{plan.skippedDisks}</strong>
                      </div>
                    </div>

                    {plan.blockers.length > 0 && (
                      <div className="notice notice--danger">
                        <AlertOctagon size={16} />
                        <div>
                          <strong>Blockers</strong>
                          <ul>
                            {plan.blockers.map((blocker) => (
                              <li key={blocker}>{blocker}</li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    )}

                    {plan.warnings.length > 0 && (
                      <div className="notice notice--warn">
                        <AlertTriangle size={16} />
                        <div>
                          <strong>Warnings</strong>
                          <ul>
                            {plan.warnings.map((warning) => (
                              <li key={warning}>{warning}</li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    )}

                    <div className="plan-list">
                      {plan.vms.map((vm) => (
                        <ReviewVm key={vm.vmid} vm={vm} />
                      ))}
                    </div>

                    {plan.canStart && (
                      <div className="run-note">
                        <Info size={15} />
                        <span>
                          {demo
                            ? concurrencyValue === 1
                              ? 'Demo run: moves are simulated one VM at a time and update demo storage usage.'
                              : `Demo run: moves are simulated for up to ${concurrencyValue} VMs at a time and update demo storage usage.`
                            : concurrencyValue === 1
                              ? 'Dashmox moves disks for one VM at a time and starts no new moves after a failure. Follow progress on the Migrations page.'
                              : `Dashmox moves disks for up to ${concurrencyValue} VMs at a time. Disks on the same VM move one by one. After a failure, no new moves start. Follow progress on the Migrations page.`}
                        </span>
                      </div>
                    )}
                  </>
                )}

                {kind === 'host' && hostPlan && (
                  <>
                    <div className={`verdict ${hostPlan.canStart ? 'verdict--ok' : 'verdict--blocked'}`}>
                      <span className="verdict__icon">
                        {hostPlan.canStart ? <CheckCircle2 size={22} /> : <AlertOctagon size={22} />}
                      </span>
                      <div>
                        <strong>{hostPlan.canStart ? 'Plan is ready.' : 'Plan has blockers.'}</strong>
                        <p>
                          {hostPlan.canStart
                            ? `${pluralize(hostPlan.movableVms, 'VM')} will move to ${hostPlan.targetNode}${
                                hostPlan.skippedVms > 0
                                  ? `, and ${pluralize(hostPlan.skippedVms, 'VM')} already there will be skipped`
                                  : ''
                              }.`
                            : 'Fix the blockers below, go back to adjust the options, or rebuild the plan.'}
                        </p>
                      </div>
                    </div>

                    <div className="review-stats">
                      <div className="review-stat">
                        <span>VMs moving</span>
                        <strong>{hostPlan.movableVms}</strong>
                      </div>
                      <div className="review-stat">
                        <span>Already on target</span>
                        <strong>{hostPlan.skippedVms}</strong>
                      </div>
                      <div className="review-stat">
                        <span>Shared disks</span>
                        <strong>{hostPlan.totalDisks}</strong>
                      </div>
                      <div className="review-stat">
                        <span>Shared data</span>
                        <strong>{formatBytes(hostPlan.totalBytes)}</strong>
                      </div>
                    </div>

                    {hostPlan.blockers.length > 0 && (
                      <div className="notice notice--danger">
                        <AlertOctagon size={16} />
                        <div>
                          <strong>Blockers</strong>
                          <ul>
                            {hostPlan.blockers.map((blocker) => (
                              <li key={blocker}>{blocker}</li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    )}

                    {hostPlan.warnings.length > 0 && (
                      <div className="notice notice--warn">
                        <AlertTriangle size={16} />
                        <div>
                          <strong>Warnings</strong>
                          <ul>
                            {hostPlan.warnings.map((warning) => (
                              <li key={warning}>{warning}</li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    )}

                    {hostPlan.canStart && hostPlan.liveVms > 0 && (
                      <div className="notice notice--info">
                        <Info size={16} />
                        <div>
                          <strong>
                            {hostPlan.liveVms} of {pluralize(hostPlan.movableVms, 'VM')}{' '}
                            {hostPlan.liveVms === 1 ? 'migrates' : 'migrate'} live.
                          </strong>{' '}
                          Proxmox copies memory to {hostPlan.targetNode} while the VM stays online.
                        </div>
                      </div>
                    )}

                    <div className="plan-list">
                      {hostPlan.vms.map((vm) => (
                        <ReviewHostVm key={vm.vmid} vm={vm} targetNode={hostPlan.targetNode} />
                      ))}
                    </div>

                    {hostPlan.canStart && (
                      <div className="run-note">
                        <Info size={15} />
                        <span>
                          {demo
                            ? concurrencyValue === 1
                              ? 'Demo run: host migrations are simulated one VM at a time and update demo VM node placement. With shared storage, Proxmox moves the VM configuration and live memory, not disk data.'
                              : `Demo run: host migrations are simulated for up to ${concurrencyValue} VMs at a time and update demo VM node placement. With shared storage, Proxmox moves the VM configuration and live memory, not disk data.`
                            : concurrencyValue === 1
                              ? 'Dashmox migrates one VM at a time and starts no new migrations after a failure. With shared storage, Proxmox moves the VM configuration and live memory, not disk data. Follow progress on the Migrations page.'
                              : `Dashmox migrates up to ${concurrencyValue} VMs at a time. After a failure, no new migrations start. With shared storage, Proxmox moves the VM configuration and live memory, not disk data. Follow progress on the Migrations page.`}
                        </span>
                      </div>
                    )}
                  </>
                )}

                {!planLoading && !(kind === 'storage' ? plan : hostPlan) && !planError && (
                  <div className="mini-empty">No plan yet. Use Rebuild plan to try again.</div>
                )}
              </>
            )}
          </div>

          <footer className="wizard__foot">
            <div className="wizard__foot-left">
              {step === 1 && <span className="foot-note">Nothing changes until you press start.</span>}
              {step === 2 && (
                <button type="button" className="btn btn--ghost" onClick={() => setStep(1)}>
                  <ArrowLeft size={15} />
                  Back
                </button>
              )}
              {step === 3 && (
                <>
                  <button type="button" className="btn btn--ghost" onClick={() => setStep(2)} disabled={starting}>
                    <ArrowLeft size={15} />
                    Back
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost"
                    onClick={() => setPlanNonce((value) => value + 1)}
                    disabled={planLoading || starting}
                  >
                    <RefreshCw size={15} className={planLoading ? 'spin' : ''} />
                    Rebuild plan
                  </button>
                </>
              )}
            </div>
            <div className="wizard__foot-right">
              {step === 1 && (
                <>
                  <button type="button" className="btn btn--ghost" onClick={handleClose}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => setStep(2)}
                    disabled={selectedVms.length === 0}
                  >
                    Continue to target
                    <ArrowRight size={15} />
                  </button>
                </>
              )}
              {step === 2 && (
                <>
                  <button type="button" className="btn btn--ghost" onClick={handleClose}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => setStep(3)}
                    disabled={!canBuildRequest}
                  >
                    Review plan
                    <ArrowRight size={15} />
                  </button>
                </>
              )}
              {step === 3 && (
                <button
                  type="button"
                  className="btn btn--primary btn--start"
                  onClick={() => void startMigration()}
                  disabled={
                    starting ||
                    planLoading ||
                    !(kind === 'storage' ? plan?.canStart : hostPlan?.canStart) ||
                    !canBuildRequest
                  }
                >
                  {starting ? <LoaderCircle size={16} className="spin" /> : <ArrowRight size={16} />}
                  {starting
                    ? 'Starting run…'
                    : kind === 'host'
                      ? hostPlan && hostPlan.movableVms > 0
                        ? `Migrate ${pluralize(hostPlan.movableVms, 'VM')}`
                        : 'Start migration'
                      : plan && plan.movableDisks > 0
                        ? `Start moving ${pluralize(plan.movableDisks, 'disk')}`
                        : 'Start migration'}
                </button>
              )}
            </div>
          </footer>
        </section>
      </div>
    </Modal>
  );
}
