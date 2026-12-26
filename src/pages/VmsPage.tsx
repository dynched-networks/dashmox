import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  ArrowLeftRight,
  Layers,
  Pencil,
  Plus,
  Search,
  Server,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { ConsoleTarget } from '../../shared/console';
import { deleteGuestBlockers } from '../../shared/deletions';
import type { Overview, VmInfo } from '../../shared/types';
import { ApiRequestError, api } from '../api';
import { formatBytes, formatUptime, pluralize } from '../lib/format';
import { newGroupId, resolveGroupMembers, type VmGroup } from '../lib/groups';
import type { ToastKind } from '../components/Toasts';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { DeleteGuestsDialog } from '../components/DeleteGuestsDialog';
import { GroupEditor, type GroupDraft } from '../components/GroupEditor';
import { Meter, usageTone } from '../components/Meter';
import { StatusPill } from '../components/Status';

interface VmsPageProps {
  overview: Overview;
  groups: VmGroup[];
  onGroupsChange: (groups: VmGroup[]) => void;
  onMoveVmIds: (ids: number[]) => void;
  onMigrateVmIds: (ids: number[]) => void;
  onGuestsDeleted: () => void;
  onOpenConsole: (target: ConsoleTarget, label: string) => void;
  notify: (kind: ToastKind, title: string, message?: string) => void;
}

type StatusFilter = 'all' | 'running' | 'stopped';

function isMovable(vm: VmInfo): boolean {
  return vm.type === 'qemu' && !vm.template;
}

