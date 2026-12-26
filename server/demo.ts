import type {
  GuestDeleteFact,
  GuestDeleteOutcome,
  HostMigrationJob,
  HostMigrationRequest,
  HostPlanFacts,
  MigrationJob,
  NodeInfo,
  NodePlanFact,
  Overview,
  PlanFacts,
  PlanRequest,
  SnapshotDeleteFact,
  SnapshotDeleteOutcome,
  SnapshotDeleteTarget,
  SnapshotInfo,
  SnapshotListResult,
  VmDiskFact,
  VmInfo,
  VmPlanFact,
  VmStatus,
  VmType,
} from '../shared/types.js';
import type { JobHooks, JobResult, StorageEngine } from './engine.js';
import { cancelledError } from './errors.js';
import { storageAttachmentsFor, storagesFromAttachments } from './planner.js';
import { aggregateStorages, toNodeStatus, type RawStorageEntry } from './storage.js';
import { clamp, formatBytes } from './util.js';

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;
const TiB = 1024 ** 4;
const m = (n: number): number => n * MiB;
const g = (n: number): number => Math.round(n * GiB);
const t = (n: number): number => Math.round(n * TiB);

interface StorageSeed {
  storage: string;
  type: string;
  shared: boolean;
  content: string[];
  supportedFormats: string[];
  perNode: Record<string, { total: number; used: number }>;
}

function allNodes(total: number, used: number): Record<string, { total: number; used: number }> {
  return {
    'pve-01': { total, used },
    'pve-02': { total, used },
    'pve-03': { total, used },
  };
}

const STORAGE_SEEDS: StorageSeed[] = [
  {
    storage: 'ceph-nvme',
    type: 'rbd',
    shared: true,
    content: ['images', 'rootdir'],
    supportedFormats: ['raw'],
    perNode: allNodes(t(8), t(1.24)),
  },
  {
    storage: 'ceph-hdd',
    type: 'rbd',
    shared: true,
    content: ['images', 'rootdir'],
    supportedFormats: ['raw'],
    perNode: allNodes(t(24), t(9.8)),
  },
  {
    storage: 'nfs-vault',
    type: 'nfs',
    shared: true,
    content: ['images', 'backup', 'iso'],
    supportedFormats: ['raw', 'qcow2', 'vmdk'],
    // Shared NFS share is mounted on pve-01 and pve-02 only, so host migrations
    // to pve-03 block VMs that keep disks on it.
    perNode: {
      'pve-01': { total: t(12), used: t(2.4) },
      'pve-02': { total: t(12), used: t(2.4) },
    },
  },
  {
    storage: 'local-zfs',
    type: 'zfspool',
    shared: false,
    content: ['images', 'rootdir'],
    supportedFormats: ['raw'],
    perNode: {
      'pve-01': { total: t(1.92), used: t(0.41) },
      'pve-02': { total: t(1.92), used: t(0.71) },
      'pve-03': { total: t(3.84), used: t(3.18) },
    },
  },
  {
    storage: 'local',
    type: 'dir',
    shared: false,
    content: ['iso', 'vztmpl', 'backup'],
    supportedFormats: [],
    perNode: {
      'pve-01': { total: g(100), used: g(21) },
      'pve-02': { total: g(100), used: g(34) },
      'pve-03': { total: g(100), used: g(18) },
    },
  },
];

function buildStorages(seeds: StorageSeed[]): Record<string, RawStorageEntry[]> {
  const byNode: Record<string, RawStorageEntry[]> = {};
  for (const seed of seeds) {
    for (const [node, usage] of Object.entries(seed.perNode)) {
      const total = Math.round(usage.total);
      const used = clamp(Math.round(usage.used), 0, total);
      const avail = total - used;
      (byNode[node] ??= []).push({
        storage: seed.storage,
        type: seed.type,
        content: [...seed.content],
        enabled: true,
        active: true,
        shared: seed.shared,
        total,
        used,
        avail,
        usedFraction: total > 0 ? used / total : 0,
        supportedFormats: [...seed.supportedFormats],
      });
    }
  }
  return byNode;
}

