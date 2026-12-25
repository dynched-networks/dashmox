import fs from 'node:fs';
import path from 'node:path';
import { storedMigrationConcurrency } from '../shared/migrations.js';
import type { MigrationRun } from '../shared/types.js';

const MAX_RUNS = 50;

/**
 * Run history. Live mode persists runs to a JSON file in DATA_DIR; demo mode
 * keeps them in memory so the demo always starts from the same cluster state.
 */
export class RunStore {
  private readonly runs: MigrationRun[] = [];
  private readonly filePath: string | null;

  constructor(filePath: string | null) {
    this.filePath = filePath;
    if (filePath) this.load();
  }

  private load(): void {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as { runs?: unknown };
      if (Array.isArray(raw.runs)) {
        for (const item of raw.runs) {
          if (item && typeof item === 'object' && typeof (item as MigrationRun).id === 'string') {
            const run = item as MigrationRun & { kind?: string };
            // Runs saved before host migrations existed are storage moves.
            if (run.kind !== 'host') run.kind = 'storage';
            // Runs saved before concurrent moves existed move VMs one at a time.
            if (run.request && typeof run.request === 'object') {
              const request = run.request as unknown as { concurrency?: unknown };
              request.concurrency = storedMigrationConcurrency(request.concurrency);
            }
            this.runs.push(run);
          }
        }
      }
    } catch (error) {
      console.error(`Dashmox could not read ${this.filePath}: ${error instanceof Error ? error.message : String(error)}`);
      this.runs.length = 0;
    }
    if (this.markInterrupted()) this.persist();
  }

  /** A server restart loses in-memory task tracking. Never pretend a run is still active. */
  private markInterrupted(): boolean {
    let changed = false;
    const now = new Date().toISOString();
    for (const run of this.runs) {
      if (run.status !== 'queued' && run.status !== 'running') continue;
      changed = true;
      run.status = 'failed';
      run.cancelRequested = false;
      run.finishedAt = now;
      run.error = 'Dashmox restarted while this run was active. Check Proxmox tasks before you try again.';
      for (const job of run.jobs) {
        if (job.status === 'running') {
          job.status = 'failed';
          job.error = 'Interrupted by a Dashmox server restart. Check this task in Proxmox.';
          job.message = 'Run interrupted.';
          job.finishedAt = now;
        } else if (job.status === 'queued') {
          job.status = 'skipped';
          job.message = 'Skipped after the Dashmox server restarted.';
          job.finishedAt = now;
        }
      }
    }
    return changed;
  }

  all(): MigrationRun[] {
    return this.runs;
  }

  get(id: string): MigrationRun | undefined {
    return this.runs.find((run) => run.id === id);
  }

  add(run: MigrationRun): void {
    this.runs.unshift(run);
    if (this.runs.length > MAX_RUNS) this.runs.length = MAX_RUNS;
    this.persist();
  }

  persist(): void {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const temp = `${this.filePath}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({ version: 1, runs: this.runs }, null, 2), 'utf8');
      fs.renameSync(temp, this.filePath);
    } catch (error) {
      console.error(`Dashmox could not save run history: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