export function VmsPage({
  overview,
  groups,
  onGroupsChange,
  onMoveVmIds,
  onMigrateVmIds,
  onGuestsDeleted,
  onOpenConsole,
  notify,
}: VmsPageProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [nodeFilter, setNodeFilter] = useState('all');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<VmGroup | null>(null);
  const [deletingGroup, setDeletingGroup] = useState<VmGroup | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteErrors, setDeleteErrors] = useState<string[]>([]);

  const guestIds = useMemo(() => new Set(overview.vms.map((vm) => vm.vmid)), [overview.vms]);

  // Drop selected IDs that are no longer in the inventory when cluster data refreshes.
  useEffect(() => {
    setSelected((previous) => {
      const next = new Set([...previous].filter((id) => guestIds.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [guestIds]);

  const selectedVms = useMemo(
    () => overview.vms.filter((vm) => selected.has(vm.vmid)).sort((a, b) => a.vmid - b.vmid),
    [overview.vms, selected],
  );
  const selectedIds = selectedVms.map((vm) => vm.vmid);
  const allSelectedMovable = selectedVms.length > 0 && selectedVms.every(isMovable);
  const moveDisabledReason = allSelectedMovable
    ? undefined
    : 'Moves support QEMU VMs only. Unselect containers and templates to move them.';
  const nodeStatuses = useMemo(
    () => new Map(overview.nodes.map((node) => [node.node, node.status])),
    [overview.nodes],
  );
  // Block the delete before it starts when the current inventory already shows a problem.
  const deleteBlockers = useMemo(
    () =>
      selectedVms.flatMap((vm) =>
        deleteGuestBlockers({
          vmid: vm.vmid,
          name: vm.name,
          node: vm.node,
          type: vm.type,
          status: vm.status,
          lock: null,
          nodeStatus: nodeStatuses.get(vm.node) ?? 'unknown',
        }),
      ),
    [selectedVms, nodeStatuses],
  );

  const workloads = overview.vms.filter(isMovable);
  const running = workloads.filter((vm) => vm.status === 'running').length;
  const containers = overview.vms.filter((vm) => vm.type === 'lxc' && !vm.template).length;
  const templates = overview.vms.filter((vm) => vm.template).length;

  const filtered = overview.vms.filter((vm) => {
    if (nodeFilter !== 'all' && vm.node !== nodeFilter) return false;
    if (statusFilter === 'running' && vm.status !== 'running') return false;
    if (statusFilter === 'stopped' && vm.status === 'running') return false;
    const query = search.trim().toLowerCase();
    if (!query) return true;
    return (
      vm.name.toLowerCase().includes(query) ||
      String(vm.vmid).includes(query) ||
      vm.node.toLowerCase().includes(query) ||
      (vm.pool ?? '').toLowerCase().includes(query) ||
      vm.tags.some((tag) => tag.toLowerCase().includes(query))
    );
  });

  // The header checkbox keeps the move workflow: it ticks visible QEMU VMs that are not templates.
  // Containers and templates can still be ticked on their own row to delete them.
  const visibleMovable = filtered.filter(isMovable);
  const allVisibleSelected = visibleMovable.length > 0 && visibleMovable.every((vm) => selected.has(vm.vmid));
  const nodeNames = overview.nodes.map((node) => node.node);

  const toggleSelected = (vmid: number): void => {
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
      for (const vm of visibleMovable) {
        if (allVisibleSelected) next.delete(vm.vmid);
        else next.add(vm.vmid);
      }
      return next;
    });
  };

  const groupMembers = (group: VmGroup): VmInfo[] => resolveGroupMembers(group, overview.vms);
  const groupMemberIds = new Map(
    groups.map((group) => [group.id, new Set(groupMembers(group).map((vm) => vm.vmid))] as const),
  );

  const openNewGroup = (): void => {
    setEditingGroup(null);
    setEditorOpen(true);
  };

  const openEditGroup = (group: VmGroup): void => {
    setEditingGroup(group);
    setEditorOpen(true);
  };

  const closeEditor = (): void => {
    setEditorOpen(false);
    setEditingGroup(null);
  };

  const handleSaveGroup = (draft: GroupDraft): void => {
    const now = new Date().toISOString();
    const saved: VmGroup = editingGroup
      ? { ...editingGroup, ...draft, updatedAt: now }
      : { id: newGroupId(), ...draft, createdAt: now, updatedAt: now };
    onGroupsChange(
      editingGroup ? groups.map((group) => (group.id === editingGroup.id ? saved : group)) : [...groups, saved],
    );
    const count = resolveGroupMembers(saved, overview.vms).length;
    notify(
      'success',
      editingGroup ? 'Group updated' : 'Group created',
      `${draft.name} · ${pluralize(count, 'VM')}`,
    );
    closeEditor();
  };

  const requestDeleteFromEditor = (group: VmGroup): void => {
    closeEditor();
    setDeletingGroup(group);
  };

  const confirmDeleteGroup = (): void => {
    if (!deletingGroup) return;
    onGroupsChange(groups.filter((group) => group.id !== deletingGroup.id));
    notify('info', 'Group deleted', `${deletingGroup.name}. Its VMs were not changed.`);
    setDeletingGroup(null);
  };

  const openDeleteGuests = (): void => {
    setDeleteErrors([]);
    setDeleteOpen(true);
  };

  const closeDeleteGuests = (): void => {
    if (deleting) return;
    setDeleteOpen(false);
    setDeleteErrors([]);
  };

  const confirmDeleteGuests = async (): Promise<void> => {
    if (deleting || deleteBlockers.length > 0 || selectedIds.length === 0) return;
    setDeleting(true);
    setDeleteErrors([]);
    try {
      const { results } = await api.deleteGuests(selectedIds);
      const deleted = results.filter((result) => result.ok);
      const failed = results.filter((result) => !result.ok);
      const warned = deleted.filter((result) => result.warning);
      const deletedIds = new Set(deleted.map((result) => result.vmid));
      if (deletedIds.size > 0) {
        setSelected((previous) => new Set([...previous].filter((id) => !deletedIds.has(id))));
        onGuestsDeleted();
      }
      if (failed.length > 0) {
        // Keep the failed guests selected so you can check the list and try again.
        setDeleteErrors(failed.map((result) => `${result.name} (${result.vmid}): ${result.error ?? 'Delete failed.'}`));
        notify(
          'error',
          failed.length === 1 ? 'Guest was not deleted' : `${failed.length} guests were not deleted`,
          deleted.length > 0
            ? `${deleted.length} ${deleted.length === 1 ? 'guest was' : 'guests were'} deleted before the error.`
            : undefined,
        );
        return;
      }
      setDeleteOpen(false);
      notify(
        'success',
        deleted.length === 1 ? `${deleted[0]!.name} deleted` : `${deleted.length} guests deleted`,
        warned.length > 0
          ? `Proxmox finished ${warned.length === 1 ? 'one delete' : `${warned.length} deletes`} with warnings. Check the task log in Proxmox.`
          : 'All attached disks were removed from storage.',
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not delete the selected guests.';
      const blockers = error instanceof ApiRequestError ? (error.blockers ?? []) : [];
      setDeleteErrors(blockers.length > 0 ? blockers : [message]);
      notify('error', 'Guests were not deleted', message);
    } finally {
      setDeleting(false);
    }
  };

  // Close the dialog when a refresh removes every guest in it.
  useEffect(() => {
    if (deleteOpen && !deleting && selectedVms.length === 0) {
      setDeleteOpen(false);
      setDeleteErrors([]);
    }
  }, [deleteOpen, deleting, selectedVms.length]);

  return (
    <div className="page-stack">
      <section className="page-lead">
        <div>
          <span className="eyebrow">Fleet</span>
          <h2>Every guest, one screen.</h2>
          <p>Browse cluster guests, shape workload groups, and move disks or whole VMs between hosts without opening Proxmox.</p>
        </div>
        <div className="lead-stats">
          <div>
            <strong>{running}</strong>
            <span>running</span>
          </div>
          <div>
            <strong>{workloads.length - running}</strong>
            <span>stopped</span>
          </div>
          <div>
            <strong>{workloads.length}</strong>
            <span>VMs</span>
          </div>
          {(containers > 0 || templates > 0) && (
            <div>
              <strong>{containers + templates}</strong>
              <span>CT / templates</span>
            </div>
          )}
        </div>
      </section>

      <section className="groups-section">
        <div className="section-head">
          <div>
            <span className="eyebrow">Workload groups</span>
            <h2>Move VMs the way you run them.</h2>
            <p>Save a set of VMs, then plan a storage move or host migration for the whole group at once.</p>
          </div>
          <button type="button" className="btn btn--secondary" onClick={openNewGroup}>
            <Plus size={16} />
            New group
          </button>
        </div>

        {groups.length === 0 ? (
          <div className="groups-empty">
            <span className="groups-empty__icon">
              <Layers size={22} />
            </span>
            <div>
              <strong>No workload groups yet.</strong>
              <p>Create a group like “Production core” to move all its disks in one plan.</p>
            </div>
            <button type="button" className="btn btn--soft" onClick={openNewGroup}>
              <Plus size={15} />
              Create a group
            </button>
          </div>
        ) : (
          <div className="group-cards">
            {groups.map((group) => {
              const members = groupMembers(group);
              const vcpu = members.reduce((sum, vm) => sum + vm.maxcpu, 0);
              const mem = members.reduce((sum, vm) => sum + vm.maxmem, 0);
              return (
                <article
                  key={group.id}
                  className="group-card"
                  style={{ '--group-color': group.color } as CSSProperties}
                >
                  <div className="group-card__top">
                    <span className="group-card__label">
                      <i />
                      Workload group
                    </span>
                    <span className="group-card__count">{pluralize(members.length, 'VM')}</span>
                  </div>
                  <h3>{group.name}</h3>
                  <p className="group-card__desc">{group.description || 'Saved workload group.'}</p>
                  <div className="group-card__meta">
                    <span>
                      <b>{vcpu}</b> vCPU
                    </span>
                    <span>
                      <b>{formatBytes(mem)}</b> RAM
                    </span>
                  </div>
                  {members.length === 0 && (
                    <p className="group-card__stale">None of these VMs are in the current cluster.</p>
                  )}
                  <div className="group-card__actions">
                    <div className="group-card__buttons">
                      <button
                        type="button"
                        className="btn btn--small btn--primary"
                        onClick={() => onMoveVmIds(members.map((vm) => vm.vmid))}
                        disabled={members.length === 0}
                      >
                        <ArrowLeftRight size={14} />
                        Move storage
                      </button>
                      <button
                        type="button"
                        className="btn btn--small btn--ghost"
                        onClick={() => onMigrateVmIds(members.map((vm) => vm.vmid))}
                        disabled={members.length === 0}
                        title="Migrate all group VMs to another host"
                      >
                        <Server size={14} />
                        Migrate host
                      </button>
                    </div>
                    <div className="group-card__icons">
                      <button
                        type="button"
                        className="icon-btn icon-btn--sm"
                        onClick={() => openEditGroup(group)}
                        aria-label={`Edit ${group.name}`}
                        title="Edit group"
                      >
                        <Pencil size={15} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn--sm"
                        onClick={() => setDeletingGroup(group)}
                        aria-label={`Delete ${group.name}`}
                        title="Delete group"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
            <button type="button" className="group-card group-card--add" onClick={openNewGroup}>
              <span className="group-card__add-icon">
                <Plus size={18} />
              </span>
              <strong>New group</strong>
              <small>Group another workload</small>
            </button>
          </div>
        )}
      </section>

      <section className="panel vm-panel">
        <header className="vm-toolbar">
          <div>
            <span className="eyebrow">Inventory</span>
            <h3>
              Cluster guests <span className="count-badge">{filtered.length} shown</span>
            </h3>
          </div>
          <div className="vm-toolbar__controls">
            <div className="search-box search-box--sm">
              <Search size={15} />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search guests or tags"
                aria-label="Search guests"
              />
            </div>
            <div className="segmented" role="group" aria-label="Filter by status">
              {(['all', 'running', 'stopped'] as StatusFilter[]).map((option) => (
                <button
                  key={option}
                  type="button"
                  className={statusFilter === option ? 'is-active' : ''}
                  onClick={() => setStatusFilter(option)}
                  aria-pressed={statusFilter === option}
                >
                  {option === 'all' ? 'All' : option === 'running' ? 'Running' : 'Stopped'}
                </button>
              ))}
            </div>
            <select
              className="select"
              aria-label="Filter by node"
              value={nodeFilter}
              onChange={(event) => setNodeFilter(event.target.value)}
            >
              <option value="all">All nodes</option>
              {nodeNames.map((node) => (
                <option key={node} value={node}>
                  {node}
                </option>
              ))}
            </select>
          </div>
        </header>

        {selected.size > 0 && (
          <div className="selection-bar">
            <div className="selection-bar__copy">
              <span className="selection-bar__mark" />
              <strong>{pluralize(selected.size, 'guest')} selected</strong>
              <span>
                {allSelectedMovable ? 'for an ad-hoc move or delete' : 'delete only · moves need QEMU VMs'}
              </span>
            </div>
            <div className="selection-bar__actions">
              <button
                type="button"
                className="btn btn--small btn--primary"
                onClick={() => onMoveVmIds(selectedIds)}
                disabled={!allSelectedMovable}
                title={moveDisabledReason}
              >
                <ArrowLeftRight size={14} />
                Move storage
              </button>
              <button
                type="button"
                className="btn btn--small btn--secondary"
                onClick={() => onMigrateVmIds(selectedIds)}
                disabled={!allSelectedMovable}
                title={moveDisabledReason}
              >
                <Server size={14} />
                Migrate host
              </button>
              <button type="button" className="btn btn--small btn--danger-ghost" onClick={openDeleteGuests}>
                <Trash2 size={14} />
                Delete
              </button>
              <button type="button" className="btn btn--small btn--ghost" onClick={() => setSelected(new Set())}>
                Clear
              </button>
            </div>
          </div>
        )}

        <p className="table-hint">
          <ArrowLeftRight size={11} />
          Swipe the table sideways for CPU, memory, tags, and actions.
        </p>

        <div className="table-scroll">
          <table className="vm-table">
            <thead>
              <tr>
                <th className="col-check">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    onChange={toggleAllVisible}
                    disabled={visibleMovable.length === 0}
                    aria-label="Select all visible VMs"
                  />
                </th>
                <th>Virtual machine</th>
                <th>Node</th>
                <th>Status</th>
                <th>vCPU</th>
                <th>Memory</th>
                <th>Disk allocated</th>
                <th>Uptime</th>
                <th>Tags</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={10}>
                    <div className="mini-empty">No guests match these filters.</div>
                  </td>
                </tr>
              ) : (
                filtered.map((vm) => {
                  const movable = isMovable(vm);
                  const checked = selected.has(vm.vmid);
                  const memberGroups = groups.filter((group) => groupMemberIds.get(group.id)?.has(vm.vmid));
                  const memFraction = vm.maxmem > 0 ? vm.mem / vm.maxmem : 0;
                  const prefix = vm.type === 'lxc' ? 'CT' : 'VM';
                  return (
                    <tr key={`${vm.node}-${vm.vmid}`} className={checked ? 'is-selected' : ''}>
                      <td className="col-check">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelected(vm.vmid)}
                          aria-label={`Select ${vm.name}`}
                        />
                      </td>
                      <td>
                        <div className="vm-identity">
                          <span
                            className={`vm-avatar ${vm.template ? 'vm-avatar--template' : vm.type === 'lxc' ? 'vm-avatar--lxc' : ''}`}
                          >
                            {vm.name.slice(0, 2).toUpperCase()}
                          </span>
                          <div>
                            <strong>{vm.name}</strong>
                            <span>
                              {prefix} {vm.vmid}
                              {vm.template ? ' · template' : ''}
                              {vm.type === 'lxc' ? ' · container' : ''}
                              {vm.pool ? ` · ${vm.pool}` : ''}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td>
                        <span className="node-chip">{vm.node}</span>
                      </td>
                      <td>
                        <StatusPill status={vm.status} />
                      </td>
                      <td className="col-number">{vm.maxcpu}</td>
                      <td>
                        <div className="cell-meter">
                          <span>
                            <b>{formatBytes(vm.mem, { digits: 1 })}</b> / {formatBytes(vm.maxmem, { digits: 1 })}
                          </span>
                          <Meter value={memFraction} size="sm" tone={usageTone(memFraction)} />
                        </div>
                      </td>
                      <td>
                        <div className="cell-meter">
                          <span>
                            <b>{formatBytes(vm.maxdisk)}</b>
                          </span>
                          <small>{formatBytes(vm.disk)} written</small>
                        </div>
                      </td>
                      <td>{formatUptime(vm.uptimeSec)}</td>
                      <td>
                        <div className="tag-row tag-row--tight">
                          {memberGroups.map((group) => (
                            <span
                              key={group.id}
                              className="group-dot"
                              style={{ background: group.color }}
                              title={`Group: ${group.name}`}
                            />
                          ))}
                          {vm.tags.slice(0, 2).map((tag) => (
                            <span key={tag} className="tag tag--sm">
                              {tag}
                            </span>
                          ))}
                          {vm.tags.length > 2 && <span className="tag tag--sm">+{vm.tags.length - 2}</span>}
                        </div>
                      </td>
                      <td className="col-action">
                        <div className="row-actions">
                          {!vm.template && (
                            <button
                              type="button"
                              className="icon-btn icon-btn--sm"
                              onClick={() => onOpenConsole({ kind: vm.type, node: vm.node, vmid: vm.vmid }, vm.name)}
                              disabled={vm.status !== 'running'}
                              title={
                                vm.status === 'running'
                                  ? `Open console for ${vm.name}`
                                  : `Start ${vm.name} before you open its console`
                              }
                              aria-label={
                                vm.status === 'running'
                                  ? `Open console for ${vm.name}`
                                  : `Console unavailable for ${vm.name}`
                              }
                            >
                              <Terminal size={14} />
                            </button>
                          )}
                          {movable ? (
                            <>
                              <button
                                type="button"
                                className="icon-btn icon-btn--sm"
                                onClick={() => onMoveVmIds([vm.vmid])}
                                title={`Move storage for ${vm.name}`}
                                aria-label={`Move storage for ${vm.name}`}
                              >
                                <ArrowLeftRight size={14} />
                              </button>
                              <button
                                type="button"
                                className="icon-btn icon-btn--sm"
                                onClick={() => onMigrateVmIds([vm.vmid])}
                                title={`Migrate ${vm.name} to another host`}
                                aria-label={`Migrate ${vm.name} to another host`}
                              >
                                <Server size={14} />
                              </button>
                            </>
                          ) : (
                            <span className="tiny-tag">not movable</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      <GroupEditor
        open={editorOpen}
        group={editingGroup}
        vms={overview.vms}
        storages={overview.storages}
        nodes={nodeNames}
        onClose={closeEditor}
        onSave={handleSaveGroup}
        onRequestDelete={requestDeleteFromEditor}
      />

      <DeleteGuestsDialog
        open={deleteOpen}
        guests={selectedVms}
        blockers={deleteBlockers}
        errors={deleteErrors}
        busy={deleting}
        onCancel={closeDeleteGuests}
        onConfirm={() => void confirmDeleteGuests()}
      />

      <ConfirmDialog
        open={Boolean(deletingGroup)}
        danger
        title={`Delete “${deletingGroup?.name ?? ''}”?`}
        body="The group shortcut is removed from this browser. Its VMs, disks, and storage are not changed."
        confirmLabel="Delete group"
        onCancel={() => setDeletingGroup(null)}
        onConfirm={confirmDeleteGroup}
      />
    </div>
  );
}