interface DemoNodeSeed {
  node: string;
  version: string;
  cpu: number;
  maxcpu: number;
  mem: number;
  maxmem: number;
  disk: number;
  maxdisk: number;
  uptimeBase: number;
  level: string | null;
}

const NODE_SEEDS: DemoNodeSeed[] = [
  {
    node: 'pve-01',
    version: '9.1.4',
    cpu: 0.34,
    maxcpu: 16,
    mem: g(58.4),
    maxmem: g(128),
    disk: t(0.84),
    maxdisk: t(1.92),
    uptimeBase: 2_451_200,
    level: null,
  },
  {
    node: 'pve-02',
    version: '9.1.4',
    cpu: 0.47,
    maxcpu: 16,
    mem: g(74.2),
    maxmem: g(128),
    disk: t(0.91),
    maxdisk: t(1.92),
    uptimeBase: 1_890_400,
    level: null,
  },
  {
    node: 'pve-03',
    version: '9.1.4',
    cpu: 0.29,
    maxcpu: 12,
    mem: g(46.8),
    maxmem: g(96),
    disk: t(3.05),
    maxdisk: t(3.84),
    uptimeBase: 3_102_800,
    level: null,
  },
];

interface VmSeed {
  vmid: number;
  name: string;
  node: string;
  status: 'running' | 'stopped';
  type?: VmType;
  template?: boolean;
  snapshots?: Array<{ name: string; description?: string; ageHours: number; vmstate?: boolean }>;
  cpuLoad: number | null;
  maxcpu: number;
  memGiB: number;
  maxmemGiB: number;
  uptimeBase: number | null;
  tags: string[];
  pool?: string | null;
  usedRatio: number;
  disks?: Array<[key: string, storage: string, sizeBytes: number, unused?: boolean]>;
  lxcDiskGiB?: number;
  /** Storage that holds the container root filesystem in the demo cluster. */
  lxcStorage?: string;
}

