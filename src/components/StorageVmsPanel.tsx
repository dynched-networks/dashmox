import type { RefObject } from 'react';
import { AlertTriangle, ArrowLeftRight, HardDrive, X } from 'lucide-react';
import type { StorageInfo, VmInfo, VmStorageAttachment } from '../../shared/types';
import { formatBytes, pluralize, storageTypeLabel } from '../lib/format';
import { Meter, usageTone } from './Meter';
import { StatusPill } from './Status';

interface StorageVmsPanelProps {
  storage: StorageInfo;
  nodeCount: number;
  guests: VmInfo[];
  unreadGuests: VmInfo[];
  panelRef: RefObject<HTMLElement | null>;
  titleRef: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
}

function attachmentLabel(attachment: VmStorageAttachment): string {
  if (attachment.kind === 'iso') return 'ISO';
  if (attachment.kind === 'cloudinit') return 'cloud-init';
  if (attachment.kind === 'volume') return 'volume';
  return attachment.sizeBytes > 0 ? formatBytes(attachment.sizeBytes) : 'size unknown';
}

function guestPrefix(vm: VmInfo): string {
  return vm.type === 'lxc' ? 'CT' : 'VM';
}

export function StorageVmsPanel({
  storage,
  nodeCount,
  guests,
  unreadGuests,
  panelRef,
  titleRef,
  onClose,
}: StorageVmsPanelProps) {
  const activeNodes = storage.nodes.filter((node) => node.active && node.enabled).length;
  let diskCount = 0;
  let diskBytes = 0;
  for (const vm of guests) {
    for (const item of vm.storageAttachments ?? []) {
      if (item.storage !== storage.storage || item.kind !== 'disk') continue;
      diskCount += 1;
      diskBytes += item.sizeBytes;
    }
  }
  const metaParts = [
    `${storage.shared ? 'Shared' : 'Node-local'} ${storageTypeLabel(storage.type)}`,
    `${activeNodes}/${nodeCount} nodes active`,
  ];
  if (diskCount > 0) {
    metaParts.push(
      `${pluralize(diskCount, 'disk')}${diskBytes > 0 ? ` · ${formatBytes(diskBytes)} allocated` : ''}`,
    );
  }

  return (
    <section
      id="storage-vms-panel"
      ref={panelRef}
      className="panel vm-panel storage-vms-panel"
      aria-labelledby="storage-vms-title"
    >
      <header className="vm-toolbar">
        <div>
          <span className="eyebrow">Storage device</span>
          <h3 id="storage-vms-title" ref={titleRef} tabIndex={-1}>
            Guests on {storage.storage} <span className="count-badge">{pluralize(guests.length, 'guest')}</span>
          </h3>
        </div>
        <div className="vm-toolbar__controls">
          <button type="button" className="btn btn--small btn--ghost" onClick={onClose}>
            <X size={14} />
            Close
          </button>
        </div>
      </header>
      <p className="storage-vms-meta">{metaParts.join(' · ')}</p>

      {unreadGuests.length > 0 && (
        <div className="notice notice--warn storage-vms-notice" role="status">
          <AlertTriangle size={15} />
          <div>
            <span>
              <strong>Storage is unknown for {pluralize(unreadGuests.length, 'guest')}.</strong>{' '}
              {unreadGuests.length === 1
                ? 'Dashmox could not read its configuration, so it is not in this list.'
                : 'Dashmox could not read their configurations, so they are not in this list.'}
            </span>
            <details>
              <summary>Show guest details</summary>
              <ul>
                {unreadGuests.map((vm) => (
                  <li key={`${vm.node}-${vm.vmid}`}>
                    {vm.name} ({guestPrefix(vm)} {vm.vmid}) · {vm.node}
                  </li>
                ))}
              </ul>
            </details>
          </div>
        </div>
      )}

      {guests.length === 0 ? (
        <div className="mini-empty mini-empty--panel">
          <HardDrive size={22} />
          <strong>No guests use {storage.storage}.</strong>
          <span>Dashmox lists guests whose configuration has a disk or attached media on this storage.</span>
        </div>
      ) : (
        <>
          <p className="table-hint">
            <ArrowLeftRight size={11} />
            Swipe the table sideways for node, CPU, memory, disks, and tags.
          </p>
          <div className="table-scroll">
            <table className="vm-table storage-vm-table">
              <thead>
                <tr>
                  <th>Virtual machine</th>
                  <th>Node</th>
                  <th>Status</th>
                  <th>vCPU</th>
                  <th>Memory</th>
                  <th>On this storage</th>
                  <th>Tags</th>
                </tr>
              </thead>
              <tbody>
                {guests.map((vm) => {
                  const attachments = (vm.storageAttachments ?? []).filter((item) => item.storage === storage.storage);
                  const memFraction = vm.maxmem > 0 ? vm.mem / vm.maxmem : 0;
                  return (
                    <tr key={`${vm.node}-${vm.vmid}`}>
                      <td>
                        <div className="vm-identity">
                          <span
                            className={`vm-avatar ${
                              vm.template ? 'vm-avatar--template' : vm.type === 'lxc' ? 'vm-avatar--lxc' : ''
                            }`}
                          >
                            {vm.name.slice(0, 2).toUpperCase()}
                          </span>
                          <div>
                            <strong>{vm.name}</strong>
                            <span>
                              {guestPrefix(vm)} {vm.vmid}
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
                        <div className="storage-attach-list">
                          {attachments.map((item) => (
                            <span key={`${item.key}-${item.volid}`} className="storage-attach" title={item.volid}>
                              <code>{item.key}</code>
                              <b>{attachmentLabel(item)}</b>
                              {item.unused && <span className="tiny-tag">unused</span>}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td>
                        <div className="tag-row tag-row--tight">
                          {vm.tags.slice(0, 3).map((tag) => (
                            <span key={tag} className="tag tag--sm">
                              {tag}
                            </span>
                          ))}
                          {vm.tags.length > 3 && <span className="tag tag--sm">+{vm.tags.length - 3}</span>}
                          {vm.tags.length === 0 && <span className="muted">No tags</span>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="storage-vms-scope">
            Read from each guest configuration. Includes disks, unused disks, and attached media.
          </p>
        </>
      )}
    </section>
  );
}
