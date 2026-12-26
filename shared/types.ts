export type Mode = 'demo' | 'live';

export type VmType = 'qemu' | 'lxc';
export type VmStatus = 'running' | 'stopped' | 'paused' | 'unknown';
export type NodeStatus = 'online' | 'offline' | 'unknown';

export interface NodeInfo {
  node: string;
  /** Proxmox VE version reported by this node, or null when it is not known. */
  version: string | null;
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

export interface VmStorageAttachment {
  /** Storage ID that holds this disk or media. */
  storage: string;
  /** Config key, for example scsi0, efidisk0, ide2, or unused0. */
  key: string;
  volid: string;
  /** Provisioned disk size in bytes. Zero for media and when the config has no size. */
  sizeBytes: number;
  unused: boolean;
  /** 'disk' for a disk, or the media kind for an ISO, cloud-init, or volume entry. */
  kind: 'disk' | Exclude<VmMediaKind, 'host'>;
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
  /** Storage IDs holding the VM's disks (including unused disks) and attached ISO, cloud-init, or volume media. */
  storages: string[];
  /** True when Dashmox read the guest configuration and storages is complete. */
  storagesKnown: boolean;
  /**
   * Disks and attached media with their storage device.
   * null when Dashmox did not read the guest configuration.
   */
  storageAttachments: VmStorageAttachment[] | null;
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
  /** Number of VMs that move at the same time (1 to 8). Disks on one VM still move one by one. */
  concurrency: number;
}

export interface HostMigrationRequest {
  vmIds: number[];
  targetNode: string;
  /** Bandwidth cap in MiB/s. null means no explicit limit. */
  bwlimitMiB: number | null;
  /** Number of VMs that migrate at the same time (1 to 8). */
  concurrency: number;
}

export interface VmDiskFact {
  key: string;
  sourceStorage: string;
  volid: string;
  sizeBytes: number;
  unused: boolean;
}

export type VmMediaKind = 'iso' | 'cloudinit' | 'volume' | 'host';

export interface VmMediaFact {
  key: string;
  /** Storage ID, or null for a physical drive or host device. */
  storage: string | null;
  volid: string;
  kind: VmMediaKind;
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
  /** Configured memory in bytes. Used for target node capacity checks. */
  maxmem: number;
  disks: VmDiskFact[];
  /** Proxmox lock name (for example "backup") when the guest is locked. */
  lock?: string | null;
  /** Attached cdrom, ISO, cloud-init, and host-device volumes. */
  media?: VmMediaFact[];
  snapshots: number;
}

export interface PlanFacts {
  vms: VmPlanFact[];
  storagesByNode: Record<string, StorageNodeStatus[]>;
  /** Per-node storage read failures, keyed by node name. */
  storageErrors?: Record<string, string>;
}

export interface NodePlanFact {
  node: string;
  status: NodeStatus;
  missing?: boolean;
  cpu: number | null;
  maxcpu: number;
  mem: number;
  maxmem: number;
}

export interface HostPlanFacts {
  vms: VmPlanFact[];
  /** The source nodes of the selected VMs plus the target node. */
  nodes: NodePlanFact[];
  storagesByNode: Record<string, StorageNodeStatus[]>;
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
  kind: 'storage';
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

export interface HostPlanDisk {
  key: string;
  sourceStorage: string;
  sizeBytes: number;
  unused: boolean;
  /** True when the storage is shared on the VM's node. null means Dashmox could not verify it. */
  shared: boolean | null;
}

export interface HostPlanVm {
  vmid: number;
  name: string;
  node: string;
  status: VmStatus;
  type: VmType;
  template: boolean;
  action: 'migrate' | 'skip' | 'blocked';
  reason: string | null;
  disks: HostPlanDisk[];
  totalBytes: number;
  blockers: string[];
}

export interface HostMigrationPlan {
  kind: 'host';
  request: HostMigrationRequest;
  targetNode: string;
  /** Selected VMs that can migrate to the target node. */
  movableVms: number;
  skippedVms: number;
  blockedVms: number;
  /** Running or paused VMs that migrate online. */
  liveVms: number;
  totalDisks: number;
  totalBytes: number;
  vms: HostPlanVm[];
  blockers: string[];
  warnings: string[];
  canStart: boolean;
}

export type MigrationKind = 'storage' | 'host';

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

export interface HostMigrationJob {
  id: string;
  vmid: number;
  vmName: string;
  sourceNode: string;
  targetNode: string;
  vmStatus: VmStatus;
  diskCount: number;
  totalBytes: number;
  sharedStorages: string[];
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

export interface MigrationRunBase {
  id: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  status: RunStatus;
  cancelRequested: boolean;
  /** Number of VMs that this run moves. */
  vmCount: number;
  totalDisks: number;
  totalBytes: number;
  warnings: string[];
  error: string | null;
}

export interface StorageMigrationRun extends MigrationRunBase {
  kind: 'storage';
  request: PlanRequest;
  targetStorage: string;
  targetShared: boolean;
  skippedDisks: number;
  jobs: MigrationJob[];
}

export interface HostMigrationRun extends MigrationRunBase {
  kind: 'host';
  request: HostMigrationRequest;
  targetNode: string;
  skippedVms: number;
  jobs: HostMigrationJob[];
}

export type MigrationRun = StorageMigrationRun | HostMigrationRun;

export interface GuestDeleteFact {
  vmid: number;
  name: string;
  node: string;
  type: VmType;
  status: VmStatus;
  /** Proxmox lock name (for example "backup") when the guest is locked. */
  lock: string | null;
  nodeStatus: NodeStatus;
  /** True when the guest ID is not in the cluster. */
  missing?: boolean;
}

export interface GuestDeleteOutcome {
  vmid: number;
  name: string;
  node: string;
  type: VmType;
  /** True when Proxmox finished the delete task, with or without warnings. */
  ok: boolean;
  warning: string | null;
  error: string | null;
}

export interface DeleteGuestsResponse {
  results: GuestDeleteOutcome[];
}

export interface SnapshotInfo {
  vmid: number;
  vmName: string;
  vmType: VmType;
  node: string;
  name: string;
  description: string | null;
  /** Snapshot creation time in Unix seconds. null when Proxmox did not report it. */
  snaptime: number | null;
  /** True when the snapshot includes RAM state. */
  vmstate: boolean;
  /** True when the snapshot is incomplete, for example after a failed create. */
  incomplete?: boolean;
}

export interface SnapshotSkipInfo {
  vmid: number;
  vmName: string;
  vmType: VmType;
  node: string;
  reason: string;
  /** True when the guest node was not online, so Dashmox did not ask for its snapshots. */
  nodeOffline?: boolean;
}

export interface SnapshotListResult {
  snapshots: SnapshotInfo[];
  /** Guests whose snapshot list could not be read, for example on an offline node. */
  skipped: SnapshotSkipInfo[];
  generatedAt: string;
}

export interface SnapshotDeleteTarget {
  vmid: number;
  name: string;
}

export interface SnapshotDeleteFact {
  vmid: number;
  vmName: string;
  vmType: VmType;
  node: string;
  snapshotName: string;
  /** Proxmox lock name (for example "backup") when the guest is locked. */
  lock: string | null;
  nodeStatus: NodeStatus;
  missingGuest?: boolean;
  missingSnapshot?: boolean;
  readError?: string;
}

export interface SnapshotDeleteOutcome {
  vmid: number;
  vmName: string;
  vmType: VmType;
  node: string;
  snapshotName: string;
  /** True when Proxmox finished the delete task, with or without warnings. */
  ok: boolean;
  warning: string | null;
  error: string | null;
}

export interface DeleteSnapshotsResponse {
  results: SnapshotDeleteOutcome[];
}

export interface ApiErrorBody {
  error: string;
  plan?: MigrationPlan;
  hostPlan?: HostMigrationPlan;
  blockers?: string[];
}