const VM_SEEDS: VmSeed[] = [
  {
    vmid: 101,
    name: 'edge-gateway',
    node: 'pve-01',
    status: 'running',
    cpuLoad: 0.22,
    maxcpu: 4,
    memGiB: 5.4,
    maxmemGiB: 8,
    uptimeBase: 1_284_000,
    tags: ['prod', 'edge'],
    pool: 'production',
    usedRatio: 0.62,
    disks: [
      ['scsi0', 'ceph-nvme', g(48)],
      ['scsi1', 'local-zfs', g(120)],
    ],
  },
  {
    vmid: 102,
    name: 'orders-api',
    node: 'pve-02',
    status: 'running',
    snapshots: [{ name: 'pre-upgrade', description: 'Before app upgrade to 4.2', ageHours: 24 * 30 }],
    cpuLoad: 0.41,
    maxcpu: 8,
    memGiB: 17.2,
    maxmemGiB: 24,
    uptimeBase: 962_000,
    tags: ['prod', 'api'],
    pool: 'production',
    usedRatio: 0.71,
    disks: [
      ['scsi0', 'ceph-hdd', g(120)],
      ['scsi1', 'ceph-hdd', g(500)],
      ['scsi2', 'ceph-nvme', g(64)],
      ['efidisk0', 'ceph-hdd', m(4)],
    ],
  },
  {
    vmid: 103,
    name: 'payments-db',
    node: 'pve-03',
    status: 'running',
    cpuLoad: 0.58,
    maxcpu: 12,
    memGiB: 35.4,
    maxmemGiB: 48,
    uptimeBase: 2_116_000,
    tags: ['prod', 'db'],
    pool: 'production',
    usedRatio: 0.78,
    disks: [
      ['scsi0', 'local-zfs', g(800)],
      ['scsi1', 'local-zfs', g(1800)],
      ['scsi2', 'ceph-hdd', g(100)],
    ],
  },
  {
    vmid: 104,
    name: 'redis-cache',
    node: 'pve-02',
    status: 'running',
    cpuLoad: 0.12,
    maxcpu: 4,
    memGiB: 9.8,
    maxmemGiB: 16,
    uptimeBase: 1_552_000,
    tags: ['prod', 'cache'],
    pool: 'production',
    usedRatio: 0.48,
    disks: [['scsi0', 'local-zfs', g(64)]],
  },
  {
    vmid: 105,
    name: 'worker-pool',
    node: 'pve-01',
    status: 'stopped',
    snapshots: [{ name: 'before-rebuild', description: 'Before OS rebuild', ageHours: 24 * 19 }],
    cpuLoad: null,
    maxcpu: 8,
    memGiB: 0,
    maxmemGiB: 16,
    uptimeBase: null,
    tags: ['prod', 'batch'],
    pool: 'production',
    usedRatio: 0.55,
    disks: [
      ['scsi0', 'nfs-vault', g(160)],
      ['unused0', 'ceph-hdd', g(400), true],
    ],
  },
  {
    vmid: 106,
    name: 'analytics-pg',
    node: 'pve-03',
    status: 'running',
    cpuLoad: 0.31,
    maxcpu: 8,
    memGiB: 22.6,
    maxmemGiB: 32,
    uptimeBase: 1_740_000,
    tags: ['data', 'postgres'],
    pool: 'data',
    usedRatio: 0.66,
    disks: [
      ['scsi0', 'ceph-hdd', g(1200)],
      ['scsi1', 'local-zfs', g(300)],
    ],
  },
  {
    vmid: 107,
    name: 'object-store',
    node: 'pve-01',
    status: 'running',
    snapshots: [
      { name: 'weekly-2026-12-14', description: 'Weekly snapshot before log cleanup', ageHours: 24 * 11 },
      { name: 'weekly-2026-12-21', description: 'Before bucket policy change', ageHours: 24 * 4, vmstate: true },
    ],
    cpuLoad: 0.38,
    maxcpu: 8,
    memGiB: 19.8,
    maxmemGiB: 32,
    uptimeBase: 2_864_000,
    tags: ['data', 's3'],
    pool: 'data',
    usedRatio: 0.57,
    disks: [
      ['scsi0', 'ceph-hdd', g(2000)],
      ['scsi1', 'ceph-hdd', g(4000)],
    ],
  },
  {
    vmid: 108,
    name: 'metrics-tsdb',
    node: 'pve-02',
    status: 'running',
    cpuLoad: 0.19,
    maxcpu: 4,
    memGiB: 10.4,
    maxmemGiB: 16,
    uptimeBase: 1_008_000,
    tags: ['data', 'metrics'],
    pool: 'data',
    usedRatio: 0.51,
    disks: [['scsi0', 'local-zfs', g(500)]],
  },
  {
    vmid: 110,
    name: 'gitlab-runner',
    node: 'pve-01',
    status: 'running',
    cpuLoad: 0.09,
    maxcpu: 4,
    memGiB: 3.6,
    maxmemGiB: 8,
    uptimeBase: 418_000,
    tags: ['lab', 'ci'],
    pool: 'lab',
    usedRatio: 0.42,
    disks: [['scsi0', 'local-zfs', g(80)]],
  },
  {
    vmid: 111,
    name: 'staging-app',
    node: 'pve-02',
    status: 'stopped',
    snapshots: [{ name: 'release-2026-12', description: 'Before December release', ageHours: 24 * 7 }],
    cpuLoad: null,
    maxcpu: 4,
    memGiB: 0,
    maxmemGiB: 8,
    uptimeBase: null,
    tags: ['lab', 'staging'],
    pool: 'lab',
    usedRatio: 0.39,
    disks: [
      ['scsi0', 'nfs-vault', g(100)],
      ['scsi1', 'nfs-vault', g(50)],
    ],
  },
  {
    vmid: 112,
    name: 'windows-build',
    node: 'pve-03',
    status: 'stopped',
    cpuLoad: null,
    maxcpu: 8,
    memGiB: 0,
    maxmemGiB: 32,
    uptimeBase: null,
    tags: ['lab', 'windows'],
    pool: 'lab',
    usedRatio: 0.6,
    disks: [
      ['scsi0', 'ceph-hdd', g(200)],
      ['efidisk0', 'ceph-hdd', m(4)],
      ['tpmstate0', 'ceph-hdd', m(4)],
    ],
  },
  {
    vmid: 9000,
    name: 'debian-13-template',
    node: 'pve-01',
    status: 'stopped',
    template: true,
    cpuLoad: null,
    maxcpu: 2,
    memGiB: 0,
    maxmemGiB: 2,
    uptimeBase: null,
    tags: ['template'],
    pool: null,
    usedRatio: 0.25,
    disks: [['scsi0', 'local-zfs', g(8)]],
  },
  {
    vmid: 120,
    name: 'dns-adguard',
    node: 'pve-03',
    status: 'running',
    type: 'lxc',
    snapshots: [{ name: 'pre-update', description: 'Before AdGuard Home update', ageHours: 24 * 2 }],
    cpuLoad: 0.04,
    maxcpu: 1,
    memGiB: 0.42,
    maxmemGiB: 1,
    uptimeBase: 2_008_000,
    tags: ['infra', 'dns'],
    pool: 'infra',
    usedRatio: 0.35,
    lxcDiskGiB: 8,
    lxcStorage: 'local-zfs',
  },
];

