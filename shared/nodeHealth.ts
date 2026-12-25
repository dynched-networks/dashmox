import type { ClusterNodeSettings } from './settings.js';
import type { NodeInfo } from './types.js';

type NodeLike = Pick<NodeInfo, 'node' | 'status'>;

export interface NodeAvailabilitySummary {
  total: number;
  online: number;
  /** Offline nodes whose names are acknowledged for the current cluster. */
  acknowledgedOffline: string[];
  /** Offline nodes that are not acknowledged yet. */
  unacknowledgedOffline: string[];
  /** Nodes whose status is unknown. Acknowledgements do not hide them. */
  unknown: string[];
  /** Nodes that still need attention: unacknowledged offline nodes and nodes with unknown status. */
  needsAttention: string[];
  allOnline: boolean;
  /** True when every node is online or offline and acknowledged. */
  allAccountedFor: boolean;
}

/** An acknowledgement only applies while the node reports offline. */
export function isNodeAcknowledgedOffline(
  node: NodeLike,
  settings: Pick<ClusterNodeSettings, 'acknowledgedOfflineNodes'>,
): boolean {
  return node.status === 'offline' && settings.acknowledgedOfflineNodes.includes(node.node);
}

export function summarizeNodeAvailability(
  nodes: readonly NodeLike[],
  settings: Pick<ClusterNodeSettings, 'acknowledgedOfflineNodes'>,
): NodeAvailabilitySummary {
  const acknowledged = new Set(settings.acknowledgedOfflineNodes);
  let online = 0;
  const acknowledgedOffline: string[] = [];
  const unacknowledgedOffline: string[] = [];
  const unknown: string[] = [];
  for (const node of nodes) {
    if (node.status === 'online') {
      online += 1;
      continue;
    }
    if (node.status === 'offline') {
      if (acknowledged.has(node.node)) acknowledgedOffline.push(node.node);
      else unacknowledgedOffline.push(node.node);
      continue;
    }
    unknown.push(node.node);
  }
  const total = nodes.length;
  return {
    total,
    online,
    acknowledgedOffline,
    unacknowledgedOffline,
    unknown,
    needsAttention: [...unacknowledgedOffline, ...unknown],
    allOnline: total > 0 && online === total,
    allAccountedFor: total > 0 && unacknowledgedOffline.length === 0 && unknown.length === 0,
  };
}
