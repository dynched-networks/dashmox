import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, Check, Info, Search, Trash2, X } from 'lucide-react';
import type { StorageInfo, VmInfo } from '../../shared/types';
import {
  EMPTY_GROUP_FILTER,
  cloneGroupFilter,
  filterMatchingVms,
  isFilterActive,
  normalizeGroupFilter,
  type GroupFilter,
  type GroupFilterStatus,
  type GroupFilterStorageMode,
  type GroupFilterStorageScope,
} from '../../shared/groupFilter';
import { GROUP_COLORS, type VmGroup } from '../lib/groups';
import { Modal } from './Modal';
import { StatusPill } from './Status';

export interface GroupDraft {
  name: string;
  description: string;
  color: string;
  vmIds: number[];
  filter: GroupFilter | null;
}

interface GroupEditorProps {
  open: boolean;
  group: VmGroup | null;
  vms: VmInfo[];
  storages: StorageInfo[];
  nodes: string[];
  onClose: () => void;
  onSave: (draft: GroupDraft) => void;
  onRequestDelete: (group: VmGroup) => void;
}

type MembershipMode = 'manual' | 'filter';

const STORAGE_MODE_OPTIONS: Array<{ value: GroupFilterStorageMode; label: string }> = [
  { value: 'any', label: 'Uses any of' },
  { value: 'all', label: 'Uses all of' },
  { value: 'none', label: 'Does not use' },
];

const STORAGE_SCOPE_OPTIONS: Array<{ value: GroupFilterStorageScope; label: string }> = [
  { value: 'any', label: 'Any sharing' },
  { value: 'shared', label: 'Shared storage only' },
  { value: 'local', label: 'Uses node-local storage' },
];

const STATUS_OPTIONS: Array<{ value: GroupFilterStatus; label: string }> = [
  { value: 'any', label: 'Any status' },
  { value: 'running', label: 'Running' },
  { value: 'stopped', label: 'Stopped' },
  { value: 'paused', label: 'Paused' },
];

function vmStorageLabel(vm: VmInfo): string {
  if (!vm.storagesKnown) return 'storage not read';
  if (vm.storages.length === 0) return 'no disks';
  return vm.storages.join(', ');
}

