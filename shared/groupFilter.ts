import type { StorageInfo, VmInfo } from './types.js';

export type GroupFilterStorageMode = 'any' | 'all' | 'none';
export type GroupFilterStorageScope = 'any' | 'shared' | 'local';
export type GroupFilterStatus = 'any' | 'running' | 'stopped' | 'paused';

/**
 * Rules for a filter-based workload group. Every active rule must match.
 * Empty lists mean "no rule" for that field.
 */
export interface GroupFilter {
  /** Storage IDs the VM must use. */
  storages: string[];
  storageMode: GroupFilterStorageMode;
  /** Sharing rule for every storage the VM uses. */
  storageScope: GroupFilterStorageScope;
  /** VM must run on one of these nodes. */
  nodes: string[];
  status: GroupFilterStatus;
  /** VM must have at least one of these tags. */
  tags: string[];
  /** VM must be in one of these pools. */
  pools: string[];
}

export const EMPTY_GROUP_FILTER: GroupFilter = {
  storages: [],
  storageMode: 'any',
  storageScope: 'any',
  nodes: [],
  status: 'any',
  tags: [],
  pools: [],
};

const STORAGE_MODES: GroupFilterStorageMode[] = ['any', 'all', 'none'];
const STORAGE_SCOPES: GroupFilterStorageScope[] = ['any', 'shared', 'local'];
const STATUSES: GroupFilterStatus[] = ['any', 'running', 'stopped', 'paused'];

function cleanStrings(value: unknown, max = 250): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (!text || result.includes(text)) continue;
    result.push(text);
    if (result.length >= max) break;
  }
  return result;
}

export function isGroupFilter(value: unknown): value is GroupFilter {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const filter = value as Partial<GroupFilter>;
  return (
    Array.isArray(filter.storages) &&
    filter.storages.every((item) => typeof item === 'string') &&
    STORAGE_MODES.includes(filter.storageMode as GroupFilterStorageMode) &&
    STORAGE_SCOPES.includes(filter.storageScope as GroupFilterStorageScope) &&
    Array.isArray(filter.nodes) &&
    filter.nodes.every((item) => typeof item === 'string') &&
    STATUSES.includes(filter.status as GroupFilterStatus) &&
    Array.isArray(filter.tags) &&
    filter.tags.every((item) => typeof item === 'string') &&
    Array.isArray(filter.pools) &&
    filter.pools.every((item) => typeof item === 'string')
  );
}

/** Sanitize stored or user-built filter data into a complete filter object. */
export function normalizeGroupFilter(value: unknown): GroupFilter {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? (value as Partial<GroupFilter>) : {};
  return {
    storages: cleanStrings(raw.storages),
    storageMode: STORAGE_MODES.includes(raw.storageMode as GroupFilterStorageMode)
      ? (raw.storageMode as GroupFilterStorageMode)
      : 'any',
    storageScope: STORAGE_SCOPES.includes(raw.storageScope as GroupFilterStorageScope)
      ? (raw.storageScope as GroupFilterStorageScope)
      : 'any',
    nodes: cleanStrings(raw.nodes),
    status: STATUSES.includes(raw.status as GroupFilterStatus) ? (raw.status as GroupFilterStatus) : 'any',
    tags: cleanStrings(raw.tags),
    pools: cleanStrings(raw.pools),
  };
}

export function cloneGroupFilter(filter: GroupFilter): GroupFilter {
  return {
    ...filter,
    storages: [...filter.storages],
    nodes: [...filter.nodes],
    tags: [...filter.tags],
    pools: [...filter.pools],
  };
}

/** True when at least one rule narrows the VM list. */
export function isFilterActive(filter: GroupFilter): boolean {
  return (
    filter.storages.length > 0 ||
    filter.storageScope !== 'any' ||
    filter.nodes.length > 0 ||
    filter.status !== 'any' ||
    filter.tags.length > 0 ||
    filter.pools.length > 0
  );
}

function sharedStorageMap(storages: StorageInfo[]): Map<string, boolean> {
  const map = new Map<string, boolean>();
  for (const storage of storages) map.set(storage.storage, storage.shared);
  return map;
}

/**
 * Check one VM against every active rule. Storage rules require known storage
 * data, so a VM is never matched when Dashmox could not read its configuration.
 */
export function matchesGroupFilter(
  vm: VmInfo,
  filter: GroupFilter,
  sharedByStorage: ReadonlyMap<string, boolean>,
): boolean {
  if (filter.storages.length > 0) {
    if (!vm.storagesKnown) return false;
    const used = new Set(vm.storages);
    if (filter.storageMode === 'any' && !filter.storages.some((name) => used.has(name))) return false;
    if (filter.storageMode === 'all' && !filter.storages.every((name) => used.has(name))) return false;
    if (filter.storageMode === 'none' && filter.storages.some((name) => used.has(name))) return false;
  }
  if (filter.storageScope !== 'any') {
    if (!vm.storagesKnown) return false;
    if (filter.storageScope === 'shared' && !vm.storages.every((name) => sharedByStorage.get(name) === true)) {
      return false;
    }
    if (filter.storageScope === 'local' && !vm.storages.some((name) => sharedByStorage.get(name) === false)) {
      return false;
    }
  }
  if (filter.nodes.length > 0 && !filter.nodes.includes(vm.node)) return false;
  if (filter.status !== 'any' && vm.status !== filter.status) return false;
  if (filter.tags.length > 0 && !filter.tags.some((tag) => vm.tags.includes(tag))) return false;
  if (filter.pools.length > 0 && (vm.pool === null || !filter.pools.includes(vm.pool))) return false;
  return true;
}

/** Resolve a filter to selectable QEMU VMs, sorted by VM ID. */
export function filterMatchingVms(vms: VmInfo[], filter: GroupFilter, storages: StorageInfo[]): VmInfo[] {
  const sharedByStorage = sharedStorageMap(storages);
  return vms
    .filter((vm) => vm.type === 'qemu' && !vm.template)
    .filter((vm) => matchesGroupFilter(vm, filter, sharedByStorage))
    .sort((a, b) => a.vmid - b.vmid);
}

/** Short labels that describe the active rules, for cards and summaries. */
export function describeGroupFilter(filter: GroupFilter): string[] {
  const parts: string[] = [];
  if (filter.storages.length > 0) {
    const names = filter.storages.join(', ');
    if (filter.storageMode === 'all') parts.push(`Uses all of: ${names}`);
    else if (filter.storageMode === 'none') parts.push(`Does not use: ${names}`);
    else parts.push(`Uses any of: ${names}`);
  }
  if (filter.storageScope === 'shared') parts.push('Shared storage only');
  else if (filter.storageScope === 'local') parts.push('Uses node-local storage');
  if (filter.nodes.length > 0) parts.push(`Node: ${filter.nodes.join(', ')}`);
  if (filter.status !== 'any') parts.push(filter.status.charAt(0).toUpperCase() + filter.status.slice(1));
  if (filter.tags.length > 0) parts.push(`Tag: ${filter.tags.join(', ')}`);
  if (filter.pools.length > 0) parts.push(`Pool: ${filter.pools.join(', ')}`);
  return parts;
}
