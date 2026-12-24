export type Mode = 'demo' | 'live';

export type VmType = 'qemu' | 'lxc';
export type VmStatus = 'running' | 'stopped' | 'paused' | 'unknown';
export type NodeStatus = 'online' | 'offline' | 'unknown';

export interface NodeInfo {
  node: string;
  status: NodeStatus;
  /** CPU load as a fraction of all cores (0..1). */
  cpu: number | null;
  maxcpu: number;
  mem: number;
  maxmem: number;
  disk: number;
  maxdisk: number;
  uptimeSec: number | null;
  /** Guest count on this node, excluding templates and including containers. */
  guests: number;
  runningGuests: number;
  level: string | null;
}

export interface VmInfo {
  vmid: number;
  name: string;
  node: string;
  type: VmType;
  status: VmStatus;
  /** CPU load as a fraction of all vCPUs (0..1). */
  cpu: number | null;
  maxcpu: number;
  mem: number;
  maxmem: number;
  disk: number;
  maxdisk: number;
  uptimeSec: number | null;
  tags: string[];
  pool: string | null;
  template: boolean;
}

export interface StorageNodeStatus {
  storage: string;
  node: string;
  active: boolean;
  enabled: boolean;
  shared: boolean;
  total: number;
  used: number;
  avail: number;
  usedFraction: number;
  content: string[];
  supportedFormats: string[];
}

export interface StorageInfo {
  storage: string;
  type: string;
  shared: boolean;
  content: string[];
  nodes: StorageNodeStatus[];
  total: number;
  used: number;
  avail: number;
  usedFraction: number;
  supportedFormats: string[];
}

export interface Overview {
  mode: Mode;
  clusterName: string;
  version: string | null;
  /** null when Proxmox did not report quorum state. */
  quorum: boolean | null;
  nodeCount: number;
  onlineNodes: number;
  nodes: NodeInfo[];
  vms: VmInfo[];
  storages: StorageInfo[];
  generatedAt: string;
}

export type DiskFormat = 'auto' | 'raw' | 'qcow2' | 'vmdk';

export interface PlanRequest {
  vmIds: number[];
  targetStorage: string;
  format: DiskFormat;
  deleteSource: boolean;
  /** Bandwidth cap in MiB/s. null means no explicit limit. */
  bwlimitMiB: number | null;
}

export interface VmDiskFact {
  key: string;
  sourceStorage: string;
  volid: string;
  sizeBytes: number;
  unused: boolean;
}

export interface VmPlanFact {
  vmid: number;
  name: string;
  node: string;
  status: VmStatus;
  type: VmType;
  template: boolean;
  missing?: boolean;
  /** Set when the VM configuration could not be read. The planner turns this into a blocker. */
  readError?: string;
  /** Set when the snapshot list could not be read. The planner turns this into a warning. */
  snapshotError?: string;
  disks: VmDiskFact[];
  snapshots: number;
}

export interface PlanFacts {
  vms: VmPlanFact[];
  storagesByNode: Record<string, StorageNodeStatus[]>;
  /** Per-node storage read failures, keyed by node name. */
  storageErrors?: Record<string, string>;
}

export interface PlanDisk {
  key: string;
  sourceStorage: string;
  targetStorage: string;
  sizeBytes: number;
  unused: boolean;
  action: 'move' | 'skip';
  reason: string | null;
  warning: string | null;
}

export interface PlanVm {
  vmid: number;
  name: string;
  node: string;
  type: VmType;
  status: VmStatus;
  template: boolean;
  disks: PlanDisk[];
  blockers: string[];
  warnings: string[];
}

export interface MigrationPlan {
  request: PlanRequest;
  targetStorage: string;
  targetShared: boolean;
  totalDisks: number;
  movableDisks: number;
  skippedDisks: number;
  totalBytes: number;
  vms: PlanVm[];
  blockers: string[];
  warnings: string[];
  canStart: boolean;
}

export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'cancelled';

export interface MigrationJob {
  id: string;
  vmid: number;
  vmName: string;
  node: string;
  vmStatus: VmStatus;
  diskKey: string;
  sourceStorage: string;
  targetStorage: string;
  sizeBytes: number;
  unused: boolean;
  status: JobStatus;
  /** 0..100 when the engine reports progress, null when progress is not known. */
  progress: number | null;
  message: string | null;
  warning: string | null;
  upid: string | null;
  error: string | null;
  log: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface MigrationRun {
  id: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  request: PlanRequest;
  targetStorage: string;
  targetShared: boolean;
  status: RunStatus;
  cancelRequested: boolean;
  totalDisks: number;
  skippedDisks: number;
  totalBytes: number;
  vmCount: number;
  jobs: MigrationJob[];
  warnings: string[];
  error: string | null;
}

export interface ApiErrorBody {
  error: string;
  plan?: MigrationPlan;
}
