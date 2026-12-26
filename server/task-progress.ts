/** One progress step from a Proxmox disk move task log. */
export interface DiskMoveProgress {
  /** 0 to 100 as reported by Proxmox. */
  percent: number;
  /** Copied size as Proxmox wrote it, for example "1.9 GiB". */
  transferredText: string;
  /** Disk size as Proxmox wrote it, for example "50.0 GiB". */
  totalText: string;
}

const LINE_PATTERN =
  /transferred\s+(\d+(?:\.\d+)?)\s*([KMGTP]?i?B)\s+of\s+(\d+(?:\.\d+)?)\s*([KMGTP]?i?B)\s*\(\s*(\d+(?:\.\d+)?)\s*%\s*\)/gi;

/**
 * Parse one Proxmox task log line with disk copy progress. Proxmox prints
 * lines such as "mirror-scsi0: transferred 785.0 MiB of 50.0 GiB (1.53%) in 7s"
 * (PVE 8 and 9) or "transferred 8.0 GiB of 32.0 GiB (25.00%)" for qemu-img
 * moves. Lines without a "(N%)" part, such as live memory migration status,
 * return null. When one line holds several updates, the last update wins.
 */
export function parseDiskMoveProgressLine(line: string): DiskMoveProgress | null {
  let match: RegExpExecArray | null = null;
  for (const found of line.matchAll(LINE_PATTERN)) match = found;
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
