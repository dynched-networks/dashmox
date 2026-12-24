import type {
  DiskFormat,
  MigrationPlan,
  PlanDisk,
  PlanFacts,
  PlanRequest,
  PlanVm,
  StorageNodeStatus,
  VmDiskFact,
} from '../shared/types.js';
import { ApiError } from './errors.js';
import { formatBytes } from './util.js';

const ALLOWED_FORMATS: DiskFormat[] = ['auto', 'raw', 'qcow2', 'vmdk'];
const ATTACHED_DISK_KEY = /^(?:ide|sata|scsi|virtio|efidisk|tpmstate)\d+$/;
const UNUSED_DISK_KEY = /^unused\d+$/;
const SIZE_UNITS: Record<string, number> = {
  '': 1,
  K: 1024,
  M: 1024 ** 2,
  G: 1024 ** 3,
  T: 1024 ** 4,
  P: 1024 ** 5,
};

export function normalizePlanRequest(input: unknown): PlanRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError(400, 'Request body must be a JSON object.');
  }
  const raw = input as Record<string, unknown>;

  if (!Array.isArray(raw.vmIds)) {
    throw new ApiError(400, 'vmIds must be an array of VM IDs.');
  }
  const vmIds: number[] = [];
  for (const item of raw.vmIds) {
    const vmid = typeof item === 'number' ? item : Number(item);
    if (!Number.isInteger(vmid) || vmid <= 0 || vmid > 999_999_999) {
      throw new ApiError(400, `Invalid VM ID "${String(item)}".`);
    }
    if (!vmIds.includes(vmid)) vmIds.push(vmid);
  }
  if (vmIds.length === 0) throw new ApiError(400, 'Select at least one VM.');
  if (vmIds.length > 200) throw new ApiError(400, 'A plan can include at most 200 VMs.');

  const targetStorage = typeof raw.targetStorage === 'string' ? raw.targetStorage.trim() : '';
  if (!targetStorage) throw new ApiError(400, 'Choose a target storage.');
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(targetStorage)) {
    throw new ApiError(400, 'The target storage name is not valid.');
  }

  const formatValue = raw.format === undefined || raw.format === null || raw.format === '' ? 'auto' : String(raw.format);
  if (!ALLOWED_FORMATS.includes(formatValue as DiskFormat)) {
    throw new ApiError(400, `format must be one of: ${ALLOWED_FORMATS.join(', ')}.`);
  }

  const deleteSource = raw.deleteSource === undefined ? true : raw.deleteSource;
  if (typeof deleteSource !== 'boolean') {
    throw new ApiError(400, 'deleteSource must be true or false.');
  }

  let bwlimitMiB: number | null = null;
  if (raw.bwlimitMiB !== undefined && raw.bwlimitMiB !== null && raw.bwlimitMiB !== '') {
    const value = Number(raw.bwlimitMiB);
    if (!Number.isFinite(value) || value < 0) {
      throw new ApiError(400, 'bwlimitMiB must be zero or a positive number.');
    }
    if (value > 0) bwlimitMiB = Math.round(value * 100) / 100;
  }

  return {
    vmIds,
    targetStorage,
    format: formatValue as DiskFormat,
    deleteSource,
    bwlimitMiB,
  };
}

/** Parse Proxmox size strings such as "32G", "512M", "1.5T", "0.5G". */
export function parseSizeToBytes(text: string): number | null {
  const match = /^(\d+(?:\.\d+)?)\s*([KMGTP]?)i?B?$/i.exec(text.trim());
  if (!match) return null;
  const value = Number(match[1]);
  const unit = (match[2] ?? '').toUpperCase();
  const factor = SIZE_UNITS[unit];
  if (!Number.isFinite(value) || factor === undefined) return null;
  return Math.round(value * factor);
}

/**
 * Extract movable disk volumes from a QEMU VM config.
 * CD-ROMs, cloud-init drives and host passthrough entries are left alone.
 */
export function parseQemuDisks(config: Record<string, unknown>): VmDiskFact[] {
  const disks: Array<VmDiskFact & { order: number }> = [];
  let order = 0;

  for (const [key, rawValue] of Object.entries(config)) {
    const attached = ATTACHED_DISK_KEY.test(key);
    const unused = UNUSED_DISK_KEY.test(key);
    if ((!attached && !unused) || typeof rawValue !== 'string') continue;

    const value = rawValue.trim();
    if (!value || value === 'none') continue;

    const parts = value.split(',');
    const volid = (parts[0] ?? '').trim();
    const options: Record<string, string> = {};
    for (const part of parts.slice(1)) {
      const eq = part.indexOf('=');
      if (eq > 0) options[part.slice(0, eq).trim().toLowerCase()] = part.slice(eq + 1).trim();
    }

    if (options.media?.toLowerCase() === 'cdrom') continue;
    if (options.file) continue; // host block device passthrough

    const colon = volid.indexOf(':');
    if (colon <= 0) continue;
    const sourceStorage = volid.slice(0, colon).trim();
    if (!sourceStorage) continue;
    const volumePath = volid.slice(colon + 1).trim().toLowerCase();

    // ISO media and cloud-init snippets are not VM disks.
    if (volumePath.startsWith('iso/') || volumePath.includes(':iso/')) continue;
    if (volumePath.includes('cloudinit')) continue;

    let sizeBytes = 0;
    if (options.size) {
      const parsed = parseSizeToBytes(options.size);
      if (parsed !== null) sizeBytes = parsed;
    }

    disks.push({ key, sourceStorage, volid, sizeBytes, unused, order: order++ });
  }

  disks.sort((a, b) => Number(a.unused) - Number(b.unused) || a.order - b.order);
  return disks.map(({ order: _order, ...disk }) => disk);
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return count === 1 ? singular : pluralForm;
}

