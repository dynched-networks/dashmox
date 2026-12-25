import type { CSSProperties } from 'react';
import {
  Activity,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  Cpu,
  HardDrive,
  Layers,
  MemoryStick,
  Plus,
  Server,
  Terminal,
} from 'lucide-react';
import { isNodeAcknowledgedOffline, summarizeNodeAvailability } from '../../shared/nodeHealth';
import type { ConsoleTarget } from '../../shared/console';
import type { ClusterNodeSettings } from '../../shared/settings';
import type { MigrationRun, Overview, VmInfo } from '../../shared/types';
import { formatBytes, formatPercent, formatRelative, formatUptime, pluralize, storageTypeLabel } from '../lib/format';
import { resolveGroupMembers, type VmGroup } from '../lib/groups';
import type { View } from '../lib/nav';
import { Meter, RingGauge, usageTone } from '../components/Meter';
import { StatusPill } from '../components/Status';

interface OverviewPageProps {
  overview: Overview;
  groups: VmGroup[];
  runs: MigrationRun[];
  settings: ClusterNodeSettings;
  settingsSaving: boolean;
  onSetNodeAcknowledged: (node: string, acknowledged: boolean) => void;
  onOpenConsole: (target: ConsoleTarget, label: string) => void;
  onNavigate: (view: View) => void;
  onOpenWizard: () => void;
  onMoveVmIds: (vmIds: number[]) => void;
  onOpenRun: (runId: string) => void;
}

interface GroupWithMembers extends VmGroup {
  members: VmInfo[];
}

