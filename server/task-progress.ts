/** One progress step from a Proxmox disk move task log. */
export interface DiskMoveProgress {
  /** 0 to 100 as reported by Proxmox. */
  percent: number;
  /** Copied size as Proxmox wrote it, for example "1.9 GiB". */
  transferredText: string;
  /** Disk size as Proxmox wrote it, for example "50.0 GiB". */
  totalText: string;
}

/** One progress step from a Proxmox live VM migration task log. */
export interface VmMigrationProgress {
  /** Copied VM memory as a percent of the VM memory size. Can pass 100 when QEMU resends changed pages. */
  percent: number;
  /** Copied memory as Proxmox wrote it, for example "1.2 GiB". */
  transferredText: string;
  /** VM memory size as Proxmox wrote it, for example "16.0 GiB". */
  totalText: string;
  /** Current copy speed as Proxmox wrote it, for example "505.3 MiB/s". */
  speedText: string;
}

const DISK_LINE_PATTERN =
  /transferred\s+(\d+(?:\.\d+)?)\s*([KMGTP]?i?B)\s+of\s+(\d+(?:\.\d+)?)\s*([KMGTP]?i?B)\s*\(\s*(\d+(?:\.\d+)?)\s*%\s*\)/gi;

// PVE 7 to 9: "migration active, transferred 139.7 MiB of 2.0 GiB VM-state, 160.3 MiB/s".
// A VFIO suffix or a dirty-memory note can follow the speed and is ignored.
const VM_MEMORY_LINE_PATTERN =
  /migration active,\s*transferred\s+(\d+(?:\.\d+)?)\s*([KMGTP]?i?B)\s+of\s+(\d+(?:\.\d+)?)\s*([KMGTP]?i?B)\s+VM-state,\s*(\d+(?:\.\d+)?)\s*([KMGTP]?i?B)\s*\/s/i;

const UNIT_POWER: Record<string, number> = { '': 0, k: 1, m: 2, g: 3, t: 4, p: 5 };

function sizeTextBytes(value: number, unit: string): number | null {
  const match = /^([kmgtp]?)(?:i?b)$/i.exec(unit);
  if (!match) return null;
  const power = UNIT_POWER[(match[1] ?? '').toLowerCase()];
  return power === undefined ? null : value * 1024 ** power;
}

/**
 * Parse one Proxmox task log line with disk copy progress. Proxmox prints
 * lines such as "mirror-scsi0: transferred 785.0 MiB of 50.0 GiB (1.53%) in 7s"
 * (PVE 8 and 9) or "transferred 8.0 GiB of 32.0 GiB (25.00%)" for qemu-img
 * moves. Lines without a "(N%)" part return null. When one line holds several
 * updates, the last update wins.
 */
export function parseDiskMoveProgressLine(line: string): DiskMoveProgress | null {
  let match: RegExpExecArray | null = null;
  for (const found of line.matchAll(DISK_LINE_PATTERN)) match = found;
  if (!match) return null;
  const percent = Number(match[5]);
  if (!Number.isFinite(percent)) return null;
  return {
    percent: Math.min(100, Math.max(0, percent)),
    transferredText: `${match[1]} ${match[2]}`,
    totalText: `${match[3]} ${match[4]}`,
  };
}

/** Return the last disk move progress line in a batch of task log lines. */
export function latestDiskMoveProgress(lines: string[]): DiskMoveProgress | null {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (line === undefined) continue;
    const progress = parseDiskMoveProgressLine(line);
    if (progress) return progress;
  }
  return null;
}

/**
 * Parse one Proxmox live migration task log line with VM memory progress.
 * PVE 7 to 9 print lines such as "migration active, transferred 139.7 MiB of
 * 2.0 GiB VM-state, 160.3 MiB/s". The percent is copied memory / memory size;
 * it can pass 100 when QEMU resends changed pages. Other lines (completion,
 * disk mirror lines, older PVE 6 raw byte counts) return null.
 */
export function parseVmMigrationProgressLine(line: string): VmMigrationProgress | null {
  const match = VM_MEMORY_LINE_PATTERN.exec(line);
  if (!match) return null;
  const transferred = sizeTextBytes(Number(match[1]), match[2]!);
  const total = sizeTextBytes(Number(match[3]), match[4]!);
  if (transferred === null || total === null || total <= 0) return null;
  return {
    percent: Math.round((transferred / total) * 10000) / 100,
    transferredText: `${match[1]} ${match[2]}`,
    totalText: `${match[3]} ${match[4]}`,
    speedText: `${match[5]} ${match[6]}/s`,
  };
}

/** Return the last live migration memory progress line in a batch of task log lines. */
export function latestVmMigrationProgress(lines: string[]): VmMigrationProgress | null {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (line === undefined) continue;
    const progress = parseVmMigrationProgressLine(line);
    if (progress) return progress;
  }
  return null;
}

/** True when a batch of live migration log lines says the memory copy is done. */
export function hasVmMigrationCompletion(lines: string[]): boolean {
  return lines.some((line) =>
    /\bmigration (?:completed\b|status:\s*completed\b|finished successfully\b)/i.test(line),
  );
}

/** Job progress value and message for one disk move progress line. */
export function diskMoveProgressStep(progress: DiskMoveProgress): { percent: number; message: string } {
  return {
    percent: progress.percent,
    message: `Copying disk: ${progress.transferredText} of ${progress.totalText} (${Number(progress.percent.toFixed(2))}%)`,
  };
}

/** Job progress value and message for one live migration memory progress line. */
export function vmMigrationProgressStep(progress: VmMigrationProgress): { percent: number; message: string } {
  const percentText = progress.percent > 100 ? '>100%' : `${Number(progress.percent.toFixed(2))}%`;
  return {
    percent: Math.min(100, progress.percent),
    message: `Copying VM memory: ${progress.transferredText} of ${progress.totalText} (${percentText}, ${progress.speedText})`,
  };
}