export function GroupEditor({
  open,
  group,
  vms,
  storages,
  nodes,
  onClose,
  onSave,
  onRequestDelete,
}: GroupEditorProps) {
  const selectable = useMemo(
    () => vms.filter((vm) => vm.type === 'qemu' && !vm.template).sort((a, b) => a.vmid - b.vmid),
    [vms],
  );
  const selectableRef = useRef(selectable);
  selectableRef.current = selectable;

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState<string>(GROUP_COLORS[0]!);
  const [mode, setMode] = useState<MembershipMode>('manual');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [filter, setFilter] = useState<GroupFilter>(() => cloneGroupFilter(EMPTY_GROUP_FILTER));
  const [search, setSearch] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  // Reset the form only when the editor opens or switches to another group.
  // Overview polling replaces the vms array, which must not wipe edits in progress.
  useEffect(() => {
    if (!open) return;
    const allowed = new Set(selectableRef.current.map((vm) => vm.vmid));
    setName(group?.name ?? '');
    setDescription(group?.description ?? '');
    setColor(group?.color ?? GROUP_COLORS[0]!);
    setMode(group?.filter ? 'filter' : 'manual');
    setFilter(group?.filter ? cloneGroupFilter(group.filter) : cloneGroupFilter(EMPTY_GROUP_FILTER));
    setSelected(new Set((group?.vmIds ?? []).filter((id) => allowed.has(id))));
    setSearch('');
    setFormError(null);
  }, [open, group?.id]);

  const storageOptions = useMemo(() => {
    const byName = new Map<string, { name: string; shared: boolean | null }>();
    for (const storage of storages) {
      byName.set(storage.storage, { name: storage.storage, shared: storage.shared });
    }
    for (const vm of selectable) {
      for (const storageName of vm.storages) {
        if (!byName.has(storageName)) byName.set(storageName, { name: storageName, shared: null });
      }
    }
    // Keep saved values visible so a rule for a storage that disappeared can still be removed.
    for (const storageName of filter.storages) {
      if (!byName.has(storageName)) byName.set(storageName, { name: storageName, shared: null });
    }
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [storages, selectable, filter.storages]);

  const nodeOptions = useMemo(() => {
    const names = new Set<string>(nodes);
    for (const vm of selectable) if (vm.node) names.add(vm.node);
    for (const name of filter.nodes) names.add(name);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [nodes, selectable, filter.nodes]);

  const tagOptions = useMemo(
    () => [...new Set([...selectable.flatMap((vm) => vm.tags), ...filter.tags])].sort((a, b) => a.localeCompare(b)),
    [selectable, filter.tags],
  );

  const poolOptions = useMemo(() => {
    const names = new Set<string>(filter.pools);
    for (const vm of selectable) if (vm.pool) names.add(vm.pool);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [selectable, filter.pools]);

  const matched = useMemo(() => filterMatchingVms(selectable, filter, storages), [selectable, filter, storages]);
  const filterActive = isFilterActive(filter);

  const visible = selectable.filter((vm) => {
    const query = search.trim().toLowerCase();
    if (!query) return true;
    return (
      vm.name.toLowerCase().includes(query) ||
      String(vm.vmid).includes(query) ||
      vm.node.toLowerCase().includes(query) ||
      vm.tags.some((tag) => tag.toLowerCase().includes(query))
    );
  });
  const allVisibleSelected = visible.length > 0 && visible.every((vm) => selected.has(vm.vmid));

  const changeMode = (next: MembershipMode): void => {
    if (next === mode) return;
    if (next === 'manual' && isFilterActive(filter) && selected.size === 0) {
      // Carry the filter result into manual selection so the user can fine-tune it.
      setSelected(new Set(matched.map((vm) => vm.vmid)));
    }
    setMode(next);
    setFormError(null);
  };

  const clearFilter = (): void => {
    setFilter(cloneGroupFilter(EMPTY_GROUP_FILTER));
    setFormError(null);
  };

  const setFilterField = <K extends keyof GroupFilter>(key: K, value: GroupFilter[K]): void => {
    setFilter((previous) => ({ ...previous, [key]: value }));
    setFormError(null);
  };

  const toggleFilterValue = (key: 'storages' | 'nodes' | 'tags' | 'pools', value: string): void => {
    setFilter((previous) => {
      const current = previous[key];
      const next = current.includes(value) ? current.filter((item) => item !== value) : [...current, value];
      return { ...previous, [key]: next };
    });
    setFormError(null);
  };

  const toggleVm = (vmid: number): void => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(vmid)) next.delete(vmid);
      else next.add(vmid);
      return next;
    });
    setFormError(null);
  };

  const toggleAllVisible = (): void => {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const vm of visible) {
        if (allVisibleSelected) next.delete(vm.vmid);
        else next.add(vm.vmid);
      }
      return next;
    });
    setFormError(null);
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setFormError('Give the group a name.');
      return;
    }
    if (mode === 'filter') {
      const normalized = normalizeGroupFilter(filter);
      if (!isFilterActive(normalized)) {
        setFormError('Add at least one filter rule.');
        return;
      }
      onSave({
        name: trimmed,
        description: description.trim(),
        color,
        vmIds: [],
        filter: normalized,
      });
      return;
    }
    const ids = selectable.filter((vm) => selected.has(vm.vmid)).map((vm) => vm.vmid);
    if (ids.length === 0) {
      setFormError('Pick at least one VM for this group.');
      return;
    }
    onSave({ name: trimmed, description: description.trim(), color, vmIds: ids, filter: null });
  };

  const vmRowCopy = (vm: VmInfo) => (
    <span className="vm-cell__name">
      <strong>{vm.name}</strong>
      <span className={vm.storagesKnown ? undefined : 'is-warn'} title={vmStorageLabel(vm)}>
        #{vm.vmid} · {vmStorageLabel(vm)}
      </span>
    </span>
  );

  return (
    <Modal open={open} onClose={onClose} className="group-editor" label={group ? 'Edit workload group' : 'New workload group'}>
      <header className="panel-head">
        <div>
          <span className="eyebrow">Workload group</span>
          <h2>{group ? 'Edit group' : 'Group VMs by workload'}</h2>
          <p>Groups are shortcuts for plans. Pick VMs, or save a filter that keeps the group up to date. They do not change anything in Proxmox.</p>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close group editor">
          <X size={18} />
        </button>
      </header>

      <form onSubmit={submit}>
        <div className="group-editor__body">
          <div className="form-row">
            <div className="field">
              <label htmlFor="group-name">Name</label>
              <input
                id="group-name"
                className="input"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setFormError(null);
                }}
                placeholder="e.g. Production core"
                maxLength={48}
                autoFocus
              />
            </div>
            <div className="field field--color">
              <label>Color</label>
              <div className="color-picker" role="group" aria-label="Group color">
                {GROUP_COLORS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={`color-dot ${color === option ? 'is-active' : ''}`}
                    style={{ background: option }}
                    onClick={() => setColor(option)}
                    aria-label={`Use group color ${option}`}
                    aria-pressed={color === option}
                  >
                    {color === option && <Check size={13} />}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="field">
            <label htmlFor="group-desc">
              Description <span className="optional">optional</span>
            </label>
            <input
              id="group-desc"
              className="input"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="What belongs in this group?"
              maxLength={140}
            />
          </div>

          <div className="field">
            <div className="group-editor__vms-head">
              <label>
                {mode === 'filter' ? 'Group rules' : 'VMs in this group'}{' '}
                <span className={`count-badge ${mode === 'filter' && filterActive ? 'count-badge--strong' : ''}`}>
                  {mode === 'filter' ? `${matched.length} of ${selectable.length} match` : `${selected.size} selected`}
                </span>
              </label>
              {mode === 'manual' ? (
                <button type="button" className="text-link" onClick={toggleAllVisible}>
                  {allVisibleSelected ? 'Clear visible' : 'Select all visible'}
                </button>
              ) : (
                filterActive && (
                  <button type="button" className="text-link" onClick={clearFilter}>
                    Clear rules
                  </button>
                )
              )}
            </div>

            <div className="group-editor__mode">
              <div className="segmented" role="group" aria-label="How this group picks VMs">
                <button
                  type="button"
                  className={mode === 'manual' ? 'is-active' : ''}
                  onClick={() => changeMode('manual')}
                  aria-pressed={mode === 'manual'}
                >
                  Pick VMs
                </button>
                <button
                  type="button"
                  className={mode === 'filter' ? 'is-active' : ''}
                  onClick={() => changeMode('filter')}
                  aria-pressed={mode === 'filter'}
                  title="Save rules that keep this group up to date"
                >
                  Use filters
                </button>
              </div>
              <p className="field-hint">
                {mode === 'filter'
                  ? 'Filter groups update by themselves when VMs and storage change.'
                  : 'Pick the exact VMs to keep in this group.'}
              </p>
            </div>

            {mode === 'manual' ? (
              <>
                <div className="search-box search-box--sm">
                  <Search size={15} />
                  <input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Search by name, ID, node, or tag"
                    aria-label="Search VMs"
                  />
                </div>
                <div className="vm-checklist">
                  {visible.length === 0 ? (
                    <div className="mini-empty">No VMs match this search.</div>
                  ) : (
                    visible.map((vm) => {
                      const checked = selected.has(vm.vmid);
                      return (
                        <label key={vm.vmid} className={`check-row ${checked ? 'is-checked' : ''}`}>
                          <input type="checkbox" checked={checked} onChange={() => toggleVm(vm.vmid)} />
                          <span className="check-box">
                            <Check size={13} />
                          </span>
                          {vmRowCopy(vm)}
                          <span className="node-chip">{vm.node}</span>
                          <StatusPill status={vm.status} />
                        </label>
                      );
                    })
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="filter-builder">
                  <div className="filter-rule">
                    <div className="filter-rule__head">
                      <span className="filter-rule__title">Storage in use</span>
                      <select
                        className="select"
                        aria-label="Storage match mode"
                        value={filter.storageMode}
                        onChange={(event) => setFilterField('storageMode', event.target.value as GroupFilterStorageMode)}
                      >
                        {STORAGE_MODE_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="filter-chips" role="group" aria-label="Storage devices in use">
                      {storageOptions.length === 0 ? (
                        <span className="filter-rule__note">No storage reported.</span>
                      ) : (
                        storageOptions.map((storage) => {
                          const active = filter.storages.includes(storage.name);
                          const sharingLabel =
                            storage.shared === true ? 'shared' : storage.shared === false ? 'local' : 'unknown';
                          return (
                            <button
                              key={storage.name}
                              type="button"
                              className={`filter-chip ${active ? 'is-active' : ''}`}
                              onClick={() => toggleFilterValue('storages', storage.name)}
                              aria-pressed={active}
                              title={`${storage.name}: ${sharingLabel} storage`}
                            >
                              {storage.name}
                              <small>{sharingLabel}</small>
                            </button>
                          );
                        })
                      )}
                    </div>
                    <p className="field-hint">
                      Matches the storage devices that hold the VM&apos;s disks (including unused disks), ISOs, or cloud-init disks
                      from current cluster data.
                    </p>
                  </div>

                  <div className="filter-rule">
                    <div className="filter-rule__head">
                      <span className="filter-rule__title">Storage sharing</span>
                      <select
                        className="select"
                        aria-label="Storage sharing rule"
                        value={filter.storageScope}
                        onChange={(event) => setFilterField('storageScope', event.target.value as GroupFilterStorageScope)}
                      >
                        {STORAGE_SCOPE_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <p className="field-hint">
                      Shared storage only keeps VMs whose disks and attached media all use shared storage. Node-local matches VMs
                      with at least one node-local storage.
                    </p>
                  </div>

                  <div className="filter-rule">
                    <div className="filter-rule__head">
                      <span className="filter-rule__title">Node</span>
                      <span className="filter-rule__note">
                        {filter.nodes.length > 0 ? `${filter.nodes.length} selected` : 'Any node'}
                      </span>
                    </div>
                    <div className="filter-chips" role="group" aria-label="Filter by node">
                      {nodeOptions.map((node) => {
                        const active = filter.nodes.includes(node);
                        return (
                          <button
                            key={node}
                            type="button"
                            className={`filter-chip ${active ? 'is-active' : ''}`}
                            onClick={() => toggleFilterValue('nodes', node)}
                            aria-pressed={active}
                          >
                            {node}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="filter-rule">
                    <div className="filter-rule__head">
                      <span className="filter-rule__title">Power state</span>
                      <select
                        className="select"
                        aria-label="Power state rule"
                        value={filter.status}
                        onChange={(event) => setFilterField('status', event.target.value as GroupFilterStatus)}
                      >
                        {STATUS_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {tagOptions.length > 0 && (
                    <div className="filter-rule">
                      <div className="filter-rule__head">
                        <span className="filter-rule__title">Tags</span>
                        <span className="filter-rule__note">
                          {filter.tags.length > 0 ? `${filter.tags.length} selected · match any` : 'Any tag'}
                        </span>
                      </div>
                      <div className="filter-chips" role="group" aria-label="Filter by tag">
                        {tagOptions.map((tag) => {
                          const active = filter.tags.includes(tag);
                          return (
                            <button
                              key={tag}
                              type="button"
                              className={`filter-chip ${active ? 'is-active' : ''}`}
                              onClick={() => toggleFilterValue('tags', tag)}
                              aria-pressed={active}
                            >
                              {tag}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {poolOptions.length > 0 && (
                    <div className="filter-rule">
                      <div className="filter-rule__head">
                        <span className="filter-rule__title">Pool</span>
                        <span className="filter-rule__note">
                          {filter.pools.length > 0 ? `${filter.pools.length} selected · match any` : 'Any pool'}
                        </span>
                      </div>
                      <div className="filter-chips" role="group" aria-label="Filter by pool">
                        {poolOptions.map((pool) => {
                          const active = filter.pools.includes(pool);
                          return (
                            <button
                              key={pool}
                              type="button"
                              className={`filter-chip ${active ? 'is-active' : ''}`}
                              onClick={() => toggleFilterValue('pools', pool)}
                              aria-pressed={active}
                            >
                              {pool}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {!filterActive && (
                  <p className="filter-empty-note">
                    <Info size={13} />
                    <span>No rules yet. Every VM matches this preview. Add at least one rule to save a filter group.</span>
                  </p>
                )}

                <div className="group-editor__vms-head filter-preview__head">
                  <label>
                    Matching VMs <span className="count-badge">{matched.length} of {selectable.length}</span>
                  </label>
                  <span className="filter-rule__note">Live preview</span>
                </div>
                <div className="vm-checklist" role="group" aria-label="Matching VMs preview">
                  {matched.length === 0 ? (
                    <div className="mini-empty">
                      No VMs match these rules right now. You can still save the group; it will update when a VM matches.
                    </div>
                  ) : (
                    matched.map((vm) => (
                      <div key={vm.vmid} className="check-row match-row">
                        <span className="check-box" aria-hidden="true">
                          <Check size={13} />
                        </span>
                        {vmRowCopy(vm)}
                        <span className="node-chip">{vm.node}</span>
                        <StatusPill status={vm.status} />
                      </div>
                    ))
                  )}
                </div>
              </>
            )}

            <p className="field-hint">Containers and templates are hidden: migrations only support QEMU virtual machines.</p>
          </div>

          {formError && (
            <div className="form-error" role="alert">
              <AlertTriangle size={15} />
              {formError}
            </div>
          )}
        </div>

        <footer className="panel-foot panel-foot--split">
          <div>
            {group && (
              <button
                type="button"
                className="btn btn--ghost btn--small btn--danger-ghost"
                onClick={() => onRequestDelete(group)}
              >
                <Trash2 size={14} />
                Delete group
              </button>
            )}
          </div>
          <div className="panel-foot__actions">
            <button type="button" className="btn btn--ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn--primary">
              {group ? 'Save changes' : 'Create group'}
            </button>
          </div>
        </footer>
      </form>
    </Modal>
  );
}
