import { AlertTriangle, LoaderCircle, Trash2 } from 'lucide-react';
import type { VmInfo } from '../../shared/types';
import { formatBytes, pluralize } from '../lib/format';
import { Modal } from './Modal';

interface DeleteGuestsDialogProps {
  open: boolean;
  guests: VmInfo[];
  /** Reasons from the current inventory that stop the delete before it starts. */
  blockers: string[];
  /** Reasons from the server when the delete request was rejected or failed. */
  errors: string[];
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function DeleteGuestsDialog({
  open,
  guests,
  blockers,
  errors,
  busy,
  onCancel,
  onConfirm,
}: DeleteGuestsDialogProps) {
  const count = guests.length;
  const totalDisk = guests.reduce((sum, vm) => sum + vm.maxdisk, 0);
  const title = `Delete ${pluralize(count, 'guest')} permanently?`;
  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onCancel();
      }}
      className="confirm confirm--delete"
      label={title}
    >
      <div className="confirm__icon confirm__icon--danger">
        <AlertTriangle size={22} />
      </div>
      <h2>{title}</h2>
      <p>This removes each selected guest from Proxmox and deletes all of its attached disks. You cannot undo this step.</p>
      <div className="notice notice--danger">
        <AlertTriangle size={15} />
        <span>
          <strong>Warning: data loss.</strong> Every disk in the guest configuration is removed from storage, including
          unused disks and snapshots. Attached CD-ROM images are not deleted. Dashmox also removes the guest ID from
          backup, replication, and HA job settings in Proxmox.
        </span>
      </div>
      <ul className="delete-list" aria-label="Guests to delete">
        {guests.map((vm) => (
          <li key={vm.vmid}>
            <div className="delete-list__id">
              <strong>{vm.name}</strong>
              <span>
                {vm.type === 'lxc' ? 'CT' : 'VM'} {vm.vmid} · {vm.node}
                {vm.template ? ' · template' : vm.type === 'lxc' ? ' · container' : ''}
                {vm.status !== 'stopped' ? ` · ${vm.status}` : ''}
              </span>
            </div>
            <span className="delete-list__size">{formatBytes(vm.maxdisk)}</span>
          </li>
        ))}
      </ul>
      <p className="delete-total">
        <span>
          {pluralize(count, 'guest')} selected on {pluralize(new Set(guests.map((vm) => vm.node)).size, 'node')}
        </span>
        <strong>{formatBytes(totalDisk)} of disks</strong>
      </p>
      {blockers.length > 0 && (
        <div className="notice notice--warn" role="alert">
          <AlertTriangle size={15} />
          <div>
            <strong>These guests cannot be deleted yet.</strong>
            <ul>
              {blockers.map((blocker) => (
                <li key={blocker}>{blocker}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {errors.length > 0 && (
        <div className="notice notice--danger" role="alert">
          <AlertTriangle size={15} />
          <div>
            <strong>Delete did not finish.</strong>
            <ul>
              {errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
      <div className="confirm__actions">
        <button type="button" className="btn btn--ghost" onClick={onCancel} disabled={busy} autoFocus>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn--danger"
          onClick={onConfirm}
          disabled={busy || count === 0 || blockers.length > 0}
        >
          {busy ? <LoaderCircle size={15} className="spin" /> : <Trash2 size={15} />}
          {busy ? 'Deleting…' : `Delete ${pluralize(count, 'guest')}`}
        </button>
      </div>
    </Modal>
  );
}
