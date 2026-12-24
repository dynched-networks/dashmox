import type { CSSProperties } from 'react';
import {
  Activity,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  ChevronRight,
  Cpu,
  HardDrive,
  Layers,
  MemoryStick,
  Plus,
  Server,
} from 'lucide-react';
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
  onNavigate,
  onOpenWizard,
  onMoveVmIds,
  onOpenRun,
}: OverviewPageProps) {
  const nodes = overview.nodes;
  const workloads = overview.vms.filter((vm) => vm.type === 'qemu' && !vm.template);
  const containers = overview.vms.filter((vm) => vm.type === 'lxc' && !vm.template);
  const runningVms = workloads.filter((vm) => vm.status === 'running').length;
  const offlineNodes = overview.nodeCount - overview.onlineNodes;
  const allOnline = overview.nodeCount > 0 && offlineNodes === 0;
  const quorate = overview.quorum;
  const healthy = allOnline && quorate !== false;

  let headline: string;
  let subline: string;
  if (overview.nodeCount === 0) {
    headline = 'No nodes connected.';
    subline = 'Dashmox reached the API but did not find any cluster nodes.';
  } else if (quorate === false) {
    headline = 'Quorum is lost.';
    subline = 'The cluster has no quorum. Check cluster membership before you start a migration.';
  } else if (!allOnline) {
    headline = 'Cluster needs attention.';
    subline = `${overview.onlineNodes} of ${overview.nodeCount} nodes are online${quorate ? ' · quorum is held' : ''}. Check the offline node before you start a migration.`;
  } else if (quorate === null) {
    headline = 'Cluster is reachable.';
    subline = `All ${overview.nodeCount} nodes are online. Proxmox did not report quorum state.`;
  } else {
    headline = 'Quorum is holding.';
    subline = `All ${overview.nodeCount} nodes are online and the cluster is ready for work.`;
  }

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
            <span className="chip">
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
            {nodes.slice(0, 5).map((node) => (
              <span key={node.node} className="node-led" title={`${node.node}: ${node.status}`}>
                <i className={`led ${node.status === 'online' ? 'is-on' : 'is-off'}`} />
                {node.node}
              </span>
            ))}
            {nodes.length > 5 && <span className="node-led node-led--more">+{nodes.length - 5}</span>}
            {nodes.length === 0 && <span className="muted">No nodes reported</span>}
          </div>
          <p className="kpi__foot">
            {allOnline
              ? 'Every node is reporting.'
              : offlineNodes > 0
                ? `${pluralize(offlineNodes, 'node')} offline.`
                : 'Waiting for node data.'}
          </p>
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
                const memFractionNode = node.maxmem > 0 ? node.mem / node.maxmem : 0;
                return (
                  <div className={`node-row ${online ? '' : 'is-offline'}`} key={node.node}>
                    <div className="node-row__id">
                      <span className={`led ${online ? 'is-on' : 'is-off'}`} />
                      <div>
                        <strong>{node.node}</strong>
                        <span>{online ? `Up ${formatUptime(node.uptimeSec)}` : 'Node offline'}</span>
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
                    <div className="node-row__guests">
                      <strong>
                        {node.runningGuests}
                        <span>/{node.guests}</span>
                      </strong>
                      <small>guests up</small>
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
