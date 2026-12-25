import { storedMigrationConcurrency } from '../shared/migrations.js';
import type {
  HostMigrationJob,
  HostMigrationRequest,
  MigrationJob,
  MigrationRun,
  PlanRequest,
} from '../shared/types.js';
import type { JobHooks, StorageEngine } from './engine.js';
import { errorMessage, isCancelledError } from './errors.js';
import type { RunStore } from './store.js';

/**
 * Runs up to the requested number of VMs at the same time. A storage move
 * still moves only one disk per VM at a time, because Proxmox locks a VM while
 * its disk moves. After the first failure, no new jobs start: jobs that are
 * already running finish, and waiting jobs are marked skipped.
 */
export class MigrationRunner {
  private readonly active = new Map<string, AbortController>();

  constructor(
    private readonly engine: StorageEngine,
    private readonly store: RunStore,
  ) {}

  start(run: MigrationRun): void {
    const controller = new AbortController();
    this.active.set(run.id, controller);
    void this.execute(run, controller.signal).finally(() => {
      this.active.delete(run.id);
    });
  }

  /** Request cancellation. Returns false when the run is not active. */
  cancel(run: MigrationRun): boolean {
    const controller = this.active.get(run.id);
    if (!controller) return false;
    run.cancelRequested = true;
    this.store.persist();
    controller.abort();
    return true;
  }

  private async execute(run: MigrationRun, signal: AbortSignal): Promise<void> {
    const now = (): string => new Date().toISOString();
    const isHost = run.kind === 'host';
    try {
      run.status = 'running';
      run.startedAt = run.startedAt ?? now();
      run.error = null;
      run.cancelRequested = false;
      this.store.persist();

      const limit = Math.max(1, storedMigrationConcurrency(run.request?.concurrency));
      const queue = [...run.jobs];
      const activeVmids = new Set<number>();
      const activeJobs = new Map<string, Promise<void>>();
      let stopScheduling = false;

      // Never start a second job for a VM that already has an active job.
      const nextJob = (): MigrationJob | HostMigrationJob | null => {
        const index = queue.findIndex((job) => !activeVmids.has(job.vmid));
        if (index === -1) return null;
        return queue.splice(index, 1)[0] ?? null;
      };

      const executeJob = async (job: MigrationJob | HostMigrationJob): Promise<void> => {
        job.status = 'running';
        job.startedAt = now();
        job.finishedAt = null;
        job.error = null;
        job.warning = null;
        job.log = null;
        job.message = 'Starting…';
        job.progress = this.engine.mode === 'demo' ? 0 : null;
        this.store.persist();

        const hooks: JobHooks = {
          onProgress: (progress, message) => {
            if (job.status !== 'running') return;
            job.progress = progress;
            if (message !== undefined) job.message = message;
            this.store.persist();
          },
          onUpid: (upid) => {
            job.upid = upid;
            this.store.persist();
          },
        };

        try {
          const result = isHost
            ? await this.engine.executeHostMigration(
                job as HostMigrationJob,
                run.request as HostMigrationRequest,
                hooks,
                signal,
              )
            : await this.engine.executeDisk(job as MigrationJob, run.request as PlanRequest, hooks, signal);
          job.status = 'succeeded';
          job.progress = 100;
          job.finishedAt = now();
          job.message = result.message;
          job.warning = result.warning ?? null;
          job.log = result.log ?? null;
        } catch (error) {
          if (isCancelledError(error)) {
            job.status = 'cancelled';
            job.finishedAt = now();
            job.error = null;
            job.message = isHost ? 'Stopped before this VM finished.' : 'Stopped before this disk finished.';
          } else {
            job.status = 'failed';
            job.finishedAt = now();
            job.error = errorMessage(error);
            job.message = isHost ? 'Migration failed.' : 'Move failed.';
            job.log = (error as { log?: string | null }).log ?? null;
            run.error ??= isHost
              ? `VM ${job.vmid} (${job.vmName}) failed: ${job.error}`
              : `Disk ${(job as MigrationJob).diskKey} on VM ${job.vmid} failed: ${job.error}`;
            stopScheduling = true;
          }
        } finally {
          this.store.persist();
        }
      };

      for (;;) {
        while (!stopScheduling && !signal.aborted && activeJobs.size < limit) {
          const job = nextJob();
          if (!job) break;
          activeVmids.add(job.vmid);
          const promise = executeJob(job).finally(() => {
            activeVmids.delete(job.vmid);
            activeJobs.delete(job.id);
          });
          activeJobs.set(job.id, promise);
        }
        if (activeJobs.size === 0) break;
        await Promise.race(activeJobs.values());
      }

      const cancelled = signal.aborted || run.cancelRequested;
      const finishedAt = now();
      for (const job of run.jobs) {
        if (job.status !== 'queued') continue;
        job.status = cancelled ? 'cancelled' : 'skipped';
        job.message = cancelled
          ? isHost
            ? 'Stopped before this VM started.'
            : 'Stopped before this disk started.'
          : 'Skipped after an earlier failure.';
        job.finishedAt = finishedAt;
      }

      const failed = run.jobs.some((job) => job.status === 'failed');
      const allSucceeded = run.jobs.length > 0 && run.jobs.every((job) => job.status === 'succeeded');
      if (failed) {
        run.status = 'failed';
        run.error = run.error ?? (isHost ? 'One or more VMs failed to migrate.' : 'One or more disks failed to move.');
      } else if (allSucceeded) {
        run.status = 'succeeded';
        run.error = null;
      } else {
        run.status = 'cancelled';
        run.error = null;
      }
      run.cancelRequested = false;
      run.finishedAt = finishedAt;
      this.store.persist();
    } catch (error) {
      // Defensive: an unexpected error outside a single job must not leave a run "running".
      const finishedAt = now();
      run.status = 'failed';
      run.cancelRequested = false;
      run.finishedAt = finishedAt;
      run.error = run.error ?? `Unexpected runner error: ${errorMessage(error)}`;
      for (const job of run.jobs) {
        if (job.status === 'running') {
          job.status = 'failed';
          job.error = run.error;
          job.message = isHost ? 'Migration failed.' : 'Move failed.';
          job.finishedAt = finishedAt;
        } else if (job.status === 'queued') {
          job.status = 'skipped';
          job.message = 'Skipped after an earlier failure.';
          job.finishedAt = finishedAt;
        }
      }
      this.store.persist();
    }
  }
}
