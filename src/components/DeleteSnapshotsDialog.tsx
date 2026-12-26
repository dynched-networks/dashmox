import { AlertTriangle, LoaderCircle, Trash2 } from 'lucide-react';
import type { SnapshotInfo } from '../../shared/types';
import { formatDateTime, pluralize } from '../lib/format';
import { Modal } from './Modal';

interface DeleteSnapshotsDialogProps {
  open: boolean;
  snapshots: SnapshotInfo[];
  /** Reasons from the current view that stop the delete before it starts. */
  blockers: string[];
  /** Reasons from the server when the delete request was rejected or failed. */
  errors: string[];
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function DeleteSnapshotsDialog({
  open,
  snapshots,
  blockers,
  errors,
  busy,
  onCancel,
  onConfirm,
}: DeleteSnapshotsDialogProps) {
  const count = snapshots.length;
  const guestCount = new Set(snapshots.map((snap) => snap.vmid)).size;
  const ramCount = snapshots.filter((snap) => snap.vmstate).length;
  const title = `Delete ${pluralize(count, 'snapshot')} permanently?`;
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
      <p>This removes each selected snapshot from Proxmox. You cannot undo this step.</p>
      <div className="notice notice--danger">
        <AlertTriangle size={15} />
        <span>
          <strong>Warning: data loss.</strong> A deleted snapshot cannot be restored or rolled back to. Dashmox keeps
          the current state of each guest and does not delete its disks. Snapshots with RAM state also remove their
          saved memory state.
        </span>
      </div>
      <ul className="delete-list delete-list--snapshots" aria-label="Snapshots to delete">
        {snapshots.map((snap) => {
          const taken = snap.snaptime ? new Date(snap.snaptime * 1000).toISOString() : null;
          return (
            <li key={`${snap.vmid}\n${snap.name}`}>
              <div className="delete-list__id">
                <strong>{snap.name}</strong>
                <span>
                  {snap.vmType === 'lxc' ? 'CT' : 'VM'} {snap.vmid} · {snap.vmName} · {snap.node}
                  {snap.vmstate ? ' · RAM state' : ''}
                  {snap.incomplete ? ' · incomplete' : ''}
                </span>
              </div>
              <span className="delete-list__size">{taken ? formatDateTime(taken) : 'Unknown date'}</span>
            </li>
          );
        })}
      </ul>
      <p className="delete-total">
        <span>
          {pluralize(count, 'snapshot')} selected on {pluralize(guestCount, 'guest')}
        </span>
        <strong>{ramCount > 0 ? `${ramCount} with RAM state` : 'No RAM state'}</strong>
      </p>
      {blockers.length > 0 && (
        <div className="notice notice--warn" role="alert">
          <AlertTriangle size={15} />
          <div>
            <strong>These snapshots cannot be deleted yet.</strong>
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
          {busy ? 'Deleting…' : `Delete ${pluralize(count, 'snapshot')}`}
        </button>
      </div>
    </Modal>
  );
}
