import fs from 'node:fs';
import path from 'node:path';
import {
  EMPTY_APP_SETTINGS,
  acknowledgedNodesForCluster,
  normalizeAppSettings,
  normalizeAppliedAcknowledgements,
  normalizeClusterName,
  readLegacyAcknowledgedNodes,
  type AppSettings,
  type AppliedAcknowledgements,
  type ClusterNodeSettingsRecord,
} from '../shared/settings.js';
import type { NodeStatus } from '../shared/types.js';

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
 *
 * Each acknowledgement is either armed (set while the node was not offline) or
 * applied (set while offline, or Dashmox saw the node offline). Dashmox clears
 * an applied acknowledgement when the node later reports online. Armed
 * acknowledgements stay until the node has been offline and online again.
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
  /** Last node statuses seen in an overview read, per cluster. */
  private readonly lastNodeStatuses = new Map<string, Map<string, NodeStatus>>();
  /** Acknowledgements that the node has already used by being offline, per cluster. */
  private appliedByCluster: AppliedAcknowledgements = {};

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
      this.appliedByCluster = this.pruneApplied(this.settings, normalizeAppliedAcknowledgements(raw));
      const revision = raw && typeof raw === 'object' ? (raw as { revision?: unknown }).revision : undefined;
      this.revision = typeof revision === 'number' && Number.isInteger(revision) && revision >= 0 ? revision : 0;
    } catch (error) {
      console.error(
        `Dashmox could not read ${this.filePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
      this.settings = normalizeAppSettings(EMPTY_APP_SETTINGS);
      this.legacyNodes = null;
      this.appliedByCluster = {};
      this.revision = 0;
    }
  }

  /** Drop applied entries for clusters or nodes that have no acknowledgement. */
  private pruneApplied(settings: AppSettings, applied: AppliedAcknowledgements): AppliedAcknowledgements {
    const result: AppliedAcknowledgements = {};
    for (const [cluster, nodes] of Object.entries(applied)) {
      const acked = acknowledgedNodesForCluster(settings, cluster);
      const kept = nodes.filter((node) => acked.includes(node));
      if (kept.length > 0) result[cluster] = kept;
    }
    return result;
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
    // Older Dashmox versions did not record when an acknowledgement was set.
    // Treat an old acknowledgement as used, so a node that is online now clears it.
    const previousApplied = this.appliedByCluster[cluster] ?? [];
    this.appliedByCluster = {
      ...this.appliedByCluster,
      [cluster]: [...new Set([...previousApplied, ...legacy])],
    };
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
    const previousApplied = this.appliedByCluster[name] ?? [];
    const byCluster = { ...this.settings.acknowledgedOfflineNodesByCluster, [name]: nodes };
    const nextAcked = acknowledgedNodesForCluster(
      normalizeAppSettings({ acknowledgedOfflineNodesByCluster: byCluster }),
      name,
    );
    // New acknowledgements for nodes that are offline right now are applied at
    // once. Kept acknowledgements keep their state; all others are armed.
    const statuses = this.lastNodeStatuses.get(name);
    const nextApplied = nextAcked.filter(
      (node) => previousApplied.includes(node) || statuses?.get(node) === 'offline',
    );
    this.applyState(name, byCluster, nextApplied);
    return this.get(name);
  }

  /**
   * Record the node statuses from an overview read for one cluster. An applied
   * acknowledgement is cleared when its node reports online. An acknowledgement
   * for a node that is offline now becomes applied. Returns the cleared names.
   * Throws when the settings file cannot be written; memory stays unchanged then.
   */
  noteNodeStatuses(cluster: string, nodes: ReadonlyArray<{ node: string; status: NodeStatus }>): string[] {
    const name = normalizeClusterName(cluster);
    if (!name) return [];
    this.adoptLegacy(name);
    const statuses = new Map<string, NodeStatus>();
    for (const node of nodes) {
      if (node.node) statuses.set(node.node, node.status);
    }
    this.lastNodeStatuses.set(name, statuses);

    const acked = acknowledgedNodesForCluster(this.settings, name);
    if (acked.length === 0) return [];
    const previousApplied = this.appliedByCluster[name] ?? [];
    const nextAcked: string[] = [];
    const nextApplied: string[] = [];
    const cleared: string[] = [];
    for (const node of acked) {
      const status = statuses.get(node);
      const applied = previousApplied.includes(node);
      if (status === 'online' && applied) {
        cleared.push(node);
        continue;
      }
      nextAcked.push(node);
      if (applied || status === 'offline') nextApplied.push(node);
    }
    if (cleared.length === 0 && nextApplied.join('\n') === previousApplied.join('\n')) return [];

    const byCluster = { ...this.settings.acknowledgedOfflineNodesByCluster, [name]: nextAcked };
    this.applyState(name, byCluster, nextApplied);
    return cleared;
  }

  /**
   * Save a new acknowledgement state. The file is written first; if that fails,
   * memory, revision, and the applied map stay as they are.
   */
  private applyState(name: string, byCluster: Record<string, string[]>, appliedForCluster: string[]): void {
    const normalized = normalizeAppSettings({ acknowledgedOfflineNodesByCluster: byCluster });
    const applied = { ...this.appliedByCluster };
    if (appliedForCluster.length > 0) applied[name] = appliedForCluster;
    else delete applied[name];
    const nextRevision = this.revision + 1;
    if (this.filePath) this.writeFile(normalized, nextRevision, applied);
    this.settings = normalized;
    this.appliedByCluster = applied;
    this.revision = nextRevision;
  }

  private writeFile(settings: AppSettings, revision: number, applied: AppliedAcknowledgements): void {
    const filePath = this.filePath;
    if (!filePath) return;
    const temp = `${filePath}.tmp`;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const payload: Record<string, unknown> = { version: 2, revision, ...settings };
      if (Object.keys(applied).length > 0) payload.appliedAcknowledgementsByCluster = applied;
      fs.writeFileSync(temp, JSON.stringify(payload, null, 2), 'utf8');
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
