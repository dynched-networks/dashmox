import type { ReactNode } from 'react';
import { clamp01 } from '../lib/format';

export type MeterTone = 'accent' | 'ok' | 'warn' | 'danger' | 'muted' | 'info';

interface MeterProps {
  value: number;
  tone?: MeterTone;
  size?: 'sm' | 'md' | 'lg';
  label?: string;
  indeterminate?: boolean;
}

export function Meter({ value, tone = 'accent', size = 'md', label, indeterminate = false }: MeterProps) {
  const percent = Math.round(clamp01(value) * 100);
  return (
    <div
      className={`meter meter--${size} ${indeterminate ? 'is-indeterminate' : ''}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : percent}
      aria-label={label}
    >
      <span
        className={`meter__fill meter__fill--${tone}`}
        style={indeterminate ? undefined : { width: `${percent}%` }}
      />
    </div>
  );
}

export function usageTone(fraction: number): MeterTone {
  if (fraction >= 0.9) return 'danger';
  if (fraction >= 0.75) return 'warn';
  return 'accent';
}

interface RingGaugeProps {
  value: number;
  size?: number;
  stroke?: number;
  tone?: MeterTone;
  label?: string;
  children?: ReactNode;
}

export function RingGauge({ value, size = 118, stroke = 10, tone = 'accent', label, children }: RingGaugeProps) {
  const radius = 54;
  const circumference = 2 * Math.PI * radius;
  const fraction = clamp01(value);
  const dash = circumference * fraction;
  return (
    <div
      className="ring"
      style={{ width: size, height: size }}
      role="img"
      aria-label={label ?? `${Math.round(fraction * 100)} percent`}
    >
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle className="ring__track" cx="60" cy="60" r={radius} strokeWidth={stroke} />
        <circle
          className={`ring__value ring__value--${tone}`}
          cx="60"
          cy="60"
          r={radius}
          strokeWidth={stroke}
          strokeDasharray={`${dash} ${circumference - dash}`}
          strokeLinecap="round"
          transform="rotate(-90 60 60)"
        />
      </svg>
      <div className="ring__center">{children}</div>
    </div>
  );
}
