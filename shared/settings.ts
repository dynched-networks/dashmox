/**
 * Server-saved dashboard settings. Right now this holds the nodes the user
 * keeps offline on purpose (for example, nodes powered off to save energy).
 */
export interface AppSettings {
  /** Node names that Dashmox treats as intentionally offline. */
  acknowledgedOfflineNodes: string[];
}

/** Settings as returned by the API, with a revision that increases on every save. */
export interface AppSettingsRecord extends AppSettings {
  revision: number;
}

export const MAX_ACKNOWLEDGED_NODES = 200;
export const MAX_NODE_NAME_LENGTH = 128;

export const EMPTY_APP_SETTINGS: AppSettings = { acknowledgedOfflineNodes: [] };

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

/** Build a complete settings object from stored data. Invalid entries are dropped. */
export function normalizeAppSettings(value: unknown): AppSettings {
  const raw =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as { acknowledgedOfflineNodes?: unknown })
      : {};
  return { acknowledgedOfflineNodes: cleanNodeNames(raw.acknowledgedOfflineNodes) };
}

/** Build a complete settings record, including the revision used to detect conflicting saves. */
export function normalizeAppSettingsRecord(value: unknown): AppSettingsRecord {
  const raw =
    value && typeof value === 'object' && !Array.isArray(value) ? (value as { revision?: unknown }) : {};
  const revision =
    typeof raw.revision === 'number' && Number.isInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0;
  return { ...normalizeAppSettings(value), revision };
}

/** Validate an API payload. Returns a clear error for malformed input. */
export function validateAppSettingsInput(
  value: unknown,
): { settings: AppSettings; revision: number | null } | { error: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { error: 'Send a settings object with acknowledgedOfflineNodes.' };
  }
  const raw = value as { acknowledgedOfflineNodes?: unknown; revision?: unknown };
  if (!Array.isArray(raw.acknowledgedOfflineNodes)) {
    return { error: 'acknowledgedOfflineNodes must be a list of node names.' };
  }
  if (raw.revision !== undefined && raw.revision !== null) {
    if (typeof raw.revision !== 'number' || !Number.isInteger(raw.revision) || raw.revision < 0) {
      return { error: 'revision must be a non-negative integer.' };
    }
  }
  if (raw.acknowledgedOfflineNodes.length > MAX_ACKNOWLEDGED_NODES) {
    return { error: `You can acknowledge up to ${MAX_ACKNOWLEDGED_NODES} nodes.` };
  }
  for (const item of raw.acknowledgedOfflineNodes) {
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
    settings: normalizeAppSettings(raw),
    revision: typeof raw.revision === 'number' ? raw.revision : null,
  };
}

/** Return a new settings object with one node acknowledgement added or removed. */
export function withNodeAcknowledged(settings: AppSettings, node: string, acknowledged: boolean): AppSettings {
  const names = settings.acknowledgedOfflineNodes.filter((item) => item !== node);
  if (acknowledged) names.push(node);
  return normalizeAppSettings({ acknowledgedOfflineNodes: names });
}
