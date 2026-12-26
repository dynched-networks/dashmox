import type { GuestDeleteFact } from './types.js';

/** Most guests that one bulk delete request can remove. */
export const MAX_DELETE_GUESTS = 200;

/** Short label for one guest in delete warnings and blockers. */
export function guestDeleteLabel(fact: Pick<GuestDeleteFact, 'vmid' | 'name' | 'type'>): string {
  const kind = fact.type === 'lxc' ? 'Container' : 'VM';
  return `${kind} ${fact.vmid} (${fact.name})`;
}

/**
 * Reasons why one guest cannot be deleted now. An empty list means the guest
 * can be deleted. The server builds the final list from fresh facts.
 */
export function deleteGuestBlockers(fact: GuestDeleteFact, activeRun = false): string[] {
  if (fact.missing) return [`VM ${fact.vmid} is not in the cluster.`];
  const label = guestDeleteLabel(fact);
  const blockers: string[] = [];
  if (!fact.node) {
    blockers.push(`${label} has no node.`);
  } else if (fact.nodeStatus !== 'online') {
    blockers.push(`${label} is on node ${fact.node}, which is not online.`);
  }
  if (fact.status === 'running') blockers.push(`${label} is running. Stop it first.`);
  else if (fact.status === 'paused') blockers.push(`${label} is paused. Stop it first.`);
  else if (fact.status !== 'stopped') {
    blockers.push(`${label} has an unknown state. Try again when Dashmox can read it.`);
  }
  if (fact.lock) blockers.push(`${label} is locked (${fact.lock}). Wait for the lock to clear.`);
  if (activeRun) blockers.push(`${label} is in an active migration. Wait for it to finish.`);
  return blockers;
}