export function OverviewPage({
  overview,
  groups,
  runs,
  settings,
  settingsSaving,
  onSetNodeAcknowledged,
  onOpenConsole,
  onNavigate,
  onOpenWizard,
  onMoveVmIds,
  onOpenRun,
}: OverviewPageProps) {
  const nodes = overview.nodes;
  const workloads = overview.vms.filter((vm) => vm.type === 'qemu' && !vm.template);
  const containers = overview.vms.filter((vm) => vm.type === 'lxc' && !vm.template);
  const runningVms = workloads.filter((vm) => vm.status === 'running').length;
  const availability = summarizeNodeAvailability(nodes, settings);
  const allOnline = availability.allOnline;
  const quorate = overview.quorum;
  const healthy = overview.nodeCount > 0 && availability.allAccountedFor && quorate !== false;
  const ackedOfflineCount = availability.acknowledgedOffline.length;
  const attentionCount = availability.needsAttention.length;

  const issueParts: string[] = [];
  if (availability.unacknowledgedOffline.length > 0) {
    issueParts.push(`offline: ${availability.unacknowledgedOffline.join(', ')}`);
  }
  if (availability.unknown.length > 0) {
    issueParts.push(`status unknown: ${availability.unknown.join(', ')}`);
  }
  const issueSentence =
    issueParts.length > 0
      ? `${issueParts[0]!.charAt(0).toUpperCase()}${issueParts[0]!.slice(1)}${issueParts
          .slice(1)
          .map((part) => `; ${part}`)
          .join('')}.`
      : '';

  const onlineAre = overview.onlineNodes === 1 ? 'is' : 'are';
  let headline: string;
  let subline: string;
  if (overview.nodeCount === 0) {
    headline = 'No nodes connected.';
    subline = 'Dashmox reached the API but did not find any cluster nodes.';
  } else if (quorate === false) {
    headline = 'Quorum is lost.';
    subline =
      ackedOfflineCount > 0
        ? `The cluster has no quorum. ${pluralize(ackedOfflineCount, 'node')} ${ackedOfflineCount === 1 ? 'is' : 'are'} offline as planned, but quorum still needs attention. Check cluster membership before you start a migration.`
        : 'The cluster has no quorum. Check cluster membership before you start a migration.';
  } else if (attentionCount > 0) {
    headline = 'Cluster needs attention.';
    const plannedNote =
      ackedOfflineCount > 0
        ? ` ${pluralize(ackedOfflineCount, 'node')} ${ackedOfflineCount === 1 ? 'is' : 'are'} offline as planned.`
        : '';
    subline = `${overview.onlineNodes} of ${overview.nodeCount} nodes ${onlineAre} online${quorate ? ' · quorum is held' : ''}. ${issueSentence}${plannedNote} Check ${attentionCount === 1 ? 'the node' : 'the nodes'} before you start a migration.`;
  } else if (quorate === null) {
    headline = 'Cluster is reachable.';
    subline =
      ackedOfflineCount > 0
        ? `${overview.onlineNodes} of ${overview.nodeCount} nodes ${onlineAre} online. ${pluralize(ackedOfflineCount, 'node')} offline as planned. Proxmox did not report quorum state.`
        : `All ${overview.nodeCount} nodes are online. Proxmox did not report quorum state.`;
  } else {
    headline = 'Quorum is holding.';
    subline =
      ackedOfflineCount > 0
        ? `${overview.onlineNodes} of ${overview.nodeCount} nodes ${onlineAre} online. ${pluralize(ackedOfflineCount, 'node')} offline as planned. The cluster is ready for work.`
        : `All ${overview.nodeCount} nodes are online and the cluster is ready for work.`;
  }
  const nodeFoot = allOnline
    ? 'Every node is reporting.'
    : attentionCount > 0
      ? ackedOfflineCount > 0 || availability.unknown.length > 0
        ? `${attentionCount === 1 ? '1 node needs attention' : `${attentionCount} nodes need attention`}${ackedOfflineCount > 0 ? ` · ${ackedOfflineCount} offline as planned.` : '.'}`
        : `${pluralize(attentionCount, 'node')} offline.`
      : ackedOfflineCount > 0
        ? `${pluralize(ackedOfflineCount, 'node')} offline as planned.`
        : 'Waiting for node data.';

  const quorumLabel = quorate === true ? 'held' : quorate === false ? 'lost' : 'not reported';
  const onlineNodeList = nodes.filter((node) => node.status === 'online');
  const totalCpuCores = onlineNodeList.reduce((sum, node) => sum + node.maxcpu, 0);
  const cpuLoad =
    totalCpuCores > 0
      ? onlineNodeList.reduce((sum, node) => sum + (node.cpu ?? 0) * node.maxcpu, 0) / totalCpuCores
      : 0;
  const totalVcpu = workloads.reduce((sum, vm) => sum + vm.maxcpu, 0);

  const totalMem = nodes.reduce((sum, node) => sum + node.maxmem, 0);
  const usedMem = nodes.reduce((sum, node) => sum + node.mem, 0);
  const memFraction = totalMem > 0 ? usedMem / totalMem : 0;
  const totalAssignedMem = workloads.reduce((sum, vm) => sum + vm.maxmem, 0);

  const storages = overview.storages;
  const totalStorage = storages.reduce((sum, storage) => sum + storage.total, 0);
  const usedStorage = storages.reduce((sum, storage) => sum + storage.used, 0);
  const freeStorage = storages.reduce((sum, storage) => sum + storage.avail, 0);
  const storageFraction = totalStorage > 0 ? usedStorage / totalStorage : 0;
  const topStorages = [...storages].sort((a, b) => b.total - a.total);

  const groupsWithMembers: GroupWithMembers[] = groups
    .map((group) => ({
      ...group,
      members: resolveGroupMembers(group, overview.vms, overview.storages),
    }))
    .filter((group) => group.members.length > 0 || group.filter !== null);
  const recentRuns = runs.slice(0, 3);

  return (
    <div className="page-stack">
      <section className={`hero hero--${healthy ? 'ok' : 'warn'}`}>
        <div className="hero__copy">
          <span className="eyebrow">
            <span className="hero__eyebrow-dot" />
            Cluster pulse{overview.mode === 'demo' ? ' · demo cluster' : ''}
          </span>
          <h2>{headline}</h2>
          <p>{subline}</p>
          <div className="hero__chips">
            <span className="chip">
              <Server size={13} />
              {overview.onlineNodes}/{overview.nodeCount} nodes online
            </span>
            {ackedOfflineCount > 0 && (
              <span className="chip chip--planned">
                <Check size={13} />
                {pluralize(ackedOfflineCount, 'node')} offline as planned
              </span>
            )}
            <span className={`chip ${quorate === false ? 'chip--alert' : ''}`}>
              <Activity size={13} />
              Quorum {quorumLabel}
            </span>
            <span className="chip">PVE {overview.version ?? 'version not reported'}</span>
          </div>
        </div>
        <div className="hero__watermark" aria-hidden="true">
          {overview.clusterName}
        </div>
        <div className="hero__orb" aria-hidden="true" />
      </section>

      <section className="kpi-grid" aria-label="Cluster summary">
        <article className="kpi">
          <header className="kpi__head">
            <span className="kpi__label">Nodes</span>
            <span className="kpi__icon">
              <Server size={16} />
            </span>
          </header>
          <div className="kpi__figure">
            <strong>{overview.onlineNodes}</strong>
            <span>/ {overview.nodeCount} online</span>
          </div>
          <div className="node-leds">
            {nodes.slice(0, 5).map((node) => {
              const online = node.status === 'online';
              const ackedOffline = isNodeAcknowledgedOffline(node, settings);
              return (
                <span
                  key={node.node}
                  className={`node-led ${ackedOffline ? 'is-acked' : ''}`}
                  title={ackedOffline ? `${node.node}: offline as planned` : `${node.node}: ${node.status}`}
                >
                  <i className={`led ${online ? 'is-on' : ackedOffline ? 'is-acked' : 'is-off'}`} />
                  {node.node}
                </span>
              );
            })}
            {nodes.length > 5 && <span className="node-led node-led--more">+{nodes.length - 5}</span>}
            {nodes.length === 0 && <span className="muted">No nodes reported</span>}
          </div>
          <p className="kpi__foot">{nodeFoot}</p>
        </article>

        <article className="kpi">
          <header className="kpi__head">
            <span className="kpi__label">Compute</span>
            <span className="kpi__icon">
              <Cpu size={16} />
            </span>
          </header>
          <div className="compute-body">
            <RingGauge value={cpuLoad} size={112} label={`Average CPU load ${formatPercent(cpuLoad)}`}>
              <strong>{formatPercent(cpuLoad)}</strong>
              <span>CPU load</span>
            </RingGauge>
            <div className="compute-stats">
              <div>
                <strong>
                  {runningVms}
                  <span> / {workloads.length}</span>
                </strong>
                <small>VMs running</small>
              </div>
              <div>
                <strong>{totalVcpu}</strong>
                <small>vCPUs assigned</small>
              </div>
              {containers.length > 0 && (
                <div>
                  <strong>
                    {containers.filter((vm) => vm.status === 'running').length}
                    <span> / {containers.length}</span>
                  </strong>
                  <small>{containers.length === 1 ? 'container up' : 'containers up'}</small>
                </div>
              )}
            </div>
          </div>
        </article>

        <article className="kpi">
          <header className="kpi__head">
            <span className="kpi__label">Memory</span>
            <span className="kpi__icon">
              <MemoryStick size={16} />
            </span>
          </header>
          <div className="kpi__figure">
            <strong>{formatPercent(memFraction)}</strong>
            <span>in use</span>
          </div>
          <Meter value={memFraction} tone={usageTone(memFraction)} label="Cluster memory usage" />
          <div className="kpi__split">
            <span>
              <b>{formatBytes(usedMem)}</b> used
            </span>
            <span>
              <b>{formatBytes(Math.max(0, totalMem - usedMem))}</b> free
            </span>
          </div>
          <p className="kpi__foot">
            {formatBytes(totalMem)} total · {formatBytes(totalAssignedMem)} assigned to VMs
          </p>
        </article>

        <article className="kpi">
          <header className="kpi__head">
            <span className="kpi__label">Storage</span>
            <span className="kpi__icon">
              <HardDrive size={16} />
            </span>
          </header>
          <div className="kpi__figure">
            <strong>{formatPercent(storageFraction)}</strong>
            <span>used</span>
          </div>
          <Meter value={storageFraction} tone={usageTone(storageFraction)} label="Cluster storage usage" />
          <div className="kpi__split">
            <span>
              <b>{formatBytes(usedStorage)}</b> used
            </span>
            <span>
              <b>{formatBytes(freeStorage)}</b> free
            </span>
          </div>
          <p className="kpi__foot">
            {pluralize(storages.length, 'datastore')} · {formatBytes(totalStorage)} managed
          </p>
        </article>
      </section>

      <div className="grid-main">
        <section className="panel">
          <header className="panel__head">
            <div>
              <span className="eyebrow">Infrastructure</span>
              <h3>Cluster nodes</h3>
            </div>
            <button type="button" className="text-link" onClick={() => onNavigate('storage')}>
              Storage map
              <ArrowUpRight size={14} />
            </button>
          </header>
          {nodes.length === 0 ? (
            <div className="mini-empty mini-empty--panel">
              <Server size={22} />
              <strong>No nodes reported.</strong>
              <span>Dashmox could not find any nodes in this cluster.</span>
            </div>
          ) : (
            <div className="node-list">
              {nodes.map((node) => {
                const online = node.status === 'online';
                const ackedOffline = isNodeAcknowledgedOffline(node, settings);
                const canAcknowledge = node.status === 'offline' && !ackedOffline;
                const memFractionNode = node.maxmem > 0 ? node.mem / node.maxmem : 0;
                return (
                  <div
                    className={`node-row ${online ? '' : ackedOffline ? 'is-acked' : 'is-offline'}`}
                    key={node.node}
                  >
                    <div className="node-row__id">
                      <span className={`led ${online ? 'is-on' : ackedOffline ? 'is-acked' : 'is-off'}`} />
                      <div>
                        <strong>{node.node}</strong>
                        <span
                          className="node-row__version"
                          title={node.version ? `Proxmox VE ${node.version}` : 'Proxmox version not reported'}
                        >
                          {node.version ? `PVE ${node.version}` : 'PVE unknown'}
                        </span>
                        <span className="node-row__state">
                          {online
                            ? `Up ${formatUptime(node.uptimeSec)}`
                            : ackedOffline
                              ? 'Offline as planned'
                              : node.status === 'offline'
                                ? 'Node offline'
                                : 'Status unknown'}
                          {ackedOffline && (
                            <em className="node-ack-tag">
                              <Check size={11} />
                              Acknowledged
                            </em>
                          )}
                          {canAcknowledge && (
                            <button
                              type="button"
                              className="node-ack-action"
                              onClick={() => onSetNodeAcknowledged(node.node, true)}
                              disabled={settingsSaving}
                              aria-label={`Acknowledge ${node.node} as offline`}
                              title="Stop warning about this offline node"
                            >
                              Acknowledge
                            </button>
                          )}
                        </span>
                      </div>
                    </div>
                    <div className="node-row__metric">
                      <div className="metric-line">
                        <span>CPU</span>
                        <b>{node.cpu !== null ? formatPercent(node.cpu) : '—'}</b>
                      </div>
                      <Meter value={node.cpu ?? 0} tone={usageTone(node.cpu ?? 0)} size="sm" label={`${node.node} CPU`} />
                    </div>
                    <div className="node-row__metric">
                      <div className="metric-line">
                        <span>Memory</span>
                        <b>
                          {formatBytes(node.mem)} / {formatBytes(node.maxmem)}
                        </b>
                      </div>
                      <Meter
                        value={memFractionNode}
                        tone={usageTone(memFractionNode)}
                        size="sm"
                        label={`${node.node} memory`}
                      />
                    </div>
                    <div className="node-row__actions">
                      {online && (
                        <button
                          type="button"
                          className="icon-btn icon-btn--sm node-console-btn"
                          onClick={() => onOpenConsole({ kind: 'node', node: node.node }, node.node)}
                          title={`Open console on ${node.node}`}
                          aria-label={`Open console on ${node.node}`}
                        >
                          <Terminal size={14} />
                        </button>
                      )}
                      <div className="node-row__guests">
                        <strong>
                          {node.runningGuests}
                          <span>/{node.guests}</span>
                        </strong>
                        <small>guests up</small>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="panel">
          <header className="panel__head">
            <div>
              <span className="eyebrow">Shortcuts</span>
              <h3>Workload groups</h3>
            </div>
            <button type="button" className="text-link" onClick={() => onNavigate('vms')}>
              Manage
              <ArrowUpRight size={14} />
            </button>
          </header>
          {groupsWithMembers.length === 0 ? (
            <div className="mini-empty mini-empty--panel">
              <Layers size={22} />
              <strong>No workload groups yet.</strong>
              <span>Group VMs the way you run them, then move their storage in one go.</span>
              <button type="button" className="btn btn--small btn--soft" onClick={() => onNavigate('vms')}>
                <Plus size={14} />
                Create a group
              </button>
            </div>
          ) : (
            <div className="group-list">
              {groupsWithMembers.slice(0, 5).map((group) => (
                <div
                  className="group-row"
                  key={group.id}
                  style={{ '--group-color': group.color } as CSSProperties}
                >
                  <span className="group-row__mark" />
                  <div className="group-row__copy">
                    <strong>
                      {group.name}
                      {group.filter && <em className="group-row__smart">Filter</em>}
                    </strong>
                    <span>
                      {pluralize(group.members.length, 'VM')} ·{' '}
                      {group.members.reduce((sum, vm) => sum + vm.maxcpu, 0)} vCPU ·{' '}
                      {formatBytes(group.members.reduce((sum, vm) => sum + vm.maxmem, 0))} RAM
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn--tiny btn--soft"
                    onClick={() => onMoveVmIds(group.members.map((vm) => vm.vmid))}
                    disabled={group.members.length === 0}
                    title={group.members.length === 0 ? 'No VMs match this filter right now.' : undefined}
                  >
                    Move
                    <ArrowRight size={13} />
                  </button>
                </div>
              ))}
              {groupsWithMembers.length > 5 && (
                <p className="panel__more">+{groupsWithMembers.length - 5} more on the Virtual machines page.</p>
              )}
            </div>
          )}
        </section>
      </div>

      <div className="grid-main">
        <section className="panel">
          <header className="panel__head">
            <div>
              <span className="eyebrow">Capacity</span>
              <h3>Storage pools</h3>
            </div>
            <button type="button" className="text-link" onClick={() => onNavigate('storage')}>
              Open storage
              <ArrowUpRight size={14} />
            </button>
          </header>
          {topStorages.length === 0 ? (
            <div className="mini-empty mini-empty--panel">
              <HardDrive size={22} />
              <strong>No storage reported.</strong>
              <span>Check that the Proxmox token can read storage status on each node.</span>
            </div>
          ) : (
            <div className="storage-rows">
              {topStorages.map((storage) => (
                <button
                  key={storage.storage}
                  type="button"
                  className="storage-row"
                  onClick={() => onNavigate('storage')}
                >
                  <span className="storage-row__icon">
                    <HardDrive size={16} />
                  </span>
                  <span className="storage-row__name">
                    <strong>{storage.storage}</strong>
                    <small>
                      {storageTypeLabel(storage.type)} · {storage.shared ? 'Shared' : 'Node-local'}
                    </small>
                  </span>
                  <span className="storage-row__meter">
                    <Meter
                      value={storage.usedFraction}
                      tone={usageTone(storage.usedFraction)}
                      size="sm"
                      label={`${storage.storage} usage`}
                    />
                    <small>
                      {formatBytes(storage.used)} of {formatBytes(storage.total)}
                    </small>
                  </span>
                  <span className="storage-row__pct">{formatPercent(storage.usedFraction)}</span>
                  <ChevronRight size={15} className="storage-row__chevron" />
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="panel">
          <header className="panel__head">
            <div>
              <span className="eyebrow">Activity</span>
              <h3>Recent migrations</h3>
            </div>
            {runs.length > 0 && (
              <button type="button" className="text-link" onClick={() => onNavigate('migrations')}>
                All runs
                <ArrowUpRight size={14} />
              </button>
            )}
          </header>
          {recentRuns.length === 0 ? (
            <div className="mini-empty mini-empty--panel">
              <ArrowLeftRight size={22} />
              <strong>No migrations yet.</strong>
              <span>Move disks to new storage or VMs to another host. Plan one VM or a whole group, review it, then follow it here.</span>
              <button type="button" className="btn btn--small btn--soft" onClick={onOpenWizard}>
                <Plus size={14} />
                Plan a migration
              </button>
            </div>
          ) : (
            <div className="run-list">
              {recentRuns.map((run) => (
                <button key={run.id} type="button" className="run-row" onClick={() => onOpenRun(run.id)}>
                  <div className="run-row__top">
                    <StatusPill
                      status={run.status}
                      pulse={run.status === 'running'}
                      label={run.cancelRequested && run.status === 'running' ? 'Stopping' : undefined}
                    />
                    <span>{formatRelative(run.createdAt)}</span>
                  </div>
                  <strong>
                    {pluralize(run.vmCount, 'VM')} → {run.kind === 'host' ? run.targetNode : run.targetStorage}
                  </strong>
                  <small>
                    {run.kind === 'host'
                      ? `Host migration · ${pluralize(run.totalDisks, 'disk')}`
                      : `Storage move · ${pluralize(run.totalDisks, 'disk')} · ${formatBytes(run.totalBytes)}`}
                  </small>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
