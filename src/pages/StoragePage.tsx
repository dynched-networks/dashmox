import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeftRight, HardDrive, Info } from 'lucide-react';
import type { Overview, VmInfo } from '../../shared/types';
import { formatBytes, pluralize } from '../lib/format';
import { SnapshotsPanel } from '../components/SnapshotsPanel';
import { StorageItem } from '../components/StorageItem';
import type { ToastKind } from '../components/Toasts';

interface StoragePageProps {
  overview: Overview;
  onOpenWizard: () => void;
  onSnapshotsDeleted: () => void;
  notify: (kind: ToastKind, title: string, message?: string) => void;
}

export function StoragePage({ overview, onOpenWizard, onSnapshotsDeleted, notify }: StoragePageProps) {
  const storages = [...overview.storages].sort((a, b) => b.total - a.total);
  const total = storages.reduce((sum, storage) => sum + storage.total, 0);
  const used = storages.reduce((sum, storage) => sum + storage.used, 0);
  const free = storages.reduce((sum, storage) => sum + storage.avail, 0);

  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  const guestsByStorage = useMemo(() => {
    const map = new Map<string, VmInfo[]>();
    for (const vm of overview.vms) {
      if (!vm.storageAttachments) continue;
      for (const name of new Set(vm.storageAttachments.map((item) => item.storage))) {
        const list = map.get(name);
        if (list) list.push(vm);
        else map.set(name, [vm]);
      }
    }
    for (const list of map.values()) list.sort((a, b) => a.vmid - b.vmid);
    return map;
  }, [overview.vms]);

  const unreadGuests = useMemo(
    () =>
      overview.vms
        .filter((vm) => vm.storageAttachments === null)
        .sort((a, b) => a.vmid - b.vmid),
    [overview.vms],
  );

  // Close expanded devices when a refresh removes their storage.
  useEffect(() => {
    setExpanded((previous) => {
      if (previous.size === 0) return previous;
      const names = new Set(overview.storages.map((storage) => storage.storage));
      const next = new Set([...previous].filter((name) => names.has(name)));
      return next.size === previous.size ? previous : next;
    });
  }, [overview.storages]);

  const toggleStorage = (name: string): void => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  return (
    <div className="page-stack">
      <section className="page-lead">
        <div className="lead-stats">
          <div>
            <strong>{formatBytes(total)}</strong>
            <span>managed</span>
          </div>
          <div>
            <strong>{formatBytes(used)}</strong>
            <span>used</span>
          </div>
          <div>
            <strong>{formatBytes(free)}</strong>
            <span>free</span>
          </div>
        </div>
      </section>

      {storages.length === 0 ? (
        <div className="panel">
          <div className="mini-empty mini-empty--panel mini-empty--big">
            <HardDrive size={24} />
            <strong>No storage reported.</strong>
            <span>Check that the Proxmox token can read storage status on each online node.</span>
          </div>
        </div>
      ) : (
        <section className="panel vm-panel storage-panel" aria-labelledby="storage-devices-title">
          <header className="vm-toolbar">
            <div>
              <span className="eyebrow">Capacity</span>
              <h3 id="storage-devices-title">
                Storage devices <span className="count-badge">{pluralize(storages.length, 'device')}</span>
              </h3>
            </div>
          </header>
          <p className="storage-panel__intro">
            Expand a storage device to see its details and the guests that use it.
          </p>
          {unreadGuests.length > 0 && (
            <div className="notice notice--warn storage-panel__notice" role="status">
              <AlertTriangle size={15} />
              <div>
                <span>
                  <strong>Storage is unknown for {pluralize(unreadGuests.length, 'guest')}.</strong>{' '}
                  {unreadGuests.length === 1
                    ? 'Dashmox could not read its configuration, so it is missing from the guest lists below.'
                    : 'Dashmox could not read their configurations, so they are missing from the guest lists below.'}
                </span>
                <details>
                  <summary>Show guest details</summary>
                  <ul>
                    {unreadGuests.map((vm) => (
                      <li key={`${vm.node}-${vm.vmid}`}>
                        {vm.name} ({vm.type === 'lxc' ? 'CT' : 'VM'} {vm.vmid}) · {vm.node}
                      </li>
                    ))}
                  </ul>
                </details>
              </div>
            </div>
          )}
          <div className="storage-list">
            {storages.map((storage) => (
              <StorageItem
                key={storage.storage}
                storage={storage}
                clusterNodes={overview.nodes}
                guests={guestsByStorage.get(storage.storage) ?? []}
                open={expanded.has(storage.storage)}
                onToggle={() => toggleStorage(storage.storage)}
              />
            ))}
          </div>
        </section>
      )}

      <SnapshotsPanel nodes={overview.nodes} onSnapshotsDeleted={onSnapshotsDeleted} notify={notify} />

      <section className="move-callout">
        <div className="move-callout__copy">
          <h2>Move disks</h2>
          <p>Move the disks of one VM or a saved group to another storage.</p>
        </div>
        <button type="button" className="btn btn--primary" onClick={onOpenWizard}>
          <ArrowLeftRight size={16} />
          New storage move
        </button>
      </section>

      <div className="scope-note">
        <Info size={16} />
        <p>
          <strong>Scope of this proof of concept:</strong> Storage moves send disks to storage that is available on the
          VM’s current node. To move a VM to another node, use a host migration. Host migrations need shared storage on
          every disk and do not copy node-local disks.
        </p>
      </div>
    </div>
  );
}