/**
 * Build a side-effect-free migration plan from fresh cluster facts.
 * Every check here is repeated by the server before a run is created.
 */
export function buildPlan(facts: PlanFacts, request: PlanRequest): MigrationPlan {
  const target = request.targetStorage;
  const globalBlockers: string[] = [];
  const globalWarnings: string[] = [];
  const vms: PlanVm[] = [];

  if (!request.deleteSource) {
    globalWarnings.push(
      '"Delete source" is off. Old volumes stay on the source storage as unused disks and continue to use space.',
    );
  }

  // Cluster-wide view of the target storage, independent of any single node.
  let targetShared = false;
  for (const entries of Object.values(facts.storagesByNode)) {
    for (const entry of entries) {
      if (entry.storage === target && entry.shared) targetShared = true;
    }
  }

  const targetByNode = new Map<string, StorageNodeStatus>();
  const usableTargetNodes = new Set<string>();
  const lookupNodeStorage = (node: string): StorageNodeStatus | null => {
    if (targetByNode.has(node)) return targetByNode.get(node) ?? null;
    const entries = facts.storagesByNode[node] ?? [];
    const found = entries.find((entry) => entry.storage === target) ?? null;
    if (found) targetByNode.set(node, found);
    return found;
  };

  for (const vm of facts.vms) {
    const planVm: PlanVm = {
      vmid: vm.vmid,
      name: vm.name,
      node: vm.node,
      type: vm.type,
      status: vm.status,
      template: vm.template,
      disks: [],
      blockers: [],
      warnings: [],
    };
    const vmBlockers = planVm.blockers;
    const vmWarnings = planVm.warnings;

    if (vm.missing) {
      vmBlockers.push(`VM ${vm.vmid} was not found in the cluster.`);
      vms.push(planVm);
      continue;
    }

    if (vm.readError) {
      vmBlockers.push(vm.readError);
      vms.push(planVm);
      continue;
    }

    if (vm.type === 'lxc') {
      vmBlockers.push(
        `Guest ${vm.vmid} (${vm.name}) is an LXC container. Containers use a different volume API and are not supported by storage moves in this release.`,
      );
      vms.push(planVm);
      continue;
    }

    if (vm.template) {
      vmBlockers.push(`VM ${vm.vmid} (${vm.name}) is a template. Exclude templates from storage moves.`);
      vms.push(planVm);
      continue;
    }

    planVm.disks = vm.disks.map<PlanDisk>((disk) => {
      const alreadyThere = disk.sourceStorage === target;
      return {
        key: disk.key,
        sourceStorage: disk.sourceStorage,
        targetStorage: target,
        sizeBytes: disk.sizeBytes,
        unused: disk.unused,
        action: alreadyThere ? 'skip' : 'move',
        reason: alreadyThere ? 'Already on target storage.' : null,
        warning:
          !alreadyThere && disk.unused
            ? 'Unused disk. It is not attached to the VM, but it will be moved too.'
            : null,
      };
    });

    const targetEntry = lookupNodeStorage(vm.node);
    const storageReadError = facts.storageErrors?.[vm.node];
    if (storageReadError) {
      vmBlockers.push(
        `Could not read storage on node ${vm.node}: ${storageReadError}. Storage checks for this VM cannot run.`,
      );
    } else if (!targetEntry) {
      vmBlockers.push(`Target storage "${target}" is not configured for node ${vm.node}.`);
    } else if (!targetEntry.enabled) {
      vmBlockers.push(`Target storage "${target}" is disabled on node ${vm.node}.`);
    } else if (!targetEntry.active) {
      vmBlockers.push(`Target storage "${target}" is not active on node ${vm.node}.`);
    } else if (!targetEntry.content.includes('images')) {
      vmBlockers.push(`Target storage "${target}" does not accept VM disk images on node ${vm.node}.`);
    } else {
      usableTargetNodes.add(vm.node);
    }

    if (vm.snapshotError) {
      vmWarnings.push(
        `Could not read snapshots for VM ${vm.vmid} (${vm.name}): ${vm.snapshotError}. Check this VM's snapshots in Proxmox before moving disks.`,
      );
    }

    if (vm.snapshots > 0) {
      const snaps = `${vm.snapshots} ${plural(vm.snapshots, 'snapshot')}`;
      if (request.deleteSource) {
        vmWarnings.push(
          `VM ${vm.vmid} (${vm.name}) has ${snaps}. Proxmox refuses to delete the source disk when snapshots exist. Remove the snapshots first, or turn off "Delete source".`,
        );
      } else {
        vmWarnings.push(
          `VM ${vm.vmid} (${vm.name}) has ${snaps}. Snapshots are not copied; they stay with the source disk.`,
        );
      }
    }

    // Note: unused disks are flagged inline on each disk row.
    vms.push(planVm);
  }

  const movesByVm = new Map<number, PlanDisk[]>();
  for (const planVm of vms) {
    const moves = planVm.disks.filter((disk) => disk.action === 'move');
    if (moves.length > 0) movesByVm.set(planVm.vmid, moves);
  }

  // Capacity checks: shared storage is one pool; local storage is one pool per node.
  if (targetShared) {
    const nodes = [...usableTargetNodes];
    const entries = nodes
      .map((node) => targetByNode.get(node))
      .filter((entry): entry is StorageNodeStatus => Boolean(entry));
    if (entries.length > 0) {
      const avail = Math.min(...entries.map((entry) => entry.avail));
      const usable = new Set(nodes);
      let incoming = 0;
      const affected: PlanVm[] = [];
      for (const planVm of vms) {
        if (!usable.has(planVm.node)) continue;
        const moves = movesByVm.get(planVm.vmid);
        if (!moves?.length) continue;
        incoming += moves.reduce((sum, disk) => sum + disk.sizeBytes, 0);
        affected.push(planVm);
      }
      if (incoming > 0 && incoming > avail) {
        const message = `Target storage "${target}" has ${formatBytes(avail)} free, but this plan needs ${formatBytes(incoming)}.`;
        globalBlockers.push(message);
        for (const planVm of affected) {
          planVm.blockers.push(
            `Not enough space on "${target}": this plan needs ${formatBytes(incoming)} in total, but only ${formatBytes(avail)} is free.`,
          );
        }
      }
    }
  } else {
    interface NodeNeed {
      incoming: number;
      avail: number;
      vms: PlanVm[];
    }
    const needs = new Map<string, NodeNeed>();
    for (const planVm of vms) {
      const moves = movesByVm.get(planVm.vmid);
      if (!moves?.length || !usableTargetNodes.has(planVm.node)) continue;
      const entry = targetByNode.get(planVm.node);
      if (!entry) continue;
      let need = needs.get(planVm.node);
      if (!need) {
        need = { incoming: 0, avail: entry.avail, vms: [] };
        needs.set(planVm.node, need);
      }
      need.incoming += moves.reduce((sum, disk) => sum + disk.sizeBytes, 0);
      need.vms.push(planVm);
    }
    for (const [node, need] of needs) {
      if (need.incoming > need.avail) {
        globalBlockers.push(
          `Target storage "${target}" on node ${node} has ${formatBytes(need.avail)} free, but this plan needs ${formatBytes(need.incoming)} on that node.`,
        );
        for (const planVm of need.vms) {
          planVm.blockers.push(
            `Not enough space on "${target}" for node ${node}: this plan needs ${formatBytes(need.incoming)} there, but only ${formatBytes(need.avail)} is free.`,
          );
        }
      }
    }
  }

  // Format support is advisory: Proxmox falls back to the storage's default format.
  if (request.format !== 'auto') {
    const entries = [...usableTargetNodes]
      .map((node) => targetByNode.get(node))
      .filter((entry): entry is StorageNodeStatus => Boolean(entry));
    const unsupported = entries.some(
      (entry) => entry.supportedFormats.length > 0 && !entry.supportedFormats.includes(request.format),
    );
    if (unsupported) {
      globalWarnings.push(
        `Target storage "${target}" does not report ${request.format} support. Proxmox will use the storage's default format instead.`,
      );
    }
  }

  const totalDisks = vms.reduce((sum, vm) => sum + vm.disks.length, 0);
  const movableDisks = vms.reduce((sum, vm) => sum + vm.disks.filter((d) => d.action === 'move').length, 0);
  const skippedDisks = totalDisks - movableDisks;
  const totalBytes = vms.reduce(
    (sum, vm) => sum + vm.disks.filter((d) => d.action === 'move').reduce((inner, d) => inner + d.sizeBytes, 0),
    0,
  );

  if (globalBlockers.length === 0 && movableDisks === 0) {
    globalBlockers.push(
      'Nothing to move. Every selected disk is already on the target storage, or the selected VMs have no movable disks.',
    );
  }

  const blockers = uniqueStrings([...globalBlockers, ...vms.flatMap((vm) => vm.blockers)]);
  const warnings = uniqueStrings([...globalWarnings, ...vms.flatMap((vm) => vm.warnings)]);

  return {
    request,
    targetStorage: target,
    targetShared,
    totalDisks,
    movableDisks,
    skippedDisks,
    totalBytes,
    vms,
    blockers,
    warnings,
    canStart: blockers.length === 0 && movableDisks > 0,
  };
}