interface DemoSnapshot {
  name: string;
  description: string | null;
  /** Creation time in Unix seconds. */
  snaptime: number;
  vmstate: boolean;
}

interface DemoVm {
  fact: VmPlanFact;
  cpuLoad: number | null;
  maxcpu: number;
  mem: number;
  maxmem: number;
  uptimeBase: number | null;
  tags: string[];
  pool: string | null;
  usedRatio: number;
  lxcMaxDisk: number | null;
  lxcStorage: string | null;
  snapshotList: DemoSnapshot[];
}

function makeDisk(
  vmid: number,
  key: string,
  storage: string,
  sizeBytes: number,
  unused: boolean,
): VmDiskFact {
  const match = /(\d+)$/.exec(key);
  const index = match ? Number(match[1]) : 0;
  return {
    key,
    sourceStorage: storage,
    volid: `${storage}:vm-${vmid}-disk-${unused ? 90 + index : index}`,
    sizeBytes,
    unused,
  };
}

function createVm(seed: VmSeed): DemoVm {
  const type = seed.type ?? 'qemu';
  const template = seed.template ?? false;
  const disks =
    seed.disks?.map(([key, storage, sizeBytes, unused]) =>
      makeDisk(seed.vmid, key, storage, sizeBytes, unused ?? false),
    ) ?? [];
  const status: VmStatus = seed.status;
  const now = Date.now();
  const snapshotList: DemoSnapshot[] = (seed.snapshots ?? []).map((snapshot) => ({
    name: snapshot.name,
    description: snapshot.description ?? null,
    snaptime: Math.round((now - snapshot.ageHours * 3_600_000) / 1000),
    vmstate: snapshot.vmstate ?? false,
  }));
  return {
    fact: {
      vmid: seed.vmid,
      name: seed.name,
      node: seed.node,
      status,
      type,
      template,
      maxmem: g(seed.maxmemGiB),
      disks,
      snapshots: snapshotList.length,
    },
    cpuLoad: seed.cpuLoad,
    maxcpu: seed.maxcpu,
    mem: g(seed.memGiB),
    maxmem: g(seed.maxmemGiB),
    uptimeBase: seed.uptimeBase,
    tags: [...seed.tags],
    pool: seed.pool ?? null,
    usedRatio: seed.usedRatio,
    lxcMaxDisk: seed.lxcDiskGiB ? g(seed.lxcDiskGiB) : null,
    lxcStorage: seed.lxcStorage ?? null,
    snapshotList,
  };
}

/**
 * Self-contained demo cluster. All moves are simulated in memory and update the
 * demo VM disk locations and storage usage, so repeated plans behave consistently.
 */
export class DemoEngine implements StorageEngine {
  readonly mode = 'demo' as const;
  private readonly createdAt = Date.now();
  private readonly vms: DemoVm[];
  private readonly nodes: DemoNodeSeed[];
  private readonly storagesByNode: Record<string, RawStorageEntry[]>;

  constructor() {
    this.vms = VM_SEEDS.map(createVm);
    this.nodes = NODE_SEEDS.map((node) => ({ ...node }));
    this.storagesByNode = buildStorages(STORAGE_SEEDS);
  }

