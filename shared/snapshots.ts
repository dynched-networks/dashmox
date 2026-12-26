import type { SnapshotDeleteFact } from './types.js';

/** Most snapshots that one bulk delete request can remove. */
export const MAX_DELETE_SNAPSHOTS = 200;

/** Short label for the guest that owns a snapshot. */
export function snapshotGuestLabel(fact: Pick<SnapshotDeleteFact, 'vmid' | 'vmName' | 'vmType'>): string {
  const kind = fact.vmType === 'lxc' ? 'Container' : 'VM';
  return `${kind} ${fact.vmid} (${fact.vmName})`;
}

/**
 * Reasons why one snapshot cannot be deleted now. An empty list means the
 * snapshot can be deleted. The server builds the final list from fresh facts.
 */
export function snapshotDeleteBlockers(fact: SnapshotDeleteFact, activeRun = false): string[] {
  if (fact.missingGuest) return [`Guest ${fact.vmid} is not in the cluster.`];
  const guest = snapshotGuestLabel(fact);
  const snap = `Snapshot "${fact.snapshotName}" on ${guest}`;
  if (fact.missingSnapshot) return [`${snap} does not exist.`];
  if (fact.readError) return [`Dashmox could not read the snapshots for ${guest}: ${fact.readError}`];
  const blockers: string[] = [];
  if (!fact.node) blockers.push(`${guest} has no node.`);
  else if (fact.nodeStatus !== 'online') blockers.push(`${guest} is on node ${fact.node}, which is not online.`);
  if (fact.lock) blockers.push(`${guest} is locked (${fact.lock}). Wait for the lock to clear.`);
  if (activeRun) blockers.push(`${guest} is in an active migration. Wait for it to finish.`);
  return blockers;
}
