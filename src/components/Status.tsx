export type Tone = 'ok' | 'danger' | 'info' | 'warn' | 'muted' | 'neutral';

export function toneForStatus(status: string): Tone {
  switch (status.toLowerCase()) {
    case 'online':
    case 'running':
    case 'succeeded':
      return 'ok';
    case 'failed':
    case 'offline':
      return 'danger';
    case 'queued':
      return 'info';
    case 'paused':
    case 'stopping':
      return 'warn';
    case 'skipped':
    case 'cancelled':
      return 'muted';
    default:
      return 'neutral';
  }
}

export function humanizeStatus(status: string): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

interface StatusPillProps {
  status: string;
  label?: string;
  pulse?: boolean;
}

export function StatusPill({ status, label, pulse = false }: StatusPillProps) {
  return (
    <span className={`status-pill status-pill--${toneForStatus(status)} ${pulse ? 'is-pulsing' : ''}`}>
      <span className="status-pill__dot" />
      {label ?? humanizeStatus(status)}
    </span>
  );
}
