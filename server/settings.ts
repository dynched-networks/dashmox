import fs from 'node:fs';
import path from 'node:path';
import {
  EMPTY_APP_SETTINGS,
  normalizeAppSettings,
  type AppSettings,
  type AppSettingsRecord,
} from '../shared/settings.js';

export class SettingsConflictError extends Error {
  constructor(public readonly currentRevision: number) {
    super('Settings were changed by another request.');
    this.name = 'SettingsConflictError';
  }
}

/**
 * Node acknowledgement settings. Live mode writes DATA_DIR/settings.json
 * (separate from the run history file); demo mode keeps them in memory so a
 * server restart resets the demo.
 */
export class SettingsStore {
  private settings: AppSettings = normalizeAppSettings(EMPTY_APP_SETTINGS);
  private revision = 0;
  private readonly filePath: string | null;

  constructor(filePath: string | null) {
    this.filePath = filePath;
    if (filePath) this.load();
  }

  private load(): void {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as unknown;
      this.settings = normalizeAppSettings(raw);
      const revision = raw && typeof raw === 'object' ? (raw as { revision?: unknown }).revision : undefined;
      this.revision = typeof revision === 'number' && Number.isInteger(revision) && revision >= 0 ? revision : 0;
    } catch (error) {
      console.error(
        `Dashmox could not read ${this.filePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
      this.settings = normalizeAppSettings(EMPTY_APP_SETTINGS);
      this.revision = 0;
    }
  }

  get(): AppSettingsRecord {
    return { ...normalizeAppSettings(this.settings), revision: this.revision };
  }

  /**
   * Save a new list. When expectedRevision is given and does not match, throw
   * SettingsConflictError so another browser's newer change is not overwritten.
   * In live mode the file is written first; if that fails, memory is unchanged.
   */
  replace(next: AppSettings, expectedRevision: number | null = null): AppSettingsRecord {
    if (expectedRevision !== null && expectedRevision !== this.revision) {
      throw new SettingsConflictError(this.revision);
    }
    const normalized = normalizeAppSettings(next);
    const nextRevision = this.revision + 1;
    if (this.filePath) this.writeFile(normalized, nextRevision);
    this.settings = normalized;
    this.revision = nextRevision;
    return this.get();
  }

  private writeFile(settings: AppSettings, revision: number): void {
    const filePath = this.filePath;
    if (!filePath) return;
    const temp = `${filePath}.tmp`;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify({ version: 1, revision, ...settings }, null, 2), 'utf8');
      fs.renameSync(temp, filePath);
    } catch (error) {
      try {
        fs.rmSync(temp, { force: true });
      } catch {
        // The temp file may not exist or the folder may be unreadable.
      }
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Dashmox could not save node settings: ${message}`);
      throw new Error(`Dashmox could not save node settings: ${message}`);
    }
  }
}
