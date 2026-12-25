import fs from 'node:fs';
import path from 'node:path';
import {
  EMPTY_APP_SETTINGS,
  acknowledgedNodesForCluster,
  normalizeAppSettings,
  normalizeClusterName,
  readLegacyAcknowledgedNodes,
  type AppSettings,
  type ClusterNodeSettingsRecord,
} from '../shared/settings.js';

export class SettingsConflictError extends Error {
  constructor(public readonly currentRevision: number) {
    super('Settings were changed by another request.');
    this.name = 'SettingsConflictError';
  }
}

/**
 * Node acknowledgement settings, scoped by cluster name. Live mode writes
 * DATA_DIR/settings.json (separate from the run history file); demo mode keeps
 * them in memory so a server restart resets the demo.
 */
export class SettingsStore {
  private settings: AppSettings = normalizeAppSettings(EMPTY_APP_SETTINGS);
  private revision = 0;
  private readonly filePath: string | null;
  /**
   * Version 1 files saved one unscoped node list. Keep it until a cluster asks
   * for its settings, then attach it to that cluster only.
   */
  private legacyNodes: string[] | null = null;

  constructor(filePath: string | null) {
    this.filePath = filePath;
    if (filePath) this.load();
  }

  private load(): void {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as unknown;
      this.settings = normalizeAppSettings(raw);
      this.legacyNodes = readLegacyAcknowledgedNodes(raw);
      const revision = raw && typeof raw === 'object' ? (raw as { revision?: unknown }).revision : undefined;
      this.revision = typeof revision === 'number' && Number.isInteger(revision) && revision >= 0 ? revision : 0;
    } catch (error) {
      console.error(
        `Dashmox could not read ${this.filePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
      this.settings = normalizeAppSettings(EMPTY_APP_SETTINGS);
      this.legacyNodes = null;
      this.revision = 0;
    }
  }

  private adoptLegacy(cluster: string): void {
    if (this.legacyNodes === null) return;
    const legacy = this.legacyNodes;
    this.legacyNodes = null;
    if (legacy.length === 0) return;
    const existing = acknowledgedNodesForCluster(this.settings, cluster);
    this.settings = normalizeAppSettings({
      acknowledgedOfflineNodesByCluster: {
        ...this.settings.acknowledgedOfflineNodesByCluster,
        [cluster]: [...existing, ...legacy],
      },
    });
  }

  get(cluster: string): ClusterNodeSettingsRecord {
    const name = normalizeClusterName(cluster);
    if (!name) throw new Error('A cluster name is required.');
    this.adoptLegacy(name);
    return { cluster: name, acknowledgedOfflineNodes: acknowledgedNodesForCluster(this.settings, name), revision: this.revision };
  }

  /**
   * Save a new list for one cluster. When expectedRevision is given and does
   * not match, throw SettingsConflictError so another browser's newer change is
   * not overwritten. Other clusters' lists stay as they are. In live mode the
   * file is written first; if that fails, memory is unchanged.
   */
  replace(cluster: string, nodes: string[], expectedRevision: number | null = null): ClusterNodeSettingsRecord {
    const name = normalizeClusterName(cluster);
    if (!name) throw new Error('A cluster name is required.');
    if (expectedRevision !== null && expectedRevision !== this.revision) {
      throw new SettingsConflictError(this.revision);
    }
    this.adoptLegacy(name);
    const byCluster = {
      ...this.settings.acknowledgedOfflineNodesByCluster,
      [name]: nodes,
    };
    const normalized = normalizeAppSettings({ acknowledgedOfflineNodesByCluster: byCluster });
    const nextRevision = this.revision + 1;
    if (this.filePath) this.writeFile(normalized, nextRevision);
    this.settings = normalized;
    this.revision = nextRevision;
    return this.get(name);
  }

  private writeFile(settings: AppSettings, revision: number): void {
    const filePath = this.filePath;
    if (!filePath) return;
    const temp = `${filePath}.tmp`;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify({ version: 2, revision, ...settings }, null, 2), 'utf8');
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
