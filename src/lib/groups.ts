import type { Mode, StorageInfo, VmInfo } from '../../shared/types';
import {
  EMPTY_GROUP_FILTER,
  cloneGroupFilter,
  filterMatchingVms,
  isFilterActive,
  normalizeGroupFilter,
  type GroupFilter,
} from '../../shared/groupFilter';

export type { GroupFilter } from '../../shared/groupFilter';

export interface VmGroup {
  id: string;
  name: string;
  description: string;
  color: string;
  /** Explicit VM IDs for a manual group. Empty for a filter group. */
  vmIds: number[];
  /** When set, group members are the VMs that match these rules against live cluster data. */
  filter?: GroupFilter | null;
  createdAt: string;
  updatedAt: string;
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
    vmIds: [],
    filter: { ...EMPTY_GROUP_FILTER, pools: ['data'] },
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

function isGroup(value: unknown): value is VmGroup {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<VmGroup>;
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

function normalizeStoredGroup(group: VmGroup): VmGroup {
  const normalized = group.filter ? normalizeGroupFilter(group.filter) : null;
  const filter = normalized && isFilterActive(normalized) ? normalized : null;
  return {
    ...group,
    vmIds: [...group.vmIds],
    filter,
    description: typeof group.description === 'string' ? group.description : '',
    createdAt: typeof group.createdAt === 'string' ? group.createdAt : new Date().toISOString(),
    updatedAt: typeof group.updatedAt === 'string' ? group.updatedAt : new Date().toISOString(),
  };
}

export function newGroupId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `group-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
}

export function loadGroups(mode: Mode): VmGroup[] {
  try {
    const raw = window.localStorage.getItem(storageKey(mode));
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter(isGroup).map(normalizeStoredGroup);
      }
    }
  } catch {
    // Fall through to defaults when stored data is damaged or storage is blocked.
  }
  if (mode === 'demo') {
    return DEMO_GROUPS.map((group) => ({
      ...group,
      vmIds: [...group.vmIds],
      filter: group.filter ? cloneGroupFilter(group.filter) : null,
    }));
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

/**
 * Resolve the current VMs of a group. Manual groups use their saved VM IDs.
 * Filter groups run their rules against fresh cluster data every time.
 */
export function resolveGroupMembers(group: VmGroup, vms: VmInfo[], storages: StorageInfo[]): VmInfo[] {
  if (group.filter) return filterMatchingVms(vms, group.filter, storages);
  const selectable = new Map(
    vms.filter((vm) => vm.type === 'qemu' && !vm.template).map((vm) => [vm.vmid, vm]),
  );
  return group.vmIds.map((id) => selectable.get(id)).filter((vm): vm is VmInfo => Boolean(vm));
}
