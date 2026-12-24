import type { StorageInfo, StorageNodeStatus } from '../shared/types.js';
import { asBool, asNumber, clamp } from './util.js';

/** One storage entry as reported by `/nodes/{node}/storage` (plus its storage ID and type). */
export interface RawStorageEntry extends Omit<StorageNodeStatus, 'node' | 'storage'> {
  storage: string;
  type: string;
}

function parseContent(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((v) => String(v).trim())
      .filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * Proxmox has returned formats in a few shapes across versions:
 *   { supported: ['raw', 'qcow2'], default: 'raw' }
 *   { raw: 1, qcow2: 1 }
 *   ['raw', 'qcow2']
 * Accept all of them.
 */
function parseFormats(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj.supported)) return obj.supported.map(String);
    return Object.entries(obj)
      .filter(([key, v]) => key !== 'default' && (v === 1 || v === true || v === '1'))
      .map(([key]) => key);
  }
  return [];
}

/** Parse one raw Proxmox storage status object. Returns null when it has no storage ID. */
export function parseStorageEntry(raw: unknown): RawStorageEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const storage = typeof obj.storage === 'string' ? obj.storage.trim() : '';
  if (!storage) return null;

  const total = Math.max(0, asNumber(obj.total));
  const used = Math.max(0, asNumber(obj.used));
  const availRaw = obj.avail === undefined || obj.avail === null ? total - used : asNumber(obj.avail);
  const avail = Math.max(0, availRaw);
  const usedFractionRaw = obj.used_fraction === undefined ? null : asNumber(obj.used_fraction, NaN);
  const usedFraction = clamp(
    usedFractionRaw !== null && Number.isFinite(usedFractionRaw)
      ? usedFractionRaw
      : total > 0
        ? used / total
        : 0,
    0,
    1,
  );

  return {
    storage,
    type: typeof obj.type === 'string' ? obj.type : 'unknown',
    content: parseContent(obj.content),
    enabled: obj.enabled === undefined ? true : asBool(obj.enabled),
    active: asBool(obj.active),
    shared: asBool(obj.shared),
    total,
    used,
    avail,
    usedFraction,
    supportedFormats: parseFormats(obj.formats),
  };
}

export function toNodeStatus(entry: RawStorageEntry, node: string): StorageNodeStatus {
  return {
    storage: entry.storage,
    node,
    active: entry.active,
    enabled: entry.enabled,
    shared: entry.shared,
    total: entry.total,
    used: entry.used,
    avail: entry.avail,
    usedFraction: entry.usedFraction,
    content: entry.content,
    supportedFormats: entry.supportedFormats,
  };
}

/**
 * Turn per-node storage reports into cluster-level storage rows.
 *
 * Shared storage reports the same capacity on every node, so it is counted once
 * (using the active node with the largest reported total). Node-local storage is
 * physically different on each node, so active node pools are summed.
 */
export function aggregateStorages(entriesByNode: Record<string, RawStorageEntry[]>): StorageInfo[] {
  interface Accumulator {
    type: string;
    shared: boolean;
    content: Set<string>;
    formats: Set<string>;
    nodes: StorageNodeStatus[];
  }
  const byStorage = new Map<string, Accumulator>();

  for (const [node, entries] of Object.entries(entriesByNode)) {
    for (const entry of entries) {
      let acc = byStorage.get(entry.storage);
      if (!acc) {
        acc = { type: entry.type, shared: false, content: new Set(), formats: new Set(), nodes: [] };
        byStorage.set(entry.storage, acc);
      }
      acc.shared = acc.shared || entry.shared;
      if (!acc.type || acc.type === 'unknown') acc.type = entry.type;
      for (const item of entry.content) acc.content.add(item);
      for (const format of entry.supportedFormats) acc.formats.add(format);
      acc.nodes.push(toNodeStatus(entry, node));
    }
  }

  const result: StorageInfo[] = [];
  for (const [storage, acc] of byStorage) {
    acc.nodes.sort((a, b) => a.node.localeCompare(b.node));
    const activeNodes = acc.nodes.filter((n) => n.active && n.enabled);
    let total = 0;
    let used = 0;
    let avail = 0;

    if (acc.shared) {
      const candidates = activeNodes.length > 0 ? activeNodes : acc.nodes;
      const rep = candidates.reduce((best, current) => (current.total > best.total ? current : best), candidates[0]!);
      if (activeNodes.length > 0) {
        total = rep.total;
        used = rep.used;
        avail = rep.avail;
      }
    } else {
      for (const node of activeNodes) {
        total += node.total;
        used += node.used;
        avail += node.avail;
      }
    }

    result.push({
      storage,
      type: acc.type,
      shared: acc.shared,
      content: [...acc.content],
      nodes: acc.nodes,
      total,
      used,
      avail,
      usedFraction: total > 0 ? clamp(used / total, 0, 1) : 0,
      supportedFormats: [...acc.formats],
    });
  }

  return result.sort((a, b) => a.storage.localeCompare(b.storage));
}
