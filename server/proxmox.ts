import type {
  MigrationJob,
  NodeInfo,
  Overview,
  PlanFacts,
  PlanRequest,
  StorageNodeStatus,
  VmInfo,
  VmPlanFact,
  VmStatus,
} from '../shared/types.js';
import type { JobHooks, JobResult, StorageEngine } from './engine.js';
import { MoveError, cancelledError, errorMessage, isCancelledError } from './errors.js';
import { parseQemuDisks } from './planner.js';
import type { ProxmoxClient } from './proxmox-client.js';
import { aggregateStorages, parseStorageEntry, toNodeStatus, type RawStorageEntry } from './storage.js';
import { asBool, asNumber, enc, sleep } from './util.js';

type RawObj = Record<string, unknown>;

function obj(value: unknown): RawObj {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as RawObj) : {};
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function normalizeVmStatus(value: unknown): VmStatus {
  const status = String(value ?? '').toLowerCase();
  return status === 'running' || status === 'stopped' || status === 'paused' ? status : 'unknown';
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

export class ProxmoxEngine implements StorageEngine {
  readonly mode = 'live' as const;

  constructor(private readonly client: ProxmoxClient) {}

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

  async collectPlanFacts(vmIds: number[]): Promise<PlanFacts> {
    const resourcesRaw = await this.client.get<unknown>('/cluster/resources', { type: 'vm' });
    const byId = new Map<number, RawObj>();
    for (const resource of arr(resourcesRaw).map(obj)) {
      const vmid = asNumber(resource.vmid, 0);
      if (vmid > 0) byId.set(vmid, resource);
    }

    const facts = await Promise.all(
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
            disks: [],
            snapshots: 0,
          };
        }
        const type = resource.type === 'lxc' ? 'lxc' : 'qemu';
        const node = String(resource.node ?? '');
        const name = typeof resource.name === 'string' && resource.name ? resource.name : `VM ${vmid}`;
        const base: VmPlanFact = {
          vmid,
          name,
          node,
          status: normalizeVmStatus(resource.status),
          type,
          template: asBool(resource.template),
          disks: [],
          snapshots: 0,
        };
        if (type !== 'qemu' || base.template) return base;

        const [configResult, snapshotResult] = await Promise.allSettled([
          this.client.get<unknown>(`/nodes/${enc(node)}/qemu/${vmid}/config`, { current: 1 }),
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
          disks: parseQemuDisks(obj(configResult.value)),
          snapshots,
          ...(snapshotError ? { snapshotError } : {}),
        };
      }),
    );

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
          const raw = await this.client.get<unknown>(`/nodes/${enc(node)}/storage`, { format: 1 });
          storagesByNode[node] = arr(raw)
            .map(parseStorageEntry)
            .filter((entry): entry is RawStorageEntry => entry !== null)
            .map((entry) => toNodeStatus(entry, node));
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

    const taskUrl = `/nodes/${enc(job.node)}/tasks/${enc(upid)}`;
    const sourceNote = (): string =>
      request.deleteSource ? 'Source volume removed.' : 'Source kept as an unused disk.';
    const readStatus = async (): Promise<{ state: string; exit: string }> => {
      const status = obj(await this.client.get<unknown>(`${taskUrl}/status`));
      return {
        state: typeof status.status === 'string' ? status.status : '',
        exit: typeof status.exitstatus === 'string' ? status.exitstatus.trim() : '',
      };
    };
    const settledResult = async (exit: string, prefix = ''): Promise<JobResult> => {
      if (exit === 'OK') {
        return {
          message: prefix
            ? `Disk move finished ${prefix}. ${sourceNote()}`
            : `Disk moved. ${sourceNote()}`,
        };
      }
      const log = await this.fetchTaskLog(job.node, upid).catch(() => null);
      if (exit.startsWith('WARNINGS')) {
        return {
          message: prefix
            ? `Disk move finished with warnings ${prefix}.`
            : 'Disk move finished with warnings.',
          warning: `Proxmox task status: ${exit}`,
          log: log ?? undefined,
        };
      }
      throw new MoveError(
        exit ? `Proxmox task failed: ${exit}` : 'Proxmox task stopped without an exit status.',
        log,
      );
    };

    try {
      while (true) {
        if (signal.aborted) throw cancelledError();
        const { state, exit } = await readStatus();
        if (state === 'stopped') return await settledResult(exit);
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
        return await settledResult(outcome.exit, 'before the stop request took effect');
      }
      throw new MoveError(
        `Dashmox could not confirm the stop of Proxmox task ${upid}: ${errorMessage(deleteError)}. The task may still be running. Check the task list in Proxmox before you continue.`,
      );
    }
  }

  /** Read the task log from the start in pages, so the returned tail holds the real error lines. */
  private async fetchTaskLog(node: string, upid: string): Promise<string | null> {
    const lines: string[] = [];
    let start = 0;
    for (let page = 0; page < 12; page += 1) {
      const raw = await this.client.get<unknown>(`/nodes/${enc(node)}/tasks/${enc(upid)}/log`, {
        start,
        limit: 500,
      });
      const batch = arr(raw).map(obj).filter((line) => typeof line.t === 'string');
      for (const line of batch) {
        const text = String(line.t).replace(/[\r\n]+$/g, '');
        if (text.trim().length > 0) lines.push(text);
      }
      if (batch.length < 500) break;
      const lastLine = batch[batch.length - 1];
      const lastNumber = lastLine && typeof lastLine.n === 'number' ? lastLine.n : NaN;
      // Proxmox line numbers (`n`) are 1-based, while `start` is the count of lines to skip.
      const nextStart = Number.isFinite(lastNumber) && lastNumber > start ? lastNumber : start + batch.length;
      if (nextStart <= start) break;
      start = nextStart;
    }
    return lines.length > 0 ? lines.slice(-10).join('\n') : null;
  }
}
