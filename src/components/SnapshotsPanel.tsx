import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeftRight, History, LoaderCircle, RefreshCw, Search, Trash2 } from 'lucide-react';
import { snapshotDeleteBlockers } from '../../shared/snapshots';
import type { NodeInfo, SnapshotInfo, SnapshotSkipInfo } from '../../shared/types';
import { ApiRequestError, api } from '../api';
import { formatDateTime, formatRelative, pluralize } from '../lib/format';
import { DeleteSnapshotsDialog } from './DeleteSnapshotsDialog';
import type { ToastKind } from './Toasts';

interface SnapshotsPanelProps {
  nodes: NodeInfo[];
  onSnapshotsDeleted: () => void;
  notify: (kind: ToastKind, title: string, message?: string) => void;
}

function snapshotKey(snapshot: Pick<SnapshotInfo, 'vmid' | 'name'>): string {
  return `${snapshot.vmid}\n${snapshot.name}`;
}

function snapshotTaken(snapshot: SnapshotInfo): string | null {
  return snapshot.snaptime ? new Date(snapshot.snaptime * 1000).toISOString() : null;
}

/** Short age label for recent snapshots. Older snapshots show only the date and time. */
function snapshotAge(snapshot: SnapshotInfo): string | null {
  const taken = snapshotTaken(snapshot);
  if (!taken) return null;
  const relative = formatRelative(taken);
  return relative.includes('ago') ? relative : null;
}

function skipSummary(skipped: SnapshotSkipInfo[]): { text: string; lines: string[] } {
  const names = skipped.map((item) => item.vmName);
  const shown = names.slice(0, 4).join(', ');
  const more = names.length > 4 ? ` and ${names.length - 4} more` : '';
  const reason = skipped.every((item) => item.nodeOffline)
    ? 'Their node is not online'
    : skipped.every((item) => !item.nodeOffline)
      ? 'Dashmox could not read their snapshot list'
      : 'Their node is not online, or Dashmox could not read their snapshot list';
  return {
    text: `${pluralize(skipped.length, 'guest')} not listed. ${reason}: ${shown}${more}.`,
    lines: skipped.map((item) => `${item.vmName} (${item.vmid}): ${item.reason}`),
  };
}