  async getOverview(): Promise<Overview> {
    const elapsed = Math.max(0, (Date.now() - this.createdAt) / 1000);

    const vms: VmInfo[] = this.vms
      .map((vm): VmInfo => {
        const fact = vm.fact;
        const running = fact.status === 'running';
        const diskTotal =
          fact.type === 'qemu'
            ? fact.disks.reduce((sum, disk) => sum + disk.sizeBytes, 0)
            : (vm.lxcMaxDisk ?? 0);
        const inspectable = fact.type === 'qemu' && !fact.template;
        const storageAttachments =
          fact.type === 'lxc'
            ? vm.lxcStorage
              ? [
                  {
                    storage: vm.lxcStorage,
                    key: 'rootfs',
                    volid: `${vm.lxcStorage}:subvol-${fact.vmid}-disk-0`,
                    sizeBytes: vm.lxcMaxDisk ?? 0,
                    unused: false,
                    kind: 'disk' as const,
                  },
                ]
              : []
            : storageAttachmentsFor(fact.disks);
        return {
          vmid: fact.vmid,
          name: fact.name,
          node: fact.node,
          type: fact.type,
          status: fact.status,
          cpu: running ? vm.cpuLoad : null,
          maxcpu: vm.maxcpu,
          mem: running ? vm.mem : 0,
          maxmem: vm.maxmem,
          disk: Math.round(diskTotal * vm.usedRatio),
          maxdisk: diskTotal,
          uptimeSec: running && vm.uptimeBase !== null ? Math.round(vm.uptimeBase + elapsed) : null,
          tags: [...vm.tags],
          pool: vm.pool,
          template: fact.template,
          storages: inspectable ? storagesFromAttachments(storageAttachments) : [],
          storagesKnown: inspectable,
          storageAttachments,
        };
      })
      .sort((a, b) => a.vmid - b.vmid);

    const nodes: NodeInfo[] = this.nodes
      .map((node): NodeInfo => {
        const guests = vms.filter((vm) => vm.node === node.node && !vm.template);
        return {
          node: node.node,
          version: node.version,
          status: 'online',
          cpu: node.cpu,
          maxcpu: node.maxcpu,
          mem: node.mem,
          maxmem: node.maxmem,
          disk: node.disk,
          maxdisk: node.maxdisk,
          uptimeSec: Math.round(node.uptimeBase + elapsed),
          guests: guests.length,
          runningGuests: guests.filter((vm) => vm.status === 'running').length,
          level: node.level,
        };
      })
      .sort((a, b) => a.node.localeCompare(b.node));

    return {
      mode: 'demo',
      clusterName: 'Northstar',
      version: '9.1.4',
      quorum: true,
      nodeCount: nodes.length,
      onlineNodes: nodes.filter((node) => node.status === 'online').length,
      nodes,
      vms,
      storages: aggregateStorages(this.storagesByNode),
      generatedAt: new Date().toISOString(),
    };
  }

  async collectPlanFacts(vmIds: number[]): Promise<PlanFacts> {
    const vms = vmIds.map((vmid): VmPlanFact => {
      const vm = this.vms.find((candidate) => candidate.fact.vmid === vmid);
      if (!vm) {
        return {
          vmid,
          name: `VM ${vmid}`,
          node: '',
          status: 'unknown',
          type: 'qemu',
          template: false,
          missing: true,
          maxmem: 0,
          disks: [],
          snapshots: 0,
        };
      }
      return structuredClone(vm.fact);
    });
    const storagesByNode: PlanFacts['storagesByNode'] = {};
    for (const [node, entries] of Object.entries(this.storagesByNode)) {
      storagesByNode[node] = entries.map((entry) => toNodeStatus(structuredClone(entry), node));
    }
    return { vms, storagesByNode };
  }

