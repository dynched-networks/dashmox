import { MAX_DELETE_SNAPSHOTS } from '../shared/snapshots.js';
import type { SnapshotDeleteTarget } from '../shared/types.js';
import { ApiError } from './errors.js';

/** Validate the snapshots list of a bulk snapshot delete request. */
export function normalizeSnapshotDeleteTargets(body: unknown): SnapshotDeleteTarget[] {
  const raw =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as { snapshots?: unknown }).snapshots
      : undefined;
  if (!Array.isArray(raw)) throw new ApiError(400, 'snapshots must be a list of snapshot targets.');
  const targets: SnapshotDeleteTarget[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const entry =
      item && typeof item === 'object' && !Array.isArray(item)
        ? (item as { vmid?: unknown; name?: unknown })
        : {};
    const vmid = typeof entry.vmid === 'number' ? entry.vmid : Number(entry.vmid);
    if (!Number.isInteger(vmid) || vmid <= 0 || vmid > 999_999_999) {
      throw new ApiError(400, `Invalid guest ID "${String(entry.vmid)}".`);
    }
    const name = entry.name;
    if (
      typeof name !== 'string' ||
      name.length === 0 ||
      name.length > 128 ||
      /[\u0000-\u001f\u007f]/.test(name)
    ) {
      throw new ApiError(400, 'Every snapshot needs a snapshot name of 1 to 128 characters.');
    }
    if (name === 'current') throw new ApiError(400, 'The current state is not a snapshot and cannot be deleted.');
    const key = `${vmid}\n${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({ vmid, name });
  }
  if (targets.length === 0) throw new ApiError(400, 'Select at least one snapshot to delete.');
  if (targets.length > MAX_DELETE_SNAPSHOTS) {
    throw new ApiError(400, `You can delete at most ${MAX_DELETE_SNAPSHOTS} snapshots at a time.`);
  }
  return targets;
}