export function SnapshotsPanel({ nodes, onSnapshotsDeleted, notify }: SnapshotsPanelProps) {
  const [snapshots, setSnapshots] = useState<SnapshotInfo[] | null>(null);
  const [skipped, setSkipped] = useState<SnapshotSkipInfo[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteErrors, setDeleteErrors] = useState<string[]>([]);

  const load = useCallback(async (quiet = false): Promise<void> => {
    if (!quiet) setRefreshing(true);
    try {
      const data = await api.getSnapshots();
      const keys = new Set(data.snapshots.map(snapshotKey));
      setSnapshots(data.snapshots);
      setSkipped(data.skipped);
      setLoadError(null);
      setSelected((previous) => {
        const next = new Set([...previous].filter((key) => keys.has(key)));
        return next.size === previous.size ? previous : next;
      });
    } catch (error) {
      if (error instanceof ApiRequestError && error.status === 401) return;
      setLoadError(error instanceof Error ? error.message : 'Could not load snapshots.');
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const visible = useMemo(() => {
    const list = snapshots ?? [];
    const query = search.trim().toLowerCase();
    if (!query) return list;
    return list.filter(
      (snap) =>
        snap.name.toLowerCase().includes(query) ||
        (snap.description ?? '').toLowerCase().includes(query) ||
        snap.vmName.toLowerCase().includes(query) ||
        String(snap.vmid).includes(query) ||
        snap.node.toLowerCase().includes(query) ||
        (snap.vmType === 'lxc' ? 'ct container lxc' : 'vm qemu').includes(query) ||
        (snap.vmstate ? 'ram state' : 'disk only').includes(query),
    );
  }, [snapshots, search]);

  const selectionList = useMemo(
    () => (snapshots ?? []).filter((snap) => selected.has(snapshotKey(snap))),
    [snapshots, selected],
  );

  const nodeStatuses = useMemo(() => new Map(nodes.map((node) => [node.node, node.status])), [nodes]);
  const deleteBlockers = useMemo(
    () =>
      selectionList.flatMap((snap) =>
        snapshotDeleteBlockers({
          vmid: snap.vmid,
          vmName: snap.vmName,
          vmType: snap.vmType,
          node: snap.node,
          snapshotName: snap.name,
          lock: null,
          nodeStatus: nodeStatuses.get(snap.node) ?? 'unknown',
        }),
      ),
    [selectionList, nodeStatuses],
  );

  const allVisibleSelected = visible.length > 0 && visible.every((snap) => selected.has(snapshotKey(snap)));
  const visibleKeys = useMemo(() => new Set(visible.map(snapshotKey)), [visible]);
  const hiddenSelected = selectionList.filter((snap) => !visibleKeys.has(snapshotKey(snap))).length;

  const toggleSnapshot = (key: string): void => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleAllVisible = (): void => {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const snap of visible) {
        const key = snapshotKey(snap);
        if (allVisibleSelected) next.delete(key);
        else next.add(key);
      }
      return next;
    });
  };

  const openDelete = (): void => {
    setDeleteErrors([]);
    setDeleteOpen(true);
  };

  const closeDelete = (): void => {
    if (deleting) return;
    setDeleteOpen(false);
    setDeleteErrors([]);
  };

  const confirmDelete = async (): Promise<void> => {
    if (deleting || deleteBlockers.length > 0 || selectionList.length === 0) return;
    const targets = selectionList.map((snap) => ({ vmid: snap.vmid, name: snap.name }));
    setDeleting(true);
    setDeleteErrors([]);
    try {
      const { results } = await api.deleteSnapshots(targets);
      const deleted = results.filter((result) => result.ok);
      const failed = results.filter((result) => !result.ok);
      const warned = deleted.filter((result) => result.warning);
      if (deleted.length > 0) onSnapshotsDeleted();
      await load(true);
      if (failed.length > 0) {
        // Keep the failed snapshots selected so you can check them and try again.
        setSelected((previous) => {
          const next = new Set(previous);
          for (const result of failed) next.add(`${result.vmid}\n${result.snapshotName}`);
          return next;
        });
        setDeleteErrors(
          failed.map(
            (result) =>
              `Snapshot "${result.snapshotName}" on ${result.vmName} (${result.vmid}): ${result.error ?? 'Delete failed.'}`,
          ),
        );
        notify(
          'error',
          failed.length === 1 ? 'Snapshot was not deleted' : `${failed.length} snapshots were not deleted`,
          deleted.length > 0
            ? `${deleted.length} ${deleted.length === 1 ? 'snapshot was' : 'snapshots were'} deleted before the error.`
            : undefined,
        );
        return;
      }
      setDeleteOpen(false);
      notify(
        'success',
        deleted.length === 1 ? `Snapshot "${deleted[0]!.snapshotName}" deleted` : `${deleted.length} snapshots deleted`,
        warned.length > 0
          ? `Proxmox finished ${warned.length === 1 ? 'one delete' : `${warned.length} deletes`} with warnings. Check the task log in Proxmox.`
          : 'The snapshots were removed from Proxmox.',
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not delete the selected snapshots.';
      const blockers = error instanceof ApiRequestError ? (error.blockers ?? []) : [];
      // A response can fail after the server deleted some snapshots, so read the list again.
      await load(true);
      setDeleteErrors(blockers.length > 0 ? blockers : [message]);
      notify('error', 'Snapshots were not deleted', message);
    } finally {
      setDeleting(false);
    }
  };

  // Close the dialog when a refresh removes every snapshot in it.
  useEffect(() => {
    if (deleteOpen && !deleting && selectionList.length === 0) {
      setDeleteOpen(false);
      setDeleteErrors([]);
    }
  }, [deleteOpen, deleting, selectionList.length]);

  const summary = skipped.length > 0 ? skipSummary(skipped) : null;

  return (
    <section className="panel snapshot-panel" aria-labelledby="snapshots-title">
      <header className="vm-toolbar">
        <div>
          <span className="eyebrow">Storage management</span>
          <h3 id="snapshots-title">
            Snapshots <span className="count-badge">{pluralize(visible.length, 'snapshot')} shown</span>
          </h3>
        </div>
        <div className="vm-toolbar__controls">
          <div className="search-box search-box--sm">
            <Search size={15} />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search snapshots or guests"
              aria-label="Search snapshots"
            />
          </div>
          <button
            type="button"
            className="btn btn--small btn--secondary"
            onClick={() => void load(false)}
            disabled={refreshing}
          >
            <RefreshCw size={14} className={refreshing ? 'spin' : ''} />
            Refresh
          </button>
        </div>
      </header>
      <p className="snapshot-intro">
        Every snapshot in the cluster, newest first. Select snapshots to delete them together. You cannot restore a
        deleted snapshot.
      </p>

      {selected.size > 0 && (
        <div className="selection-bar">
          <div className="selection-bar__copy">
            <span className="selection-bar__mark" />
            <strong>{pluralize(selected.size, 'snapshot')} selected</strong>
            <span>for a bulk delete</span>
            {hiddenSelected > 0 && <span>{hiddenSelected} selected not shown</span>}
          </div>
          <div className="selection-bar__actions">
            <button type="button" className="btn btn--small btn--danger-ghost" onClick={openDelete}>
              <Trash2 size={14} />
              Delete
            </button>
            <button type="button" className="btn btn--small btn--ghost" onClick={() => setSelected(new Set())}>
              Clear
            </button>
          </div>
        </div>
      )}

      {loadError && snapshots !== null && (
        <div className="notice notice--danger snapshot-notice" role="alert">
          <AlertTriangle size={15} />
          <span>
            <strong>Could not refresh snapshots.</strong> {loadError}
          </span>
        </div>
      )}
      {summary && (
        <div className="notice notice--warn snapshot-notice" role="status">
          <AlertTriangle size={15} />
          <div>
            <span>{summary.text}</span>
            <details>
              <summary>Show guest details</summary>
              <ul>
                {summary.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </details>
          </div>
        </div>
      )}

      {snapshots === null ? (
        loadError ? (
          <div className="mini-empty mini-empty--panel">
            <AlertTriangle size={22} />
            <strong>Snapshots are not available.</strong>
            <span>Try again after the server can reach Proxmox.</span>
            <button type="button" className="btn btn--small btn--soft" onClick={() => void load(false)} disabled={refreshing}>
              <RefreshCw size={14} />
              Retry
            </button>
          </div>
        ) : (
          <div className="mini-empty mini-empty--panel">
            <LoaderCircle size={22} className="spin" />
            <strong>Reading snapshots…</strong>
            <span>Dashmox asks each guest for its snapshots.</span>
          </div>
        )
      ) : visible.length === 0 ? (
        <div className="mini-empty mini-empty--panel">
          <History size={22} />
          <strong>{snapshots.length === 0 ? 'No snapshots in this cluster.' : 'No snapshots match this search.'}</strong>
          <span>
            {snapshots.length === 0
              ? 'Snapshots that you create in Proxmox appear here.'
              : 'Clear the search to see every snapshot again.'}
          </span>
          {snapshots.length > 0 && (
            <button type="button" className="btn btn--small btn--soft" onClick={() => setSearch('')}>
              Clear search
            </button>
          )}
        </div>
      ) : (
        <>
          <p className="table-hint">
            <ArrowLeftRight size={11} />
            Swipe the table sideways for guest, node, date, and contents.
          </p>
          <div className="table-scroll">
            <table className="snap-table">
              <thead>
                <tr>
                  <th className="col-check">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleAllVisible}
                      aria-label="Select all visible snapshots"
                    />
                  </th>
                  <th>Snapshot</th>
                  <th>Guest</th>
                  <th>Node</th>
                  <th>Taken</th>
                  <th>Contents</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((snap) => {
                  const key = snapshotKey(snap);
                  const checked = selected.has(key);
                  const taken = snapshotTaken(snap);
                  const age = snapshotAge(snap);
                  return (
                    <tr key={key} className={checked ? 'is-selected' : ''}>
                      <td className="col-check">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSnapshot(key)}
                          aria-label={`Select snapshot ${snap.name} on ${snap.vmName}`}
                        />
                      </td>
                      <td>
                        <div className="snap-identity">
                          <strong>{snap.name}</strong>
                          <span>{snap.description ?? 'No description'}</span>
                        </div>
                      </td>
                      <td>
                        <div className="snap-guest">
                          <strong>{snap.vmName}</strong>
                          <span>
                            {snap.vmType === 'lxc' ? 'CT' : 'VM'} {snap.vmid}
                          </span>
                        </div>
                      </td>
                      <td>
                        <span className="node-chip">{snap.node}</span>
                      </td>
                      <td>
                        <div className="snap-time">
                          <b>{taken ? formatDateTime(taken) : 'Unknown'}</b>
                          {age && <small>{age}</small>}
                        </div>
                      </td>
                      <td>
                        <div className="tag-row tag-row--tight">
                          {snap.vmstate ? (
                            <span className="tag tag--sm">RAM state</span>
                          ) : (
                            <span className="tag tag--sm">Disk only</span>
                          )}
                          {snap.incomplete && <span className="tiny-tag">incomplete</span>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      <DeleteSnapshotsDialog
        open={deleteOpen}
        snapshots={selectionList}
        blockers={deleteBlockers}
        errors={deleteErrors}
        busy={deleting}
        onCancel={closeDelete}
        onConfirm={() => void confirmDelete()}
      />
    </section>
  );
}
