import { AlertTriangle, ArrowLeftRight, HardDrive } from 'lucide-react';
import type { StorageInfo, VmInfo, VmStorageAttachment } from '../../shared/types';
import { formatBytes, pluralize } from '../lib/format';
import { Meter, usageTone } from './Meter';
import { StatusPill } from './Status';

interface StorageGuestsProps {
  storage: StorageInfo;
  guests: VmInfo[];
  unreadGuests: VmInfo[];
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

export function StorageGuests({ storage, guests, unreadGuests }: StorageGuestsProps) {
  let diskCount = 0;
  let diskBytes = 0;
  for (const vm of guests) {
    for (const item of vm.storageAttachments ?? []) {
      if (item.storage !== storage.storage || item.kind !== 'disk') continue;
      diskCount += 1;
      diskBytes += item.sizeBytes;
    }
  }
  const metaParts = [pluralize(guests.length, 'guest')];
  if (diskCount > 0) {
    metaParts.push(`${pluralize(diskCount, 'disk')}${diskBytes > 0 ? ` · ${formatBytes(diskBytes)} allocated` : ''}`);
  }
  const titleId = `storage-guests-${storage.storage}`;

  return (
    <section className="storage-guests" aria-labelledby={titleId}>
      <header className="storage-guests__head">
        <h5 id={titleId} className="storage-guests__title">
          Guests on {storage.storage}
        </h5>
        {guests.length > 0 && <p className="storage-guests__meta">{metaParts.join(' · ')}</p>}
      </header>

      {unreadGuests.length > 0 && (
        <div className="notice notice--warn storage-guests__notice" role="status">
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
        <div className="mini-empty storage-guests__empty">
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
          <div className="table-scroll storage-guests__scroll">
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
          <p className="storage-guests__scope">
            Read from each guest configuration. Includes disks, unused disks, and attached media.
          </p>
        </>
      )}
    </section>
  );
}
