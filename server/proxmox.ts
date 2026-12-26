import type {
  GuestDeleteFact,
  GuestDeleteOutcome,
  HostMigrationJob,
  HostMigrationRequest,
  HostPlanFacts,
  MigrationJob,
  NodeInfo,
  NodePlanFact,
  NodeStatus,
  Overview,
  PlanFacts,
  PlanRequest,
  SnapshotDeleteFact,
  SnapshotDeleteOutcome,
  SnapshotDeleteTarget,
  SnapshotInfo,
  SnapshotListResult,
  SnapshotSkipInfo,
  StorageNodeStatus,
  VmInfo,
  VmPlanFact,
  VmStorageAttachment,
  VmStatus,
  VmType,
} from '../shared/types.js';
import type { JobHooks, JobResult, StorageEngine } from './engine.js';
import { MoveError, cancelledError, errorMessage, isCancelledError } from './errors.js';
import {
  parseLxcDisks,
  parseQemuDisks,
  parseQemuMedia,
  storageAttachmentsFor,
  storagesFromAttachments,
} from './planner.js';
import type { ProxmoxClient } from './proxmox-client.js';
import { aggregateStorages, parseStorageEntry, toNodeStatus, type RawStorageEntry } from './storage.js';
import {
  diskMoveProgressStep,
  hasVmMigrationCompletion,
  latestDiskMoveProgress,
  latestVmMigrationProgress,
  vmMigrationProgressStep,
} from './task-progress.js';
import { asBool, asNumber, enc, sleep } from './util.js';

type RawObj = Record<string, unknown>;

function obj(value: unknown): RawObj {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as RawObj) : {};
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Run async work for a list with a small concurrency cap so large clusters stay responsive. */
async function mapWithLimit<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      await worker(items[index]!);
    }
  });
  await Promise.all(runners);
}

function configFacts(
  config: RawObj,
  resourceLock: string | null,
): Pick<VmPlanFact, 'disks' | 'lock' | 'media'> {
  const configLock = typeof config.lock === 'string' && config.lock.trim() ? config.lock.trim() : null;
  return {
    disks: parseQemuDisks(config),
    lock: configLock ?? resourceLock,
    media: parseQemuMedia(config),
  };
}

function normalizeVmStatus(value: unknown): VmStatus {
  const status = String(value ?? '').toLowerCase();
  return status === 'running' || status === 'stopped' || status === 'paused' ? status : 'unknown';
}

function normalizeNodeStatus(value: unknown): NodeStatus {
  const status = String(value ?? '').toLowerCase();
  return status === 'online' || status === 'offline' ? status : 'unknown';
}

interface ClusterGuestResource {
  vmid: number;
  name: string;
  type: VmType;
  status: VmStatus;
  node: string;
  template: boolean;
  lock: string | null;
}

/** Read guest rows and node statuses from one cluster/resources response. */
function readClusterGuests(resources: RawObj[]): {
  guests: ClusterGuestResource[];
  nodeStatuses: Map<string, NodeStatus>;
} {
  const nodeStatuses = new Map<string, NodeStatus>();
  const guests: ClusterGuestResource[] = [];
  for (const resource of resources) {
    if (resource.type === 'node') {
      const name =
        typeof resource.node === 'string' ? resource.node : typeof resource.name === 'string' ? resource.name : '';
      if (name) nodeStatuses.set(name, normalizeNodeStatus(resource.status));
    } else if (resource.type === 'qemu' || resource.type === 'lxc') {
      const vmid = asNumber(resource.vmid, 0);
      if (vmid <= 0) continue;
      guests.push({
        vmid,
        name: typeof resource.name === 'string' && resource.name ? resource.name : `VM ${vmid}`,
        type: resource.type === 'lxc' ? 'lxc' : 'qemu',
        status: normalizeVmStatus(resource.status),
        node: String(resource.node ?? ''),
        template: asBool(resource.template),
        lock: typeof resource.lock === 'string' && resource.lock.trim() ? resource.lock.trim() : null,
      });
    }
  }
  return { guests, nodeStatuses };
}

/** Snapshot API path for a guest, or for one snapshot when a name is given. */
function snapshotPath(node: string, vmType: VmType, vmid: number, name?: string): string {
  const base = `/nodes/${enc(node)}/${vmType === 'lxc' ? 'lxc' : 'qemu'}/${vmid}/snapshot`;
  return name === undefined ? base : `${base}/${enc(name)}`;
}

/** Convert one Proxmox snapshot list entry. The pseudo-entry "current" is not a snapshot. */
function parseSnapshotEntry(
  item: RawObj,
  guest: { vmid: number; vmName: string; vmType: VmType; node: string },
): SnapshotInfo | null {
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  if (!name || name === 'current') return null;
  const snaptime =
    typeof item.snaptime === 'number' && Number.isFinite(item.snaptime) && item.snaptime > 0
      ? Math.round(item.snaptime)
      : null;
  const description =
    typeof item.description === 'string' && item.description.trim() ? item.description.trim() : null;
  const snapstate = typeof item.snapstate === 'string' ? item.snapstate : '';
  return {
    vmid: guest.vmid,
    vmName: guest.vmName,
    vmType: guest.vmType,
    node: guest.node,
    name,
    description,
    snaptime,
    vmstate: asBool(item.vmstate),
    ...(snapstate && snapstate !== 'ok' ? { incomplete: true } : {}),
  };
}

