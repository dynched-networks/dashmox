import type {
  GuestDeleteFact,
  GuestDeleteOutcome,
  HostMigrationJob,
  HostMigrationRequest,
  HostPlanFacts,
  MigrationJob,
  Mode,
  Overview,
  PlanFacts,
  PlanRequest,
  SnapshotDeleteFact,
  SnapshotDeleteOutcome,
  SnapshotDeleteTarget,
  SnapshotListResult,
} from '../shared/types.js';

export interface JobHooks {
  onProgress(progress: number | null, message?: string): void;
  onUpid(upid: string): void;
}

export interface JobResult {
  message: string;
  warning?: string;
  log?: string;
}

/**
 * A storage backend. The demo engine simulates a cluster; the Proxmox engine
 * talks to a real one. The planner, store, and runner are shared by both.
 */
export interface StorageEngine {
  readonly mode: Mode;
  getOverview(): Promise<Overview>;
  collectPlanFacts(vmIds: number[]): Promise<PlanFacts>;
  executeDisk(
    job: MigrationJob,
    request: PlanRequest,
    hooks: JobHooks,
    signal: AbortSignal,
  ): Promise<JobResult>;
  collectHostPlanFacts(vmIds: number[], targetNode: string): Promise<HostPlanFacts>;
  executeHostMigration(
    job: HostMigrationJob,
    request: HostMigrationRequest,
    hooks: JobHooks,
    signal: AbortSignal,
  ): Promise<JobResult>;
  /** Read fresh facts for a bulk delete request. */
  collectDeleteFacts(vmIds: number[]): Promise<GuestDeleteFact[]>;
  /** Delete one guest and its attached disks. Failures are returned, not thrown. */
  deleteGuest(fact: GuestDeleteFact): Promise<GuestDeleteOutcome>;
  /** List every guest snapshot in the cluster. */
  collectSnapshots(): Promise<SnapshotListResult>;
  /** Check snapshot delete targets against fresh cluster facts. */
  collectSnapshotDeleteFacts(targets: SnapshotDeleteTarget[]): Promise<SnapshotDeleteFact[]>;
  /** Delete one snapshot. Failures are returned, not thrown. */
  deleteSnapshot(fact: SnapshotDeleteFact): Promise<SnapshotDeleteOutcome>;
}
