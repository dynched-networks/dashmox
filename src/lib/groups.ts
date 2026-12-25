import type { Mode, StorageInfo, VmInfo } from '../../shared/types';
import {
  filterMatchingVms,
  isFilterActive,
  normalizeGroupFilter,
  type GroupFilter,
} from '../../shared/groupFilter';

export interface VmGroup {
  id: string;
  name: string;
  description: string;
  color: string;
  /** Explicit VM IDs in this group. */
  vmIds: number[];
  createdAt: string;
  updatedAt: string;
}

interface StoredVmGroup extends Omit<VmGroup, 'vmIds'> {
  vmIds: number[];
  /** Older versions saved filter rules here instead of a VM list. */
  filter?: unknown;
}

export const GROUP_COLORS = ['#ff7a45', '#4fc3f7', '#b7e84a', '#c49bff', '#ff85b3', '#ffd166'];

const DEMO_GROUPS: VmGroup[] = [
  {
    id: 'demo-production-core',
    name: 'Production core',
    description: 'Customer-facing services with the tightest recovery targets.',
    color: '#ff7a45',
    vmIds: [101, 102, 103, 104, 105],
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
  },
  {
    id: 'demo-data-services',
    name: 'Data services',
    description: 'Databases, object storage, and observability.',
    color: '#4fc3f7',
    vmIds: [106, 107, 108],
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
  },
  {
    id: 'demo-lab-edge',
    name: 'Lab & edge',
    description: 'Build agents, staging, and internal tooling.',
    color: '#b7e84a',
    vmIds: [110, 111, 112],
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
  },
];

function storageKey(mode: Mode): string {
  return `dashmox.groups.${mode}.v1`;
}

function isStoredGroup(value: unknown): value is StoredVmGroup {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<StoredVmGroup>;
  const filterOk =
    candidate.filter === undefined ||
    candidate.filter === null ||
    (typeof candidate.filter === 'object' && !Array.isArray(candidate.filter));
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.name === 'string' &&
    typeof candidate.color === 'string' &&
    Array.isArray(candidate.vmIds) &&
    candidate.vmIds.every((id) => typeof id === 'number' && Number.isInteger(id)) &&
    filterOk
  );
}

/** Rules other than storage that a VM can be checked against when its storage data is not readable. */
function matchesNonStorageRules(vm: VmInfo, filter: GroupFilter): boolean {
  if (filter.nodes.length > 0 && !filter.nodes.includes(vm.node)) return false;
  if (filter.status !== 'any' && vm.status !== filter.status) return false;
  if (filter.tags.length > 0 && !filter.tags.some((tag) => vm.tags.includes(tag))) return false;
  if (filter.pools.length > 0 && (vm.pool === null || !filter.pools.includes(vm.pool))) return false;
  return true;
}

/**
 * Groups are fixed VM lists. Older versions could save a group with filter
 * rules instead; resolve those rules once against the current cluster and
 * keep the matching VM IDs. A VM whose storage cannot be read cannot be
 * tested against storage rules, so it is kept when its other rules match.
 * That can add an extra VM, but it never drops one during conversion.
 */
function migrateStoredGroup(
  group: StoredVmGroup,
  vms: VmInfo[],
  storages: StorageInfo[],
): { group: VmGroup; migrated: boolean } {
  const { filter, ...base } = group;
  let migrated = false;
  let vmIds = [...base.vmIds];
  if (filter && typeof filter === 'object' && !Array.isArray(filter)) {
    const normalized = normalizeGroupFilter(filter);
    if (isFilterActive(normalized)) {
      const ids = new Set(filterMatchingVms(vms, normalized, storages).map((vm) => vm.vmid));
      const usesStorage = normalized.storages.length > 0 || normalized.storageScope !== 'any';
      if (usesStorage) {
        for (const vm of vms) {
          if (vm.type !== 'qemu' || vm.template || vm.storagesKnown) continue;
          if (matchesNonStorageRules(vm, normalized)) ids.add(vm.vmid);
        }
      }
      vmIds = [...new Set([...vmIds, ...ids])].sort((a, b) => a - b);
    }
    migrated = true;
  }
  return {
    migrated,
    group: {
      id: base.id,
      name: base.name,
      description: typeof base.description === 'string' ? base.description : '',
      color: base.color,
      vmIds,
      createdAt: typeof base.createdAt === 'string' ? base.createdAt : new Date().toISOString(),
      updatedAt: typeof base.updatedAt === 'string' ? base.updatedAt : new Date().toISOString(),
    },
  };
}

export function newGroupId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `group-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
}

export function loadGroups(mode: Mode, vms: VmInfo[], storages: StorageInfo[]): VmGroup[] {
  try {
    const raw = window.localStorage.getItem(storageKey(mode));
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const results = parsed
          .filter(isStoredGroup)
          .map((group) => migrateStoredGroup(group, vms, storages));
        const groups = results.map((result) => result.group);
        if (results.some((result) => result.migrated)) saveGroups(mode, groups);
        return groups;
      }
    }
  } catch {
    // Fall through to defaults when stored data is damaged or storage is blocked.
  }
  if (mode === 'demo') {
    return DEMO_GROUPS.map((group) => ({ ...group, vmIds: [...group.vmIds] }));
  }
  return [];
}

export function saveGroups(mode: Mode, groups: VmGroup[]): void {
  try {
    window.localStorage.setItem(storageKey(mode), JSON.stringify(groups));
  } catch {
    // Groups still work for this session when browser storage is unavailable.
  }
}

/** Resolve the VMs of a group from its fixed VM IDs. */
export function resolveGroupMembers(group: VmGroup, vms: VmInfo[]): VmInfo[] {
  const selectable = new Map(
    vms.filter((vm) => vm.type === 'qemu' && !vm.template).map((vm) => [vm.vmid, vm]),
  );
  return group.vmIds.map((id) => selectable.get(id)).filter((vm): vm is VmInfo => Boolean(vm));
}
