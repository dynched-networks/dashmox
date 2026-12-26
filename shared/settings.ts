/**
 * Server-saved dashboard settings. Node acknowledgements are scoped by cluster
 * name so saved node names never apply to a different cluster.
 */
export interface ClusterNodeSettings {
  /** Cluster name exactly as reported in Overview.clusterName. */
  cluster: string;
  /** Node names that Dashmox treats as intentionally offline in this cluster. */
  acknowledgedOfflineNodes: string[];
}

/** Cluster settings as returned by the API, with a revision that increases on every save. */
export interface ClusterNodeSettingsRecord extends ClusterNodeSettings {
  revision: number;
}

/** All saved acknowledgements on the server, keyed by cluster name. */
export interface AppSettings {
  acknowledgedOfflineNodesByCluster: Record<string, string[]>;
}

/** Stored settings record, including the revision used to detect conflicting saves. */
export interface AppSettingsRecord extends AppSettings {
  revision: number;
}

/**
 * Acknowledgements that have been used: the node was acknowledged while it was
 * offline, or Dashmox saw the node offline while it was acknowledged. Dashmox
 * clears a used acknowledgement when the node comes back online.
 */
export type AppliedAcknowledgements = Record<string, string[]>;

export const MAX_ACKNOWLEDGED_NODES = 200;
export const MAX_NODE_NAME_LENGTH = 128;
export const MAX_CLUSTER_NAME_LENGTH = 128;
export const MAX_ACKNOWLEDGED_CLUSTERS = 50;

export const EMPTY_APP_SETTINGS: AppSettings = { acknowledgedOfflineNodesByCluster: {} };
export const EMPTY_CLUSTER_NODE_SETTINGS: ClusterNodeSettings = { cluster: '', acknowledgedOfflineNodes: [] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanNodeNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const name = item.trim();
    if (!name || name.length > MAX_NODE_NAME_LENGTH || result.includes(name)) continue;
    result.push(name);
    if (result.length >= MAX_ACKNOWLEDGED_NODES) break;
  }
  return result;
}

function cleanRevision(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

/** Return a trimmed cluster name, or null when the value is not a valid cluster name. */
export function normalizeClusterName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  if (!name || name.length > MAX_CLUSTER_NAME_LENGTH) return null;
  return name;
}

/** Build a complete settings object from stored data. Invalid entries are dropped. */
export function normalizeAppSettings(value: unknown): AppSettings {
  const raw = isRecord(value) ? value : {};
  const rawMap = raw.acknowledgedOfflineNodesByCluster;
  const entries: Array<[string, string[]]> = [];
  if (isRecord(rawMap)) {
    for (const [key, list] of Object.entries(rawMap)) {
      if (entries.length >= MAX_ACKNOWLEDGED_CLUSTERS) break;
      const cluster = normalizeClusterName(key);
      if (!cluster) continue;
      const nodes = cleanNodeNames(list);
      if (nodes.length > 0) entries.push([cluster, nodes]);
    }
  }
  return { acknowledgedOfflineNodesByCluster: Object.fromEntries(entries) };
}

/** Build a complete settings record from stored data. */
export function normalizeAppSettingsRecord(value: unknown): AppSettingsRecord {
  const raw = isRecord(value) ? value : {};
  return { ...normalizeAppSettings(value), revision: cleanRevision(raw.revision) };
}

/** Build a sanitized applied-acknowledgement map from stored settings data. */
export function normalizeAppliedAcknowledgements(value: unknown): AppliedAcknowledgements {
  const raw = isRecord(value) ? value : {};
  const rawMap = raw.appliedAcknowledgementsByCluster;
  const entries: Array<[string, string[]]> = [];
  if (isRecord(rawMap)) {
    for (const [key, list] of Object.entries(rawMap)) {
      if (entries.length >= MAX_ACKNOWLEDGED_CLUSTERS) break;
      const cluster = normalizeClusterName(key);
      if (!cluster) continue;
      const nodes = cleanNodeNames(list);
      if (nodes.length > 0) entries.push([cluster, nodes]);
    }
  }
  return Object.fromEntries(entries);
}

/** Read the unscoped list from a version 1 settings file, if this is one. */
export function readLegacyAcknowledgedNodes(value: unknown): string[] | null {
  if (!isRecord(value)) return null;
  if ('acknowledgedOfflineNodesByCluster' in value) return null;
  if (!Array.isArray(value.acknowledgedOfflineNodes)) return null;
  return cleanNodeNames(value.acknowledgedOfflineNodes);
}

/** Return the acknowledged node names for one cluster. */
export function acknowledgedNodesForCluster(
  settings: Pick<AppSettings, 'acknowledgedOfflineNodesByCluster'>,
  cluster: string,
): string[] {
  const name = normalizeClusterName(cluster);
  if (!name) return [];
  const nodes = settings.acknowledgedOfflineNodesByCluster[name];
  return Array.isArray(nodes) ? [...nodes] : [];
}

/** Build a complete cluster settings record from an API response. */
export function normalizeClusterNodeSettingsRecord(value: unknown): ClusterNodeSettingsRecord {
  const raw = isRecord(value) ? value : {};
  return {
    cluster: normalizeClusterName(raw.cluster) ?? '',
    acknowledgedOfflineNodes: cleanNodeNames(raw.acknowledgedOfflineNodes),
    revision: cleanRevision(raw.revision),
  };
}

/** Validate an API payload. Returns a clear error for malformed input. */
export function validateClusterNodeSettingsInput(
  value: unknown,
): { settings: ClusterNodeSettings; revision: number | null } | { error: string } {
  if (!isRecord(value)) {
    return { error: 'Send a settings object with cluster and acknowledgedOfflineNodes.' };
  }
  const cluster = normalizeClusterName(value.cluster);
  if (!cluster) {
    return { error: `cluster must be a cluster name of ${MAX_CLUSTER_NAME_LENGTH} characters or fewer.` };
  }
  if (!Array.isArray(value.acknowledgedOfflineNodes)) {
    return { error: 'acknowledgedOfflineNodes must be a list of node names.' };
  }
  if (value.revision !== undefined && value.revision !== null) {
    if (typeof value.revision !== 'number' || !Number.isInteger(value.revision) || value.revision < 0) {
      return { error: 'revision must be a non-negative integer.' };
    }
  }
  if (value.acknowledgedOfflineNodes.length > MAX_ACKNOWLEDGED_NODES) {
    return { error: `You can acknowledge up to ${MAX_ACKNOWLEDGED_NODES} nodes.` };
  }
  for (const item of value.acknowledgedOfflineNodes) {
    if (typeof item !== 'string') {
      return { error: 'Every acknowledged node must be a node name.' };
    }
    if (item.trim().length === 0) {
      return { error: 'Node names cannot be empty.' };
    }
    if (item.trim().length > MAX_NODE_NAME_LENGTH) {
      return { error: `Node names must be ${MAX_NODE_NAME_LENGTH} characters or fewer.` };
    }
  }
  return {
    settings: { cluster, acknowledgedOfflineNodes: cleanNodeNames(value.acknowledgedOfflineNodes) },
    revision: typeof value.revision === 'number' ? value.revision : null,
  };
}

/** Return a new cluster settings object with one node acknowledgement added or removed. */
export function withNodeAcknowledged(
  settings: ClusterNodeSettings,
  node: string,
  acknowledged: boolean,
): ClusterNodeSettings {
  const names = settings.acknowledgedOfflineNodes.filter((item) => item !== node);
  if (acknowledged) names.push(node);
  return { cluster: settings.cluster, acknowledgedOfflineNodes: cleanNodeNames(names) };
}