  async collectHostPlanFacts(vmIds: number[], targetNode: string): Promise<HostPlanFacts> {
    const vms = vmIds.map((vmid): VmPlanFact => {
      const vm = this.vms.find((candidate) => candidate.fact.vmid === vmid);
      if (!vm) {
        return {
          vmid,
          name: `VM ${vmid}`,
          node: '',
          status: 'unknown',
          type: 'qemu',
          template: false,
          missing: true,
          maxmem: 0,
          disks: [],
          snapshots: 0,
        };
      }
      return structuredClone(vm.fact);
    });

    const needed = new Set<string>([targetNode]);
    for (const vm of vms) {
      if (!vm.missing && !vm.template && vm.type === 'qemu' && vm.node) needed.add(vm.node);
    }
    const nodes: NodePlanFact[] = [...needed]
      .sort((a, b) => a.localeCompare(b))
      .map((node): NodePlanFact => {
        const seed = this.nodes.find((item) => item.node === node);
        if (!seed) {
          return { node, status: 'unknown', missing: true, cpu: null, maxcpu: 0, mem: 0, maxmem: 0 };
        }
        return {
          node,
          status: 'online',
          cpu: seed.cpu,
          maxcpu: seed.maxcpu,
          mem: seed.mem,
          maxmem: seed.maxmem,
        };
      });

    const storagesByNode: HostPlanFacts['storagesByNode'] = {};
    for (const [node, entries] of Object.entries(this.storagesByNode)) {
      storagesByNode[node] = entries.map((entry) => toNodeStatus(structuredClone(entry), node));
    }
    return { vms, nodes, storagesByNode };
  }

  async collectDeleteFacts(vmIds: number[]): Promise<GuestDeleteFact[]> {
    return vmIds.map((vmid): GuestDeleteFact => {
      const vm = this.vms.find((candidate) => candidate.fact.vmid === vmid);
      if (!vm) {
        return {
          vmid,
          name: `VM ${vmid}`,
          node: '',
          type: 'qemu',
          status: 'unknown',
          lock: null,
          nodeStatus: 'unknown',
          missing: true,
        };
      }
      return {
        vmid,
        name: vm.fact.name,
        node: vm.fact.node,
        type: vm.fact.type,
        status: vm.fact.status,
        lock: null,
        nodeStatus: 'online',
      };
    });
  }

  async deleteGuest(fact: GuestDeleteFact): Promise<GuestDeleteOutcome> {
    // Simulated task time, so the UI shows its busy state.
    await new Promise((resolve) => setTimeout(resolve, 180));
    const base = { vmid: fact.vmid, name: fact.name, node: fact.node, type: fact.type };
    const index = this.vms.findIndex((candidate) => candidate.fact.vmid === fact.vmid);
    if (index < 0) {
      return { ...base, ok: false, warning: null, error: `VM ${fact.vmid} is not in the cluster.` };
    }
    const vm = this.vms[index]!;
    if (vm.fact.status !== 'stopped') {
      return {
        ...base,
        ok: false,
        warning: null,
        error: `${vm.fact.name} is ${vm.fact.status}. Stop it before you delete it.`,
      };
    }
    // Proxmox removes every disk in the guest configuration, including unused disks.
    for (const disk of vm.fact.disks) this.adjustStorage(disk.sourceStorage, vm.fact.node, -disk.sizeBytes);
    if (vm.fact.disks.length === 0 && vm.lxcStorage && vm.lxcMaxDisk) {
      this.adjustStorage(vm.lxcStorage, vm.fact.node, -vm.lxcMaxDisk);
    }
    this.vms.splice(index, 1);
    return { ...base, ok: true, warning: null, error: null };
  }

  async collectSnapshots(): Promise<SnapshotListResult> {
    const snapshots: SnapshotInfo[] = [];
    for (const vm of this.vms) {
      for (const snapshot of vm.snapshotList) {
        snapshots.push({
          vmid: vm.fact.vmid,
          vmName: vm.fact.name,
          vmType: vm.fact.type,
          node: vm.fact.node,
          name: snapshot.name,
          description: snapshot.description,
          snaptime: snapshot.snaptime,
          vmstate: snapshot.vmstate,
        });
      }
    }
    snapshots.sort(
      (a, b) =>
        (b.snaptime ?? 0) - (a.snaptime ?? 0) ||
        a.vmName.localeCompare(b.vmName) ||
        a.name.localeCompare(b.name),
    );
    return { snapshots, skipped: [], generatedAt: new Date().toISOString() };
  }

