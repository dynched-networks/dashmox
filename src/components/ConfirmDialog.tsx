import { AlertTriangle, LoaderCircle } from 'lucide-react';
import { Modal } from './Modal';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  cancelLabel = 'Cancel',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onCancel();
      }}
      className="confirm"
      label={title}
    >
      <div className={`confirm__icon ${danger ? 'confirm__icon--danger' : ''}`}>
        <AlertTriangle size={22} />
      </div>
      <h2>{title}</h2>
      <p>{body}</p>
      <div className="confirm__actions">
        <button type="button" className="btn btn--ghost" onClick={onCancel} disabled={busy} autoFocus>
          {cancelLabel}
        </button>
        <button
          type="button"
          className={`btn ${danger ? 'btn--danger' : 'btn--primary'}`}
          onClick={onConfirm}
          disabled={busy}
        >
          {busy && <LoaderCircle size={15} className="spin" />}
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
