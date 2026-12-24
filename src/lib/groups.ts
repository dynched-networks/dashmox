import type { Mode } from '../../shared/types';

export interface VmGroup {
  id: string;
  name: string;
  description: string;
  color: string;
  vmIds: number[];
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

function isGroup(value: unknown): value is VmGroup {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<VmGroup>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.name === 'string' &&
    typeof candidate.color === 'string' &&
    Array.isArray(candidate.vmIds) &&
    candidate.vmIds.every((id) => typeof id === 'number' && Number.isInteger(id))
  );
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
        return parsed.filter(isGroup).map((group) => ({
          ...group,
          description: typeof group.description === 'string' ? group.description : '',
          createdAt: typeof group.createdAt === 'string' ? group.createdAt : new Date().toISOString(),
          updatedAt: typeof group.updatedAt === 'string' ? group.updatedAt : new Date().toISOString(),
        }));
      }
    }
  } catch {
    // Fall through to defaults when stored data is damaged or storage is blocked.
  }
  if (mode === 'demo') return DEMO_GROUPS.map((group) => ({ ...group, vmIds: [...group.vmIds] }));
  return [];
}

export function saveGroups(mode: Mode, groups: VmGroup[]): void {
  try {
    window.localStorage.setItem(storageKey(mode), JSON.stringify(groups));
  } catch {
    // Groups still work for this session when browser storage is unavailable.
  }
}