  async collectSnapshotDeleteFacts(targets: SnapshotDeleteTarget[]): Promise<SnapshotDeleteFact[]> {
    return targets.map((target): SnapshotDeleteFact => {
      const vm = this.vms.find((candidate) => candidate.fact.vmid === target.vmid);
      if (!vm) {
        return {
          vmid: target.vmid,
          vmName: `VM ${target.vmid}`,
          vmType: 'qemu',
          node: '',
          snapshotName: target.name,
          lock: null,
          nodeStatus: 'unknown',
          missingGuest: true,
        };
      }
      const base = {
        vmid: target.vmid,
        vmName: vm.fact.name,
        vmType: vm.fact.type,
        node: vm.fact.node,
        snapshotName: target.name,
        lock: null,
        nodeStatus: 'online' as const,
      };
      return vm.snapshotList.some((snapshot) => snapshot.name === target.name)
        ? base
        : { ...base, missingSnapshot: true };
    });
  }

  async deleteSnapshot(fact: SnapshotDeleteFact): Promise<SnapshotDeleteOutcome> {
    // Simulated task time, so the UI shows its busy state.
    await new Promise((resolve) => setTimeout(resolve, 180));
    const base = {
      vmid: fact.vmid,
      vmName: fact.vmName,
      vmType: fact.vmType,
      node: fact.node,
      snapshotName: fact.snapshotName,
    };
    const vm = this.vms.find((candidate) => candidate.fact.vmid === fact.vmid);
    if (!vm) return { ...base, ok: false, warning: null, error: `Guest ${fact.vmid} is not in the cluster.` };
    const index = vm.snapshotList.findIndex((snapshot) => snapshot.name === fact.snapshotName);
    if (index < 0) {
      return {
        ...base,
        ok: false,
        warning: null,
        error: `Snapshot "${fact.snapshotName}" does not exist on ${vm.fact.name}.`,
      };
    }
    vm.snapshotList.splice(index, 1);
    vm.fact.snapshots = vm.snapshotList.length;
    return { ...base, ok: true, warning: null, error: null };
  }

