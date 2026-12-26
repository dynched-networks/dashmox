import { MAX_DELETE_GUESTS } from '../shared/deletions.js';
import type { MigrationRun } from '../shared/types.js';
import { ApiError } from './errors.js';

interface VmIdListMessages {
  notArray: string;
  empty: string;
  tooMany: string;
}

/** Parse a vmIds list. Shared by migration requests and bulk delete requests. */
export function parseVmIdList(value: unknown, messages: VmIdListMessages): number[] {
  if (!Array.isArray(value)) throw new ApiError(400, messages.notArray);
  const vmIds: number[] = [];
  for (const item of value) {
    const vmid = typeof item === 'number' ? item : Number(item);
    if (!Number.isInteger(vmid) || vmid <= 0 || vmid > 999_999_999) {
      throw new ApiError(400, `Invalid VM ID "${String(item)}".`);
    }
    if (!vmIds.includes(vmid)) vmIds.push(vmid);
  }
  if (vmIds.length === 0) throw new ApiError(400, messages.empty);
  if (vmIds.length > MAX_DELETE_GUESTS) throw new ApiError(400, messages.tooMany);
  return vmIds;
}

/** Validate the vmIds list of a bulk delete request. */
export function normalizeDeleteVmIds(value: unknown): number[] {
  return parseVmIdList(value, {
    notArray: 'vmIds must be a list of guest IDs.',
    empty: 'Select at least one guest to delete.',
    tooMany: `You can delete at most ${MAX_DELETE_GUESTS} guests at a time.`,
  });
}

/** Guest IDs that are part of a queued or running migration. */
export function activeRunVmIds(runs: MigrationRun[]): Set<number> {
  const vmIds = new Set<number>();
  for (const run of runs) {
    if (run.status !== 'queued' && run.status !== 'running') continue;
    for (const job of run.jobs) vmIds.add(job.vmid);
  }
  return vmIds;
}
