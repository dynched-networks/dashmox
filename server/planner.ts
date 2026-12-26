import type {
  DiskFormat,
  HostMigrationPlan,
  HostMigrationRequest,
  HostPlanDisk,
  HostPlanFacts,
  HostPlanVm,
  MigrationPlan,
  PlanDisk,
  PlanFacts,
  PlanRequest,
  PlanVm,
  StorageNodeStatus,
  VmDiskFact,
  VmMediaFact,
  VmMediaKind,
  VmStorageAttachment,
} from '../shared/types.js';
import {
  MIGRATION_CONCURRENCY_ERROR,
  parseMigrationConcurrency,
} from '../shared/migrations.js';
import { parseVmIdList } from './deletions.js';
import { ApiError } from './errors.js';
import { formatBytes } from './util.js';

const ALLOWED_FORMATS: DiskFormat[] = ['auto', 'raw', 'qcow2', 'vmdk'];
const ATTACHED_DISK_KEY = /^(?:ide|sata|scsi|virtio|efidisk|tpmstate)\d+$/;
const LXC_DISK_KEY = /^(?:rootfs|mp\d+)$/;
const UNUSED_DISK_KEY = /^unused\d+$/;
const STORAGE_OR_NODE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const SIZE_UNITS: Record<string, number> = {
  '': 1,
  K: 1024,
  M: 1024 ** 2,
  G: 1024 ** 3,
  T: 1024 ** 4,
  P: 1024 ** 5,
};

type StorageMediaKind = Exclude<VmMediaKind, 'host'>;
const MEDIA_SPEC: Record<StorageMediaKind, { noun: string; article: string; content: string; contentLabel: string }> = {
  iso: { noun: 'ISO image', article: 'an', content: 'iso', contentLabel: 'ISO images' },
  cloudinit: { noun: 'cloud-init disk', article: 'a', content: 'images', contentLabel: 'VM disk images' },
  volume: { noun: 'attached volume', article: 'an', content: 'images', contentLabel: 'VM disk images' },
};

const VM_ID_MESSAGES = {
  notArray: 'vmIds must be an array of VM IDs.',
  empty: 'Select at least one VM.',
  tooMany: 'A plan can include at most 200 VMs.',
};

function normalizeVmIds(value: unknown): number[] {
  return parseVmIdList(value, VM_ID_MESSAGES);
}

function normalizeBwlimit(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    throw new ApiError(400, 'bwlimitMiB must be zero or a positive number.');
  }
  return number > 0 ? Math.round(number * 100) / 100 : null;
}

function normalizeConcurrency(value: unknown): number {
  const concurrency = parseMigrationConcurrency(value);
  if (concurrency === null) {
    throw new ApiError(400, MIGRATION_CONCURRENCY_ERROR);
  }
  return concurrency;
}

function requireObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError(400, 'Request body must be a JSON object.');
  }
  return input as Record<string, unknown>;
}