  async executeDisk(
    job: MigrationJob,
    request: PlanRequest,
    hooks: JobHooks,
    signal: AbortSignal,
  ): Promise<JobResult> {
    const sizeGiB = Math.max(0.004, job.sizeBytes / GiB);
    const duration = 500 + Math.min(430, Math.sqrt(sizeGiB) * 38);
    const phase = (progress: number): string => {
      if (progress < 14) return 'Preparing volume…';
      if (progress < 52) return `Copying ${formatBytes(job.sizeBytes)} to ${job.targetStorage}…`;
      if (progress < 90) return 'Syncing disk blocks…';
      return 'Updating VM configuration…';
    };

    hooks.onProgress(0, phase(0));

    return new Promise<JobResult>((resolve, reject) => {
      let timer: NodeJS.Timeout | null = null;
      let settled = false;

      const cleanup = (): void => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        signal.removeEventListener('abort', onAbort);
      };
      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(cancelledError());
      };

      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      const startedAt = Date.now();

      const tick = (): void => {
        if (settled) return;
        if (signal.aborted) {
          onAbort();
          return;
        }
        const elapsed = Date.now() - startedAt;
        const progress = Math.min(97, Math.round((elapsed / duration) * 97));
        hooks.onProgress(progress, phase(progress));
        if (elapsed >= duration) {
          settled = true;
          cleanup();
          this.applyMove(job, request);
          hooks.onProgress(100, 'Complete');
          resolve({
            message: request.deleteSource
              ? 'Disk moved. Source volume removed.'
              : 'Disk copied. Source kept as an unused disk.',
          });
          return;
        }
        timer = setTimeout(tick, 130);
      };

      timer = setTimeout(tick, 130);
    });
  }

  async executeHostMigration(
    job: HostMigrationJob,
    _request: HostMigrationRequest,
    hooks: JobHooks,
    signal: AbortSignal,
  ): Promise<JobResult> {
    const live = job.vmStatus === 'running' || job.vmStatus === 'paused';
    const sizeGiB = Math.max(0.004, job.totalBytes / GiB);
    const duration = (live ? 650 : 480) + Math.min(520, Math.sqrt(sizeGiB) * 28);
    const phase = (progress: number): string => {
      if (progress < 14) return 'Preparing migration…';
      if (progress < 52) {
        return live ? `Copying memory to ${job.targetNode}…` : `Moving VM configuration to ${job.targetNode}…`;
      }
      if (progress < 90) return live ? 'Syncing VM state…' : 'Updating node records…';
      return 'Finishing migration…';
    };

    hooks.onProgress(0, phase(0));

    return new Promise<JobResult>((resolve, reject) => {
      let timer: NodeJS.Timeout | null = null;
      let settled = false;

      const cleanup = (): void => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        signal.removeEventListener('abort', onAbort);
      };
      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(cancelledError());
      };

      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      const startedAt = Date.now();

      const tick = (): void => {
        if (settled) return;
        if (signal.aborted) {
          onAbort();
          return;
        }
        const elapsed = Date.now() - startedAt;
        const progress = Math.min(97, Math.round((elapsed / duration) * 97));
        hooks.onProgress(progress, phase(progress));
        if (elapsed >= duration) {
          settled = true;
          cleanup();
          this.applyHostMove(job);
          hooks.onProgress(100, 'Complete');
          resolve({
            message: `${live ? 'Live migration' : 'VM migration'} finished. VM ${job.vmid} (${job.vmName}) is now on ${job.targetNode}.`,
          });
          return;
        }
        timer = setTimeout(tick, 130);
      };

      timer = setTimeout(tick, 130);
    });
  }

  private applyMove(job: MigrationJob, request: PlanRequest): void {
    const vm = this.vms.find((candidate) => candidate.fact.vmid === job.vmid);
    if (!vm) return;
    const disk = vm.fact.disks.find((candidate) => candidate.key === job.diskKey);
    if (!disk) return;

    this.adjustStorage(job.targetStorage, job.node, job.sizeBytes);
    if (request.deleteSource) {
      this.adjustStorage(job.sourceStorage, job.node, -job.sizeBytes);
    }

    const colon = disk.volid.indexOf(':');
    const suffix = colon >= 0 ? disk.volid.slice(colon + 1) : `vm-${job.vmid}-disk-0`;

    if (!request.deleteSource) {
      // Proxmox keeps the old volume as an unused disk on the source storage.
      const oldSource = disk.sourceStorage;
      const oldVolid = disk.volid;
      let nextUnused = 0;
      for (const entry of vm.fact.disks) {
        const match = /^unused(\d+)$/.exec(entry.key);
        if (match) nextUnused = Math.max(nextUnused, Number(match[1]) + 1);
      }
      vm.fact.disks.push({
        key: `unused${nextUnused}`,
        sourceStorage: oldSource,
        volid: oldVolid,
        sizeBytes: disk.sizeBytes,
        unused: true,
      });
    }

    disk.sourceStorage = job.targetStorage;
    disk.volid = `${job.targetStorage}:${suffix}`;
  }

  private applyHostMove(job: HostMigrationJob): void {
    const vm = this.vms.find((candidate) => candidate.fact.vmid === job.vmid);
    if (!vm) return;
    const fromNode = vm.fact.node;
    vm.fact.node = job.targetNode;
    if (vm.fact.status === 'running') {
      const source = this.nodes.find((node) => node.node === fromNode);
      const target = this.nodes.find((node) => node.node === job.targetNode);
      if (source) source.mem = clamp(source.mem - vm.mem, 0, source.maxmem);
      if (target) target.mem = clamp(target.mem + vm.mem, 0, target.maxmem);
    }
  }

  private adjustStorage(storageName: string, node: string, delta: number): void {
    for (const [entryNode, entries] of Object.entries(this.storagesByNode)) {
      for (const entry of entries) {
        if (entry.storage !== storageName) continue;
        if (!entry.shared && entryNode !== node) continue;
        entry.used = clamp(entry.used + delta, 0, entry.total);
        entry.avail = entry.total - entry.used;
        entry.usedFraction = entry.total > 0 ? entry.used / entry.total : 0;
      }
    }
  }
}