function parseTags(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (typeof value === 'string') {
    return value
      .split(/[;,]/)
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
}

function parseSnapshotCount(value: unknown): number {
  return arr(value).filter((item) => {
    const snapshot = obj(item);
    return typeof snapshot.name === 'string' && snapshot.name.length > 0 && snapshot.name !== 'current';
  }).length;
}

interface TaskOutcome {
  exit: string;
  lateFinish: boolean;
}

interface VmStorageReadResult {
  ok: boolean;
  storages: string[];
  attachments: VmStorageAttachment[];
}

interface VmStorageCacheEntry extends VmStorageReadResult {
  node: string;
  expiresAt: number;
  warnedAt: number;
}

// Overview polling asks for every VM's storage devices. Cache the result briefly so
// several dashboards and frequent polls do not read every config each time.
const VM_STORAGE_CACHE_MS = 30_000;
const VM_STORAGE_WARNING_MS = 5 * 60_000;
const NODE_VERSION_CACHE_MS = 5 * 60_000;

export class ProxmoxEngine implements StorageEngine {
  readonly mode = 'live' as const;
  private readonly vmStorageCache = new Map<number, VmStorageCacheEntry>();
  private readonly vmStorageInflight = new Map<
    number,
    { node: string; promise: Promise<VmStorageReadResult> }
  >();
  private readonly nodeVersionCache = new Map<string, { version: string; expiresAt: number }>();

  constructor(private readonly client: ProxmoxClient) {}

  private async readVmStorages(vm: VmInfo): Promise<VmStorageReadResult> {
    const cached = this.vmStorageCache.get(vm.vmid);
    if (cached && cached.node === vm.node && cached.expiresAt > Date.now()) {
      return {
        ok: cached.ok,
        storages: [...cached.storages],
        attachments: cached.attachments.map((item) => ({ ...item })),
      };
    }
    const inFlight = this.vmStorageInflight.get(vm.vmid);
    if (inFlight && inFlight.node === vm.node) return inFlight.promise;

    const promise = (async (): Promise<VmStorageReadResult> => {
      try {
        const guestType = vm.type === 'lxc' ? 'lxc' : 'qemu';
        const config = obj(
          await this.client.get<unknown>(`/nodes/${enc(vm.node)}/${guestType}/${vm.vmid}/config`, { current: 1 }),
        );
        const disks = guestType === 'lxc' ? parseLxcDisks(config) : parseQemuDisks(config);
        const media = guestType === 'lxc' ? [] : parseQemuMedia(config);
        const attachments = storageAttachmentsFor(disks, media);
        const storages = storagesFromAttachments(attachments);
        this.vmStorageCache.set(vm.vmid, {
          node: vm.node,
          expiresAt: Date.now() + VM_STORAGE_CACHE_MS,
          ok: true,
          storages,
          attachments,
          warnedAt: 0,
        });
        return {
          ok: true,
          storages: [...storages],
          attachments: attachments.map((item) => ({ ...item })),
        };
      } catch (error) {
        const message = errorMessage(error);
        const previous = this.vmStorageCache.get(vm.vmid);
        const recentlyWarned =
          previous?.node === vm.node && !previous.ok && Date.now() - previous.warnedAt < VM_STORAGE_WARNING_MS;
        this.vmStorageCache.set(vm.vmid, {
          node: vm.node,
          expiresAt: Date.now() + VM_STORAGE_CACHE_MS,
          ok: false,
          storages: [],
          attachments: [],
          warnedAt: recentlyWarned && previous ? previous.warnedAt : Date.now(),
        });
        if (!recentlyWarned) {
          console.warn(
            `Dashmox could not read storage devices for guest ${vm.vmid} (${vm.name}) on node ${vm.node}: ${message}`,
          );
        }
        return { ok: false, storages: [], attachments: [] };
      }
    })();

    this.vmStorageInflight.set(vm.vmid, { node: vm.node, promise });
    try {
      return await promise;
    } finally {
      if (this.vmStorageInflight.get(vm.vmid)?.promise === promise) this.vmStorageInflight.delete(vm.vmid);
    }
  }

  /**
   * Read the Proxmox version from a node. Versions change only on upgrades, so cache
   * them for a few minutes. Keep the last known version when a node is offline or the
   * read fails.
   */
  private async readNodeVersion(node: NodeInfo): Promise<string | null> {
    const cached = this.nodeVersionCache.get(node.node);
    if (cached && cached.expiresAt > Date.now()) return cached.version;
    if (node.status !== 'online') return cached?.version ?? null;
    try {
      const info = obj(await this.client.get<unknown>(`/nodes/${enc(node.node)}/version`));
      const version =
        typeof info.version === 'string' && info.version.trim()
          ? info.version.trim()
          : typeof info.release === 'string' && info.release.trim()
            ? info.release.trim()
            : null;
      if (!version) {
        console.warn(
          `Dashmox could not read the Proxmox version on node ${node.node}: Proxmox did not report a version.`,
        );
        return cached?.version ?? null;
      }
      this.nodeVersionCache.set(node.node, { version, expiresAt: Date.now() + NODE_VERSION_CACHE_MS });
      return version;
    } catch (error) {
      console.warn(`Dashmox could not read the Proxmox version on node ${node.node}: ${errorMessage(error)}`);
      return cached?.version ?? null;
    }
  }

  async getOverview(): Promise<Overview> {
    const [resourcesRaw, clusterRaw, versionRaw] = await Promise.all([
      this.client.get<unknown>('/cluster/resources'),
      this.client.get<unknown>('/cluster/status').catch(() => null),
      this.client.get<unknown>('/version').catch(() => null),
    ]);
    const resources = arr(resourcesRaw).map(obj);
    const clusterList = arr(clusterRaw).map(obj);
    const clusterEntry = clusterList.find((entry) => entry.type === 'cluster');
    const clusterName =
      typeof clusterEntry?.name === 'string' && clusterEntry.name.trim() ? clusterEntry.name.trim() : 'Proxmox cluster';
    const quorum = clusterEntry ? asBool(clusterEntry.quorate) : null;
    const versionInfo = obj(versionRaw);
    const version =
      typeof versionInfo.version === 'string'
        ? versionInfo.version
        : typeof versionInfo.release === 'string'
          ? versionInfo.release
          : null;

    const vms: VmInfo[] = [];
    for (const resource of resources) {
      if (resource.type !== 'qemu' && resource.type !== 'lxc') continue;
      const vmid = asNumber(resource.vmid, 0);
      if (!vmid) continue;
      vms.push({
        vmid,
        name: typeof resource.name === 'string' && resource.name ? resource.name : `VM ${vmid}`,
        node: String(resource.node ?? ''),
        type: resource.type,
        status: normalizeVmStatus(resource.status),
        cpu: resource.cpu === undefined || resource.cpu === null ? null : asNumber(resource.cpu),
        maxcpu: Math.max(0, asNumber(resource.maxcpu)),
        mem: Math.max(0, asNumber(resource.mem)),
        maxmem: Math.max(0, asNumber(resource.maxmem)),
        disk: Math.max(0, asNumber(resource.disk)),
        maxdisk: Math.max(0, asNumber(resource.maxdisk)),
        uptimeSec: resource.uptime === undefined || resource.uptime === null ? null : asNumber(resource.uptime),
        tags: parseTags(resource.tags),
        pool: typeof resource.pool === 'string' && resource.pool ? resource.pool : null,
        template: asBool(resource.template),
        storages: [],
        storagesKnown: false,
        storageAttachments: null,
      });
    }
    vms.sort((a, b) => a.vmid - b.vmid);

    interface NodeDraft {
      raw: RawObj;
      onlineFromCluster: boolean | null;
      level: string | null;
    }
    const nodeDrafts = new Map<string, NodeDraft>();
    for (const resource of resources) {
      if (resource.type !== 'node') continue;
      const name = typeof resource.node === 'string' ? resource.node : typeof resource.name === 'string' ? resource.name : '';
      if (!name) continue;
      nodeDrafts.set(name, {
        raw: resource,
        onlineFromCluster: null,
        level: typeof resource.level === 'string' && resource.level ? resource.level : null,
      });
    }
    for (const entry of clusterList) {
      if (entry.type !== 'node' || typeof entry.name !== 'string' || !entry.name) continue;
      const existing = nodeDrafts.get(entry.name);
      if (existing) {
        existing.onlineFromCluster = asBool(entry.online);
        if (!existing.level && typeof entry.level === 'string' && entry.level) existing.level = entry.level;
      } else {
        nodeDrafts.set(entry.name, {
          raw: {},
          onlineFromCluster: asBool(entry.online),
          level: typeof entry.level === 'string' && entry.level ? entry.level : null,
        });
      }
    }

    const nodes: NodeInfo[] = [...nodeDrafts.entries()]
      .map(([node, draft]): NodeInfo => {
        const r = draft.raw;
        const rawStatus = typeof r.status === 'string' ? r.status.toLowerCase() : '';
        const online = rawStatus === 'online' || (rawStatus === '' && draft.onlineFromCluster === true);
        const offline = rawStatus === 'offline' || (rawStatus === '' && draft.onlineFromCluster === false);
        const status = online ? 'online' : offline ? 'offline' : 'unknown';
        const nodeGuests = vms.filter((vm) => vm.node === node && !vm.template);
        return {
          node,
          version: null,
          status,
          cpu: status === 'online' && r.cpu !== undefined && r.cpu !== null ? asNumber(r.cpu) : null,
          maxcpu: Math.max(0, asNumber(r.maxcpu)),
          mem: Math.max(0, asNumber(r.mem)),
          maxmem: Math.max(0, asNumber(r.maxmem)),
          disk: Math.max(0, asNumber(r.disk)),
          maxdisk: Math.max(0, asNumber(r.maxdisk)),
          uptimeSec: r.uptime === undefined || r.uptime === null ? null : asNumber(r.uptime),
          guests: nodeGuests.length,
          runningGuests: nodeGuests.filter((vm) => vm.status === 'running').length,
          level: draft.level,
        };
      })
      .sort((a, b) => a.node.localeCompare(b.node));

    await Promise.all(
      nodes.map(async (node) => {
        node.version = await this.readNodeVersion(node);
      }),
    );

    const onlineNodes = nodes.filter((node) => node.status === 'online');
    const entriesByNode: Record<string, RawStorageEntry[]> = {};
    if (onlineNodes.length > 0) {
      const results = await Promise.allSettled(
        onlineNodes.map(async (node) => {
          const raw = await this.client.get<unknown>(`/nodes/${enc(node.node)}/storage`, { format: 1 });
          return {
            node: node.node,
            entries: arr(raw)
              .map(parseStorageEntry)
              .filter((entry): entry is RawStorageEntry => entry !== null),
          };
        }),
      );
      let failures = 0;
      let firstError: unknown = null;
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          entriesByNode[result.value.node] = result.value.entries;
        } else {
          failures += 1;
          firstError ??= result.reason;
          const nodeName = onlineNodes[index]?.node ?? 'unknown';
          console.warn(`Dashmox could not read storage on node ${nodeName}: ${errorMessage(result.reason)}`);
        }
      });
      if (failures === results.length) throw firstError;
    }

    // Read guest configs so the Storage page can list the guests on each storage device and group
    // filters know which storage devices each QEMU VM uses. Guests on a node whose storage list failed
    // stay unknown: storage sharing cannot be checked without it.
    const storageReadyNodes = new Set(Object.keys(entriesByNode));
    const configTargets = vms.filter(
      (vm) => (vm.type === 'qemu' || vm.type === 'lxc') && vm.node !== '' && storageReadyNodes.has(vm.node),
    );
    await mapWithLimit(configTargets, 8, async (vm) => {
      const storageInfo = await this.readVmStorages(vm);
      vm.storageAttachments = storageInfo.ok ? storageInfo.attachments : null;
      if (vm.type === 'qemu' && !vm.template) {
        vm.storages = storageInfo.ok ? storageInfo.storages : [];
        vm.storagesKnown = storageInfo.ok;
      }
    });

    return {
      mode: 'live',
      clusterName,
      version,
      quorum,
      nodeCount: nodes.length,
      onlineNodes: nodes.filter((node) => node.status === 'online').length,
      nodes,
      vms,
      storages: aggregateStorages(entriesByNode),
      generatedAt: new Date().toISOString(),
    };
  }

  async collectDeleteFacts(vmIds: number[]): Promise<GuestDeleteFact[]> {
    const resources = arr(await this.client.get<unknown>('/cluster/resources')).map(obj);
    const { guests, nodeStatuses } = readClusterGuests(resources);
    const byId = new Map(guests.map((guest) => [guest.vmid, guest]));
    return vmIds.map((vmid): GuestDeleteFact => {
      const guest = byId.get(vmid);
      if (!guest) {
        return {
          vmid,
          name: `VM ${vmid}`,
          node: '',
          type: 'qemu',
          status: 'unknown',
          lock: null,
          nodeStatus: 'unknown',
          missing: true,
        };
      }
      return {
        vmid,
        name: guest.name,
        node: guest.node,
        type: guest.type,
        status: guest.status,
        lock: guest.lock,
        nodeStatus: guest.node ? (nodeStatuses.get(guest.node) ?? 'unknown') : 'unknown',
      };
    });
  }

  /**
   * Delete one guest and its attached disks. Proxmox removes every disk in the
   * guest configuration, including unused disks, and keeps CD-ROM ISO images.
   * purge=1 also removes the guest ID from backup, replication, and HA settings.
   * destroy-unreferenced-disks stays off, so orphan volumes are not touched.
   */
  async deleteGuest(fact: GuestDeleteFact): Promise<GuestDeleteOutcome> {
    const base = { vmid: fact.vmid, name: fact.name, node: fact.node, type: fact.type };
    const path = `/nodes/${enc(fact.node)}/${fact.type === 'lxc' ? 'lxc' : 'qemu'}/${fact.vmid}`;
    try {
      const upidRaw = await this.client.delete<unknown>(path, { purge: 1 });
      if (typeof upidRaw !== 'string' || !upidRaw.trim()) {
        return {
          ...base,
          ok: false,
          warning: null,
          error: 'Proxmox did not return a task ID for this delete. Check the task list in Proxmox before you try again.',
        };
      }
      const result = await this.runDeleteTask(
        fact.node,
        upidRaw.trim(),
        2,
        'Proxmox finished the delete with warnings. Some disks may not have been removed. Check the task log in Proxmox.',
      );
      // The guest is gone (or in an unknown state), so read its storage list again next time.
      this.vmStorageCache.delete(fact.vmid);
      return { ...base, ...result };
    } catch (error) {
      return { ...base, ok: false, warning: null, error: errorMessage(error) };
    }
  }

  /**
   * Read the snapshot list of each guest on an online node. Templates cannot
   * have snapshots. Guests on offline nodes, and guests whose list fails, are
   * reported in `skipped` so the list stays complete for the rest.
   */
  async collectSnapshots(): Promise<SnapshotListResult> {
    const resources = arr(await this.client.get<unknown>('/cluster/resources')).map(obj);
    const { guests, nodeStatuses } = readClusterGuests(resources);
    const snapshots: SnapshotInfo[] = [];
    const skipped: SnapshotSkipInfo[] = [];
    await mapWithLimit(guests, 8, async (guest) => {
      if (guest.template) return;
      const base = { vmid: guest.vmid, vmName: guest.name, vmType: guest.type, node: guest.node };
      const status = guest.node ? (nodeStatuses.get(guest.node) ?? 'unknown') : 'unknown';
      if (status !== 'online') {
        skipped.push({ ...base, reason: 'Node is not online.', nodeOffline: true });
        return;
      }
      try {
        const raw = arr(await this.client.get<unknown>(snapshotPath(guest.node, guest.type, guest.vmid))).map(obj);
        for (const item of raw) {
          const snapshot = parseSnapshotEntry(item, {
            vmid: base.vmid,
            vmName: base.vmName,
            vmType: base.vmType,
            node: base.node,
          });
          if (snapshot) snapshots.push(snapshot);
        }
      } catch (error) {
        skipped.push({ ...base, reason: errorMessage(error) });
      }
    });
    snapshots.sort(
      (a, b) =>
        (b.snaptime ?? 0) - (a.snaptime ?? 0) ||
        a.vmName.localeCompare(b.vmName) ||
        a.name.localeCompare(b.name),
    );
    skipped.sort((a, b) => a.vmid - b.vmid);
    return { snapshots, skipped, generatedAt: new Date().toISOString() };
  }

  async collectSnapshotDeleteFacts(targets: SnapshotDeleteTarget[]): Promise<SnapshotDeleteFact[]> {
    const resources = arr(await this.client.get<unknown>('/cluster/resources')).map(obj);
    const { guests, nodeStatuses } = readClusterGuests(resources);
    const byId = new Map(guests.map((guest) => [guest.vmid, guest]));
    // One snapshot list read per guest, even when the request has several snapshots of that guest.
    const snapshotNames = new Map<number, { names: Set<string> } | { error: string }>();
    const facts: SnapshotDeleteFact[] = [];
    for (const target of targets) {
      const guest = byId.get(target.vmid);
      if (!guest) {
        facts.push({
          vmid: target.vmid,
          vmName: `VM ${target.vmid}`,
          vmType: 'qemu',
          node: '',
          snapshotName: target.name,
          lock: null,
          nodeStatus: 'unknown',
          missingGuest: true,
        });
        continue;
      }
      const nodeStatus = guest.node ? (nodeStatuses.get(guest.node) ?? 'unknown') : 'unknown';
      const base = {
        vmid: guest.vmid,
        vmName: guest.name,
        vmType: guest.type,
        node: guest.node,
        snapshotName: target.name,
        lock: guest.lock,
        nodeStatus,
      };
      if (nodeStatus !== 'online') {
        facts.push(base);
        continue;
      }
      let cached = snapshotNames.get(target.vmid);
      if (!cached) {
        try {
          const raw = arr(await this.client.get<unknown>(snapshotPath(guest.node, guest.type, guest.vmid))).map(obj);
          cached = {
            names: new Set(
              raw
                .map((item) => (typeof item.name === 'string' ? item.name.trim() : ''))
                .filter((name) => name.length > 0 && name !== 'current'),
            ),
          };
        } catch (error) {
          cached = { error: errorMessage(error) };
        }
        snapshotNames.set(target.vmid, cached);
      }
      if ('error' in cached) facts.push({ ...base, readError: cached.error });
      else if (!cached.names.has(target.name)) facts.push({ ...base, missingSnapshot: true });
      else facts.push(base);
    }
    return facts;
  }

  /**
   * Delete one snapshot. Proxmox merges the snapshot disks and keeps the current
   * guest state. `force` stays off, so a failed volume delete is reported as an error.
   */
  async deleteSnapshot(fact: SnapshotDeleteFact): Promise<SnapshotDeleteOutcome> {
    const base = {
      vmid: fact.vmid,
      vmName: fact.vmName,
      vmType: fact.vmType,
      node: fact.node,
      snapshotName: fact.snapshotName,
    };
    const path = snapshotPath(fact.node, fact.vmType, fact.vmid, fact.snapshotName);
    try {
      const upidRaw = await this.client.delete<unknown>(path);
      if (typeof upidRaw !== 'string' || !upidRaw.trim()) {
        return {
          ...base,
          ok: false,
          warning: null,
          error: 'Proxmox did not return a task ID for this snapshot delete. Check the task list in Proxmox before you continue.',
        };
      }
      // A snapshot merge can run for a long time on large disks, so wait up to 15 minutes.
      const result = await this.runDeleteTask(
        fact.node,
        upidRaw.trim(),
        15,
        'Proxmox finished the snapshot delete with warnings. Some snapshot data may stay on storage. Check the task log in Proxmox.',
      );
      return { ...base, ...result };
    } catch (error) {
      return { ...base, ok: false, warning: null, error: errorMessage(error) };
    }
  }

  /** Wait for a Proxmox delete task and turn its exit status and log into a delete result. */
  private async runDeleteTask(
    node: string,
    upid: string,
    timeoutMinutes: number,
    warningText: string,
  ): Promise<Pick<GuestDeleteOutcome, 'ok' | 'warning' | 'error'>> {
    const exit = await this.waitForDeleteTask(node, upid, timeoutMinutes);
    if (exit === 'OK') return { ok: true, warning: null, error: null };
    if (exit.startsWith('WARNINGS')) return { ok: true, warning: warningText, error: null };
    const log = await this.fetchTaskLog(node, upid).catch(() => null);
    const tail = log
      ? log
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(-1)[0]
      : null;
    return {
      ok: false,
      warning: null,
      error: `Proxmox task failed: ${exit || 'no exit status'}${tail ? ` (${tail})` : ''}`,
    };
  }

  /** Poll a Proxmox delete task until it stops and return its exit status. */
  private async waitForDeleteTask(node: string, upid: string, timeoutMinutes: number): Promise<string> {
    const taskUrl = `/nodes/${enc(node)}/tasks/${enc(upid)}/status`;
    const deadline = Date.now() + timeoutMinutes * 60_000;
    while (true) {
      const status = obj(await this.client.get<unknown>(taskUrl));
      if (status.status === 'stopped') {
        return typeof status.exitstatus === 'string' ? status.exitstatus.trim() : '';
      }
      if (Date.now() > deadline) {
        throw new MoveError(
          `Proxmox is still running task ${upid} after ${timeoutMinutes} minutes. Check the task list in Proxmox before you continue.`,
        );
      }
      await sleep(750);
    }
  }

  /** Read config (and optionally snapshot counts) for the selected VM IDs. */
  private async buildVmFacts(
    vmIds: number[],
    byId: Map<number, RawObj>,
    withSnapshots: boolean,
  ): Promise<VmPlanFact[]> {
    return Promise.all(
      vmIds.map(async (vmid): Promise<VmPlanFact> => {
        const resource = byId.get(vmid);
        if (!resource) {
          return {
            vmid,
            name: `VM ${vmid}`,
            node: '',
            status: 'unknown',
            type: 'qemu',
            template: false,
            missing: true,
            maxmem: 0,
            disks: [],
            snapshots: 0,
          };
        }
        const type = resource.type === 'lxc' ? 'lxc' : 'qemu';
        const node = String(resource.node ?? '');
        const name = typeof resource.name === 'string' && resource.name ? resource.name : `VM ${vmid}`;
        const resourceLock = typeof resource.lock === 'string' && resource.lock.trim() ? resource.lock.trim() : null;
        const base: VmPlanFact = {
          vmid,
          name,
          node,
          status: normalizeVmStatus(resource.status),
          type,
          template: asBool(resource.template),
          maxmem: Math.max(0, asNumber(resource.maxmem)),
          disks: [],
          lock: resourceLock,
          media: [],
          snapshots: 0,
        };
        if (type !== 'qemu' || base.template) return base;

        const configUrl = `/nodes/${enc(node)}/qemu/${vmid}/config`;
        if (!withSnapshots) {
          try {
            const config = await this.client.get<unknown>(configUrl, { current: 1 });
            return { ...base, ...configFacts(obj(config), resourceLock) };
          } catch (error) {
            const reason = errorMessage(error);
            console.warn(`Dashmox could not read the configuration for VM ${vmid}: ${reason}`);
            return {
              ...base,
              readError: `Could not read the configuration for VM ${vmid} (${name}) on node ${node}: ${reason}`,
            };
          }
        }

        const [configResult, snapshotResult] = await Promise.allSettled([
          this.client.get<unknown>(configUrl, { current: 1 }),
          this.client.get<unknown>(`/nodes/${enc(node)}/qemu/${vmid}/snapshot`),
        ]);
        if (configResult.status === 'rejected') {
          const reason = errorMessage(configResult.reason);
          console.warn(`Dashmox could not read the configuration for VM ${vmid}: ${reason}`);
          return {
            ...base,
            readError: `Could not read the configuration for VM ${vmid} (${name}) on node ${node}: ${reason}`,
          };
        }
        let snapshots = 0;
        let snapshotError: string | undefined;
        if (snapshotResult.status === 'fulfilled') {
          snapshots = parseSnapshotCount(snapshotResult.value);
        } else {
          snapshotError = errorMessage(snapshotResult.reason);
          console.warn(`Dashmox could not read snapshots for VM ${vmid}: ${snapshotError}`);
        }
        return {
          ...base,
          ...configFacts(obj(configResult.value), resourceLock),
          snapshots,
          ...(snapshotError ? { snapshotError } : {}),
        };
      }),
    );
  }

  private async readNodeStorage(node: string): Promise<StorageNodeStatus[]> {
    const raw = await this.client.get<unknown>(`/nodes/${enc(node)}/storage`, { format: 1 });
    return arr(raw)
      .map(parseStorageEntry)
      .filter((entry): entry is RawStorageEntry => entry !== null)
      .map((entry) => toNodeStatus(entry, node));
  }

  async collectPlanFacts(vmIds: number[]): Promise<PlanFacts> {
    const resourcesRaw = await this.client.get<unknown>('/cluster/resources', { type: 'vm' });
    const byId = new Map<number, RawObj>();
    for (const resource of arr(resourcesRaw).map(obj)) {
      const vmid = asNumber(resource.vmid, 0);
      if (vmid > 0) byId.set(vmid, resource);
    }

    const facts = await this.buildVmFacts(vmIds, byId, true);

    const nodes = [
      ...new Set(
        facts
          .filter((fact) => !fact.missing && !fact.template && fact.type === 'qemu' && fact.node)
          .map((fact) => fact.node),
      ),
    ];
    const storagesByNode: Record<string, StorageNodeStatus[]> = {};
    const storageErrors: Record<string, string> = {};
    await Promise.all(
      nodes.map(async (node) => {
        try {
          storagesByNode[node] = await this.readNodeStorage(node);
        } catch (error) {
          const message = errorMessage(error);
          storageErrors[node] = message;
          storagesByNode[node] = [];
          console.warn(`Dashmox could not read storage on node ${node}: ${message}`);
        }
      }),
    );

    return {
      vms: facts,
      storagesByNode,
      ...(Object.keys(storageErrors).length > 0 ? { storageErrors } : {}),
    };
  }

  async collectHostPlanFacts(vmIds: number[], targetNode: string): Promise<HostPlanFacts> {
    const resourcesRaw = await this.client.get<unknown>('/cluster/resources');
    const resources = arr(resourcesRaw).map(obj);
    const byId = new Map<number, RawObj>();
    const nodeMap = new Map<string, NodePlanFact>();
    for (const resource of resources) {
      if (resource.type === 'node') {
        const name =
          typeof resource.node === 'string' && resource.node
            ? resource.node
            : typeof resource.name === 'string'
              ? resource.name
              : '';
        if (!name) continue;
        nodeMap.set(name, {
          node: name,
          status: normalizeNodeStatus(resource.status),
          cpu: resource.cpu === undefined || resource.cpu === null ? null : asNumber(resource.cpu),
          maxcpu: Math.max(0, asNumber(resource.maxcpu)),
          mem: Math.max(0, asNumber(resource.mem)),
          maxmem: Math.max(0, asNumber(resource.maxmem)),
        });
      } else if (resource.type === 'qemu' || resource.type === 'lxc') {
        const vmid = asNumber(resource.vmid, 0);
        if (vmid > 0) byId.set(vmid, resource);
      }
    }

    const vms = await this.buildVmFacts(vmIds, byId, false);

    const nodeNames = new Set<string>([targetNode]);
    for (const vm of vms) {
      if (!vm.missing && !vm.template && vm.type === 'qemu' && vm.node) nodeNames.add(vm.node);
    }
    const nodes: NodePlanFact[] = [...nodeNames]
      .sort((a, b) => a.localeCompare(b))
      .map(
        (node): NodePlanFact =>
          nodeMap.get(node) ?? {
            node,
            status: 'unknown',
            missing: true,
            cpu: null,
            maxcpu: 0,
            mem: 0,
            maxmem: 0,
          },
      );

    const storagesByNode: Record<string, StorageNodeStatus[]> = {};
    const storageErrors: Record<string, string> = {};
    for (const node of nodes) storagesByNode[node.node] = [];
    await Promise.all(
      nodes
        .filter((node) => node.status === 'online' && !node.missing)
        .map(async (node) => {
          try {
            storagesByNode[node.node] = await this.readNodeStorage(node.node);
          } catch (error) {
            const message = errorMessage(error);
            storageErrors[node.node] = message;
            storagesByNode[node.node] = [];
            console.warn(`Dashmox could not read storage on node ${node.node}: ${message}`);
          }
        }),
    );

    return {
      vms,
      nodes,
      storagesByNode,
      ...(Object.keys(storageErrors).length > 0 ? { storageErrors } : {}),
    };
  }

  async executeDisk(
    job: MigrationJob,
    request: PlanRequest,
    hooks: JobHooks,
    signal: AbortSignal,
  ): Promise<JobResult> {
    if (signal.aborted) throw cancelledError();

    const body: Record<string, unknown> = {
      disk: job.diskKey,
      storage: job.targetStorage,
      delete: request.deleteSource ? 1 : 0,
    };
    if (request.format !== 'auto') body.format = request.format;
    if (request.bwlimitMiB && request.bwlimitMiB > 0) {
      body.bwlimit = Math.max(1, Math.round(request.bwlimitMiB * 1024));
    }

    hooks.onProgress(null, 'Starting the move in Proxmox…');
    const upidRaw = await this.client.post<unknown>(
      `/nodes/${enc(job.node)}/qemu/${job.vmid}/move_disk`,
      body,
    );
    if (typeof upidRaw !== 'string' || !upidRaw.trim()) {
      throw new MoveError('Proxmox did not return a task ID for this disk move.');
    }
    const upid = upidRaw.trim();
    hooks.onUpid(upid);
    hooks.onProgress(null, 'Copying disk in Proxmox…');

    // Proxmox prints the copy progress in the task log. Use the newest line to
    // set the job progress and copied size while the mirror task runs.
    let lastPercent = -1;
    const onProgressLines = (lines: string[]): void => {
      const move = latestDiskMoveProgress(lines);
      if (!move) return;
      const step = diskMoveProgressStep(move);
      if (step.percent < lastPercent) return;
      lastPercent = step.percent;
      hooks.onProgress(step.percent, step.message);
    };

    const sourceNote = (): string =>
      request.deleteSource ? 'Source volume removed.' : 'Source kept as an unused disk.';
    const outcome = await this.waitForTask(job.node, upid, signal, onProgressLines);
    // The task finished or stopped, so the VM config may have changed. Refresh its storage list next time.
    this.vmStorageCache.delete(job.vmid);
    return this.settleTask(job.node, upid, outcome, {
      ok: (lateFinish) =>
        lateFinish
          ? `Disk move finished before the stop request took effect. ${sourceNote()}`
          : `Disk moved. ${sourceNote()}`,
      warning: (lateFinish) =>
        lateFinish
          ? 'Disk move finished with warnings before the stop request took effect.'
          : 'Disk move finished with warnings.',
    });
  }

  async executeHostMigration(
    job: HostMigrationJob,
    request: HostMigrationRequest,
    hooks: JobHooks,
    signal: AbortSignal,
  ): Promise<JobResult> {
    if (signal.aborted) throw cancelledError();

    const live = job.vmStatus === 'running' || job.vmStatus === 'paused';
    // With shared storage, Proxmox moves the VM configuration and live memory.
    // Local disk migration stays off: the planner blocks VMs with local disks.
    const body: Record<string, unknown> = {
      target: job.targetNode,
      online: live ? 1 : 0,
    };
    if (request.bwlimitMiB && request.bwlimitMiB > 0) {
      body.bwlimit = Math.max(1, Math.round(request.bwlimitMiB * 1024));
    }

    hooks.onProgress(null, live ? `Starting live migration to ${job.targetNode}…` : `Starting migration to ${job.targetNode}…`);
    const upidRaw = await this.client.post<unknown>(
      `/nodes/${enc(job.sourceNode)}/qemu/${job.vmid}/migrate`,
      body,
    );
    if (typeof upidRaw !== 'string' || !upidRaw.trim()) {
      throw new MoveError('Proxmox did not return a task ID for this VM migration.');
    }
    const upid = upidRaw.trim();
    hooks.onUpid(upid);
    hooks.onProgress(null, live ? `Live-migrating VM to ${job.targetNode}…` : `Moving VM configuration to ${job.targetNode}…`);

    // Proxmox prints VM memory copy progress in the task log during live
    // migrations. Use the newest line to set the job progress and copied size.
    // Offline migrations copy no memory, so they keep the indeterminate bar.
    let lastPercent = -1;
    let finishing = false;
    const onProgressLines = live
      ? (lines: string[]): void => {
          const memory = latestVmMigrationProgress(lines);
          if (memory) {
            const step = vmMigrationProgressStep(memory);
            if (step.percent >= lastPercent) {
              lastPercent = step.percent;
              hooks.onProgress(step.percent, step.message);
            }
          }
          // After the memory copy, Proxmox stops the VM and switches it to the target node.
          if (!finishing && hasVmMigrationCompletion(lines)) {
            finishing = true;
            hooks.onProgress(
              lastPercent >= 0 ? lastPercent : null,
              `Finishing live migration on ${job.targetNode}…`,
            );
          }
        }
      : undefined;

    const outcome = await this.waitForTask(job.sourceNode, upid, signal, onProgressLines);
    return this.settleTask(job.sourceNode, upid, outcome, {
      ok: (lateFinish) =>
        `${live ? 'Live migration' : 'VM migration'} finished${lateFinish ? ' before the stop request took effect' : ''}. VM ${job.vmid} (${job.vmName}) is now on ${job.targetNode}.`,
      warning: (lateFinish) =>
        lateFinish
          ? 'VM migration finished with warnings before the stop request took effect.'
          : 'VM migration finished with warnings.',
    });
  }

  /**
   * Poll a Proxmox task until it stops. On cancellation, stop the task and
   * check whether it already finished before the stop request took effect.
   * When `onLogLines` is given, read new task log lines while the task runs.
   */
  private async waitForTask(
    node: string,
    upid: string,
    signal: AbortSignal,
    onLogLines?: (lines: string[]) => void,
  ): Promise<TaskOutcome> {
    const taskUrl = `/nodes/${enc(node)}/tasks/${enc(upid)}`;
    const readStatus = async (): Promise<{ state: string; exit: string }> => {
      const status = obj(await this.client.get<unknown>(`${taskUrl}/status`));
      return {
        state: typeof status.status === 'string' ? status.status : '',
        exit: typeof status.exitstatus === 'string' ? status.exitstatus.trim() : '',
      };
    };
    let logStart = 0;
    const readNewLogLines = async (): Promise<void> => {
      try {
        const { lines, nextStart } = await this.readTaskLogPage(node, upid, logStart);
        if (nextStart <= logStart) return;
        logStart = nextStart;
        if (lines.length > 0) onLogLines?.(lines);
      } catch {
        // A log read can fail while the task keeps running. The next poll tries again.
      }
    };

    try {
      while (true) {
        if (signal.aborted) throw cancelledError();
        const { state, exit } = await readStatus();
        if (state === 'stopped') return { exit, lateFinish: false };
        if (onLogLines) await readNewLogLines();
        await sleep(900, signal);
      }
    } catch (error) {
      if (!isCancelledError(error)) throw error;

      let deleteError: unknown = null;
      try {
        await this.client.delete<unknown>(taskUrl);
      } catch (cancelError) {
        deleteError = cancelError;
      }
      if (deleteError === null) throw cancelledError();

      // The stop request failed. Check whether Proxmox already finished the task before reporting an error.
      console.warn(`Dashmox could not cancel Proxmox task ${upid}: ${errorMessage(deleteError)}`);
      let outcome: { state: string; exit: string } | null = null;
      try {
        outcome = await readStatus();
      } catch {
        outcome = null;
      }
      if (outcome?.state === 'stopped') {
        return { exit: outcome.exit, lateFinish: true };
      }
      throw new MoveError(
        `Dashmox could not confirm the stop of Proxmox task ${upid}: ${errorMessage(deleteError)}. The task may still be running. Check the task list in Proxmox before you continue.`,
      );
    }
  }

  private async settleTask(
    node: string,
    upid: string,
    outcome: TaskOutcome,
    messages: {
      ok: (lateFinish: boolean) => string;
      warning: (lateFinish: boolean) => string;
    },
  ): Promise<JobResult> {
    if (outcome.exit === 'OK') {
      return { message: messages.ok(outcome.lateFinish) };
    }
    const log = await this.fetchTaskLog(node, upid).catch(() => null);
    if (outcome.exit.startsWith('WARNINGS')) {
      return {
        message: messages.warning(outcome.lateFinish),
        warning: `Proxmox task status: ${outcome.exit}`,
        log: log ?? undefined,
      };
    }
    throw new MoveError(
      outcome.exit ? `Proxmox task failed: ${outcome.exit}` : 'Proxmox task stopped without an exit status.',
      log,
    );
  }

  /**
   * Read one page of a Proxmox task log. Proxmox line numbers (`n`) are
   * 1-based, while `start` is the count of lines to skip, so the next `start`
   * is the last line number of this page.
   */
  private async readTaskLogPage(
    node: string,
    upid: string,
    start: number,
  ): Promise<{ lines: string[]; nextStart: number; rawCount: number }> {
    const raw = await this.client.get<unknown>(`/nodes/${enc(node)}/tasks/${enc(upid)}/log`, {
      start,
      limit: 500,
    });
    const batch = arr(raw)
      .map(obj)
      .filter((line) => typeof line.t === 'string');
    const lines: string[] = [];
    for (const line of batch) {
      const text = String(line.t).replace(/[\r\n]+$/g, '');
      if (text.trim().length > 0) lines.push(text);
    }
    const lastLine = batch[batch.length - 1];
    const lastNumber = lastLine && typeof lastLine.n === 'number' ? lastLine.n : NaN;
    const nextStart =
      Number.isFinite(lastNumber) && lastNumber > start ? lastNumber : start + batch.length;
    return { lines, nextStart: Math.max(start, nextStart), rawCount: batch.length };
  }

  /** Read the task log from the start in pages, so the returned tail holds the real error lines. */
  private async fetchTaskLog(node: string, upid: string): Promise<string | null> {
    const lines: string[] = [];
    let start = 0;
    for (let page = 0; page < 12; page += 1) {
      const { lines: pageLines, nextStart, rawCount } = await this.readTaskLogPage(node, upid, start);
      lines.push(...pageLines);
      if (rawCount < 500 || nextStart <= start) break;
      start = nextStart;
    }
    return lines.length > 0 ? lines.slice(-10).join('\n') : null;
  }
}