export function normalizePlanRequest(input: unknown): PlanRequest {
  const raw = requireObject(input);
  const vmIds = normalizeVmIds(raw.vmIds);

  const targetStorage = typeof raw.targetStorage === 'string' ? raw.targetStorage.trim() : '';
  if (!targetStorage) throw new ApiError(400, 'Choose a target storage.');
  if (!STORAGE_OR_NODE_NAME.test(targetStorage)) {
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

  return {
    vmIds,
    targetStorage,
    format: formatValue as DiskFormat,
    deleteSource,
    bwlimitMiB: normalizeBwlimit(raw.bwlimitMiB),
    concurrency: normalizeConcurrency(raw.concurrency),
  };
}

export function normalizeHostMigrationRequest(input: unknown): HostMigrationRequest {
  const raw = requireObject(input);
  const vmIds = normalizeVmIds(raw.vmIds);

  const targetNode = typeof raw.targetNode === 'string' ? raw.targetNode.trim() : '';
  if (!targetNode) throw new ApiError(400, 'Choose a target node.');
  if (!STORAGE_OR_NODE_NAME.test(targetNode)) {
    throw new ApiError(400, 'The target node name is not valid.');
  }

  return {
    vmIds,
    targetNode,
    bwlimitMiB: normalizeBwlimit(raw.bwlimitMiB),
    concurrency: normalizeConcurrency(raw.concurrency),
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

interface ParsedConfigVolume {
  key: string;
  unused: boolean;
  volid: string;
  options: Record<string, string>;
  sourceStorage: string | null;
  volumePath: string;
}

function parseConfigVolumes(config: Record<string, unknown>, includeLxcDisks = false): ParsedConfigVolume[] {
  const volumes: ParsedConfigVolume[] = [];
  for (const [key, rawValue] of Object.entries(config)) {
    const attached = ATTACHED_DISK_KEY.test(key) || (includeLxcDisks && LXC_DISK_KEY.test(key));
    const unused = UNUSED_DISK_KEY.test(key);
    if ((!attached && !unused) || typeof rawValue !== 'string') continue;

    const value = rawValue.trim();
    if (!value) continue;
    const parts = value.split(',');
    const volid = (parts[0] ?? '').trim();
    if (!volid || volid === 'none') continue;

    const options: Record<string, string> = {};
    for (const part of parts.slice(1)) {
      const eq = part.indexOf('=');
      if (eq > 0) options[part.slice(0, eq).trim().toLowerCase()] = part.slice(eq + 1).trim();
    }

    const colon = volid.indexOf(':');
    const storage = colon > 0 ? volid.slice(0, colon).trim() : '';
    volumes.push({
      key,
      unused,
      volid,
      options,
      sourceStorage: storage || null,
      volumePath: colon > 0 ? volid.slice(colon + 1).trim().toLowerCase() : '',
    });
  }
  return volumes;
}

function isHostDeviceVolume(volume: ParsedConfigVolume): boolean {
  return (
    Boolean(volume.options.file) ||
    !volume.sourceStorage ||
    volume.volid.startsWith('/') ||
    volume.volid.toLowerCase().startsWith('file=')
  );
}

function mediaKindOf(volume: ParsedConfigVolume): VmMediaKind | null {
  if (isHostDeviceVolume(volume)) return 'host';
  const isCdrom = volume.options.media?.toLowerCase() === 'cdrom';
  const isIso = volume.volumePath.startsWith('iso/') || volume.volumePath.includes(':iso/');
  const isCloudinit = volume.volumePath.includes('cloudinit');
  if (isCloudinit) return 'cloudinit';
  if (isIso) return 'iso';
  return isCdrom ? 'volume' : null;
}

function parseConfigDisks(config: Record<string, unknown>, includeLxcDisks: boolean): VmDiskFact[] {
  const disks: Array<VmDiskFact & { order: number }> = [];
  let order = 0;

  for (const volume of parseConfigVolumes(config, includeLxcDisks)) {
    if (volume.options.media?.toLowerCase() === 'cdrom') continue;
    if (isHostDeviceVolume(volume)) continue;
    if (!volume.sourceStorage) continue;
    if (volume.volumePath.startsWith('iso/') || volume.volumePath.includes(':iso/')) continue;
    if (volume.volumePath.includes('cloudinit')) continue;

    let sizeBytes = 0;
    if (volume.options.size) {
      const parsed = parseSizeToBytes(volume.options.size);
      if (parsed !== null) sizeBytes = parsed;
    }

    disks.push({
      key: volume.key,
      sourceStorage: volume.sourceStorage,
      volid: volume.volid,
      sizeBytes,
      unused: volume.unused,
      order: order++,
    });
  }

  disks.sort((a, b) => Number(a.unused) - Number(b.unused) || a.order - b.order);
  return disks.map(({ order: _order, ...disk }) => disk);
}

/**
 * Extract movable disk volumes from a QEMU VM config.
 * CD-ROMs, cloud-init drives and host passthrough entries are left alone.
 */
export function parseQemuDisks(config: Record<string, unknown>): VmDiskFact[] {
  return parseConfigDisks(config, false);
}

/**
 * Extract disk volumes from an LXC container config: rootfs, mount points,
 * and unused volumes.
 */
export function parseLxcDisks(config: Record<string, unknown>): VmDiskFact[] {
  return parseConfigDisks(config, true);
}

/** Lists disks and attached media with their storage device. Host devices have no cluster storage. */
export function storageAttachmentsFor(disks: VmDiskFact[], media: VmMediaFact[] = []): VmStorageAttachment[] {
  const attachments: VmStorageAttachment[] = [];
  for (const disk of disks) {
    attachments.push({
      storage: disk.sourceStorage,
      key: disk.key,
      volid: disk.volid,
      sizeBytes: disk.sizeBytes,
      unused: disk.unused,
      kind: 'disk',
    });
  }
  for (const item of media) {
    if (!item.storage || item.kind === 'host') continue;
    attachments.push({
      storage: item.storage,
      key: item.key,
      volid: item.volid,
      sizeBytes: 0,
      unused: false,
      kind: item.kind,
    });
  }
  return attachments;
}

/** Sorted, unique storage IDs from attachment facts. */
export function storagesFromAttachments(attachments: VmStorageAttachment[]): string[] {
  return [...new Set(attachments.map((item) => item.storage))].sort((a, b) => a.localeCompare(b));
}

/**
 * Storage IDs that hold a VM's disks (including unused disks) and attached media.
 * Host devices are skipped because they are not backed by cluster storage.
 */
export function storagesForVm(fact: {
  disks: VmDiskFact[];
  media?: VmMediaFact[];
}): string[] {
  return storagesFromAttachments(storageAttachmentsFor(fact.disks, fact.media));
}

/**
 * Extract attached cdrom, ISO, cloud-init and host-device volumes.
 * Normal disks are returned by parseQemuDisks. Proxmox refuses host migrations
 * when these volumes are not on shared storage or are bound to the host.
 */
export function parseQemuMedia(config: Record<string, unknown>): VmMediaFact[] {
  const media: VmMediaFact[] = [];
  for (const volume of parseConfigVolumes(config)) {
    if (volume.unused) continue;
    const kind = mediaKindOf(volume);
    if (!kind) continue;
    media.push({
      key: volume.key,
      storage: kind === 'host' ? null : volume.sourceStorage,
      volid: volume.volid,
      kind,
    });
  }
  return media;
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return count === 1 ? singular : pluralForm;
}

function isLiveStatus(status: string): boolean {
  return status === 'running' || status === 'paused';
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
    kind: 'storage',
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

/**
 * Build a host migration plan. A host migration moves VMs to another cluster
 * node without copying disk data, so every disk must be on shared storage that
 * the target node can use.
 */
export function buildHostMigrationPlan(facts: HostPlanFacts, request: HostMigrationRequest): HostMigrationPlan {
  const targetName = request.targetNode;
  const globalBlockers: string[] = [];
  const globalWarnings: string[] = [];
  const vms: HostPlanVm[] = [];
  const vmMemory = new Map<number, number>();

  const nodeByName = new Map(facts.nodes.map((item) => [item.node, item]));
  const targetFact = nodeByName.get(targetName) ?? null;
  const targetMissing = !targetFact || Boolean(targetFact.missing);
  const targetOnline = Boolean(targetFact && !targetFact.missing && targetFact.status === 'online');

  if (targetMissing) {
    globalBlockers.push(`Target node "${targetName}" was not found in the cluster.`);
  } else if (!targetOnline) {
    globalBlockers.push(`Target node "${targetName}" is offline. Pick an online target node.`);
  }

  const targetEntries = facts.storagesByNode[targetName];

  for (const vm of facts.vms) {
    const planVm: HostPlanVm = {
      vmid: vm.vmid,
      name: vm.name,
      node: vm.node,
      status: vm.status,
      type: vm.type,
      template: vm.template,
      action: 'blocked',
      reason: null,
      disks: [],
      totalBytes: 0,
      blockers: [],
    };
    const label = `VM ${vm.vmid} (${vm.name})`;

    if (vm.missing) {
      planVm.blockers.push(`VM ${vm.vmid} was not found in the cluster.`);
      vms.push(planVm);
      continue;
    }

    if (vm.readError) {
      planVm.blockers.push(vm.readError);
      vms.push(planVm);
      continue;
    }

    if (vm.type === 'lxc') {
      planVm.blockers.push(
        `Guest ${vm.vmid} (${vm.name}) is an LXC container. Host migration in this release supports QEMU virtual machines only.`,
      );
      vms.push(planVm);
      continue;
    }

    if (vm.template) {
      planVm.blockers.push(`VM ${vm.vmid} (${vm.name}) is a template. Exclude templates from host migrations.`);
      vms.push(planVm);
      continue;
    }

    const alreadyThere = vm.node === targetName;
    const sourceFact = nodeByName.get(vm.node) ?? null;
    const sourceMissing = !sourceFact || Boolean(sourceFact.missing);
    const sourceOnline = Boolean(sourceFact && !sourceFact.missing && sourceFact.status === 'online');
    const sourceEntries = facts.storagesByNode[vm.node];
    const sourceStorageError = facts.storageErrors?.[vm.node];
    const sourceReadable = Boolean(sourceEntries) && !sourceStorageError;
    const targetStorageError = facts.storageErrors?.[targetName];
    const targetReadable = Boolean(targetEntries) && !targetStorageError;

    planVm.disks = vm.disks.map<HostPlanDisk>((disk) => {
      const sourceEntry = sourceEntries?.find((entry) => entry.storage === disk.sourceStorage) ?? null;
      const shared = sourceOnline && sourceReadable ? (sourceEntry ? sourceEntry.shared : null) : null;
      return {
        key: disk.key,
        sourceStorage: disk.sourceStorage,
        sizeBytes: disk.sizeBytes,
        unused: disk.unused,
        shared,
      };
    });
    planVm.totalBytes = vm.disks.reduce((sum, disk) => sum + disk.sizeBytes, 0);
    vmMemory.set(vm.vmid, vm.maxmem);

    const attachedMedia = vm.media ?? [];

    if (alreadyThere) {
      planVm.action = 'skip';
      planVm.reason = 'Already on target node.';
      vms.push(planVm);
      continue;
    }

    if (vm.lock) {
      planVm.blockers.push(
        `${label} is locked by Proxmox (${vm.lock}). Wait for the lock to clear before migrating.`,
      );
      vms.push(planVm);
      continue;
    }

    const hostDevices = attachedMedia.filter((item) => item.kind === 'host');
    if (hostDevices.length > 0) {
      planVm.blockers.push(
        `${label} has a physical drive or host device attached (${hostDevices.map((item) => item.key).join(', ')}). Host migration cannot move local devices. Detach them first.`,
      );
    }

    if (sourceMissing) {
      planVm.blockers.push(`Source node "${vm.node}" was not found in the cluster.`);
    } else if (!sourceOnline) {
      planVm.blockers.push(`Source node "${vm.node}" is offline. Host migration needs both nodes online.`);
    }

    const addIssue = (map: Map<string, string[]>, storage: string, key: string): void => {
      const list = map.get(storage);
      if (list) list.push(key);
      else map.set(storage, [key]);
    };

    const unknownOnSource = new Map<string, string[]>();
    const localStorages = new Map<string, string[]>();
    const disabledOnSource = new Map<string, string[]>();
    const inactiveOnSource = new Map<string, string[]>();
    const noImagesOnSource = new Map<string, string[]>();
    const missingOnTarget = new Map<string, string[]>();
    const notSharedOnTarget = new Map<string, string[]>();
    const disabledOnTarget = new Map<string, string[]>();
    const inactiveOnTarget = new Map<string, string[]>();
    const noImagesOnTarget = new Map<string, string[]>();

    if (sourceOnline) {
      if (!sourceReadable) {
        planVm.blockers.push(
          `Could not read storage on source node ${vm.node}: ${sourceStorageError ?? 'no storage data'}. Shared-storage checks for this VM cannot run.`,
        );
      } else {
        for (const disk of vm.disks) {
          const sourceEntry = sourceEntries?.find((entry) => entry.storage === disk.sourceStorage);
          if (!sourceEntry) addIssue(unknownOnSource, disk.sourceStorage, disk.key);
          else if (!sourceEntry.shared) addIssue(localStorages, disk.sourceStorage, disk.key);
          else if (!sourceEntry.enabled) addIssue(disabledOnSource, disk.sourceStorage, disk.key);
          else if (!sourceEntry.active) addIssue(inactiveOnSource, disk.sourceStorage, disk.key);
          else if (!sourceEntry.content.includes('images')) addIssue(noImagesOnSource, disk.sourceStorage, disk.key);
        }
        for (const item of attachedMedia) {
          if (item.kind === 'host' || !item.storage) continue;
          const storage = item.storage;
          const spec = MEDIA_SPEC[item.kind];
          const sourceEntry = sourceEntries?.find((entry) => entry.storage === storage);
          if (!sourceEntry) {
            planVm.blockers.push(
              `${label} has ${spec.article} ${spec.noun} on storage "${storage}" (${item.key}), but node ${vm.node} did not report that storage. Dashmox cannot confirm that it is shared.`,
            );
          } else if (!sourceEntry.shared) {
            planVm.blockers.push(
              `${label} has ${spec.article} ${spec.noun} on node-local storage: ${storage} (${item.key}). Host migration needs every disk and attached volume on shared storage.`,
            );
          } else if (!sourceEntry.enabled) {
            planVm.blockers.push(
              `${label}: shared storage "${storage}" for ${spec.noun} ${item.key} is disabled on source node ${vm.node}.`,
            );
          } else if (!sourceEntry.active) {
            planVm.blockers.push(
              `${label}: shared storage "${storage}" for ${spec.noun} ${item.key} is not active on source node ${vm.node}.`,
            );
          } else if (!sourceEntry.content.includes(spec.content)) {
            planVm.blockers.push(
              `${label}: shared storage "${storage}" for ${spec.noun} ${item.key} does not provide ${spec.contentLabel} on source node ${vm.node}.`,
            );
          }
        }
      }
    }

    if (targetOnline) {
      if (!targetReadable) {
        planVm.blockers.push(
          `Could not read storage on target node ${targetName}: ${targetStorageError ?? 'no storage data'}. Shared-storage checks for this VM cannot run.`,
        );
      } else if (sourceReadable) {
        for (const disk of vm.disks) {
          const sourceEntry = sourceEntries?.find((entry) => entry.storage === disk.sourceStorage);
          if (!sourceEntry?.shared) continue;
          const targetEntry = targetEntries?.find((entry) => entry.storage === disk.sourceStorage);
          if (!targetEntry) addIssue(missingOnTarget, disk.sourceStorage, disk.key);
          else if (!targetEntry.shared) addIssue(notSharedOnTarget, disk.sourceStorage, disk.key);
          else if (!targetEntry.enabled) addIssue(disabledOnTarget, disk.sourceStorage, disk.key);
          else if (!targetEntry.active) addIssue(inactiveOnTarget, disk.sourceStorage, disk.key);
          else if (!targetEntry.content.includes('images')) addIssue(noImagesOnTarget, disk.sourceStorage, disk.key);
        }
        for (const item of attachedMedia) {
          if (item.kind === 'host' || !item.storage) continue;
          const storage = item.storage;
          const spec = MEDIA_SPEC[item.kind];
          const sourceEntry = sourceEntries?.find((entry) => entry.storage === storage);
          if (!sourceEntry?.shared) continue;
          const targetEntry = targetEntries?.find((entry) => entry.storage === storage);
          if (!targetEntry) {
            planVm.blockers.push(
              `${label}: shared storage "${storage}" for ${spec.noun} ${item.key} is not configured on target node ${targetName}.`,
            );
          } else if (!targetEntry.shared) {
            planVm.blockers.push(
              `${label}: storage "${storage}" for ${spec.noun} ${item.key} is not marked shared on target node ${targetName}.`,
            );
          } else if (!targetEntry.enabled) {
            planVm.blockers.push(
              `${label}: shared storage "${storage}" for ${spec.noun} ${item.key} is disabled on target node ${targetName}.`,
            );
          } else if (!targetEntry.active) {
            planVm.blockers.push(
              `${label}: shared storage "${storage}" for ${spec.noun} ${item.key} is not active on target node ${targetName}.`,
            );
          } else if (!targetEntry.content.includes(spec.content)) {
            planVm.blockers.push(
              `${label}: shared storage "${storage}" for ${spec.noun} ${item.key} does not provide ${spec.contentLabel} on target node ${targetName}.`,
            );
          }
        }
      }
    }

    for (const [storage, keys] of unknownOnSource) {
      planVm.blockers.push(
        `${label} uses storage "${storage}" (${keys.join(', ')}), but node ${vm.node} did not report that storage. Dashmox cannot confirm that it is shared.`,
      );
    }
    if (localStorages.size > 0) {
      const list = [...localStorages].map(([storage, keys]) => `${storage} (${keys.join(', ')})`).join('; ');
      planVm.blockers.push(
        `${label} has disks on node-local storage: ${list}. Host migration needs every disk on shared storage. Move these disks to shared storage first.`,
      );
    }
    for (const [storage, keys] of disabledOnSource) {
      planVm.blockers.push(
        `${label}: shared storage "${storage}" (${keys.join(', ')}) is disabled on source node ${vm.node}.`,
      );
    }
    for (const [storage, keys] of inactiveOnSource) {
      planVm.blockers.push(
        `${label}: shared storage "${storage}" (${keys.join(', ')}) is not active on source node ${vm.node}.`,
      );
    }
    for (const [storage, keys] of noImagesOnSource) {
      planVm.blockers.push(
        `${label}: shared storage "${storage}" (${keys.join(', ')}) does not accept VM disk images on source node ${vm.node}.`,
      );
    }
    for (const [storage, keys] of missingOnTarget) {
      planVm.blockers.push(
        `${label}: shared storage "${storage}" (${keys.join(', ')}) is not configured on target node ${targetName}.`,
      );
    }
    for (const [storage, keys] of notSharedOnTarget) {
      planVm.blockers.push(
        `${label}: storage "${storage}" (${keys.join(', ')}) is not marked shared on target node ${targetName}.`,
      );
    }
    for (const [storage, keys] of disabledOnTarget) {
      planVm.blockers.push(
        `${label}: shared storage "${storage}" (${keys.join(', ')}) is disabled on target node ${targetName}.`,
      );
    }
    for (const [storage, keys] of inactiveOnTarget) {
      planVm.blockers.push(
        `${label}: shared storage "${storage}" (${keys.join(', ')}) is not active on target node ${targetName}.`,
      );
    }
    for (const [storage, keys] of noImagesOnTarget) {
      planVm.blockers.push(
        `${label}: shared storage "${storage}" (${keys.join(', ')}) does not accept VM disk images on target node ${targetName}.`,
      );
    }

    planVm.action = planVm.blockers.length > 0 ? 'blocked' : 'migrate';
    vms.push(planVm);
  }

  const movableVms = vms.filter((vm) => vm.action === 'migrate');
  const skippedVms = vms.filter((vm) => vm.action === 'skip').length;
  const blockedVms = vms.filter((vm) => vm.action === 'blocked').length;
  const liveVms = movableVms.filter((vm) => isLiveStatus(vm.status)).length;
  const totalDisks = movableVms.reduce((sum, vm) => sum + vm.disks.length, 0);
  const totalBytes = movableVms.reduce((sum, vm) => sum + vm.totalBytes, 0);

  // Live migration copies running VM memory to the target node. Warn when the
  // configured memory of the moving VMs is larger than the target's free memory.
  if (targetOnline && targetFact && targetFact.maxmem > 0 && liveVms > 0) {
    const incomingMemory = movableVms
      .filter((vm) => isLiveStatus(vm.status))
      .reduce((sum, vm) => sum + (vmMemory.get(vm.vmid) ?? 0), 0);
    const freeMemory = Math.max(0, targetFact.maxmem - targetFact.mem);
    if (incomingMemory > freeMemory) {
      globalWarnings.push(
        `Target node ${targetName} has ${formatBytes(freeMemory)} of memory free. The running VMs in this plan have ${formatBytes(incomingMemory)} of configured memory. The node may not fit every live migration. Check free memory on ${targetName} before you start.`,
      );
    }
  }

  if (globalBlockers.length === 0 && blockedVms === 0 && movableVms.length === 0) {
    globalBlockers.push('Nothing to migrate. Every selected VM is already on the target node.');
  }

  const blockers = uniqueStrings([...globalBlockers, ...vms.flatMap((vm) => vm.blockers)]);
  const warnings = uniqueStrings(globalWarnings);

  return {
    kind: 'host',
    request,
    targetNode: targetName,
    movableVms: movableVms.length,
    skippedVms,
    blockedVms,
    liveVms,
    totalDisks,
    totalBytes,
    vms,
    blockers,
    warnings,
    canStart: blockers.length === 0 && movableVms.length > 0,
  };
}
