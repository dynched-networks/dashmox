import type { NodeInfo, StorageInfo, StorageNodeStatus } from '../../shared/types';
import { formatBytes, formatPercent } from '../lib/format';
import { Meter, usageTone } from './Meter';

interface StorageNodeUsageProps {
  storage: StorageInfo;
  clusterNodes: NodeInfo[];
}

type NodeState = 'active' | 'inactive' | 'disabled';

function nodeState(node: StorageNodeStatus): NodeState {
  if (!node.enabled) return 'disabled';
  if (!node.active) return 'inactive';
  return 'active';
}

export function StorageNodeUsage({ storage, clusterNodes }: StorageNodeUsageProps) {
  const reported = new Map(storage.nodes.map((node) => [node.node, node]));
  const clusterStatus = new Map(clusterNodes.map((node) => [node.node, node.status]));
  const names = [
    ...new Set([...storage.nodes.map((node) => node.node), ...clusterNodes.map((node) => node.node)]),
  ].sort((a, b) => a.localeCompare(b));

  return (
    <div className="storage-nodes">
      <span className="mini-label">By node</span>
      <div className="storage-node-grid">
        {names.map((name) => {
          const node = reported.get(name);
          if (!node) {
            const offline = (clusterStatus.get(name) ?? 'unknown') !== 'online';
            return (
              <div key={name} className="storage-node">
                <div className="storage-node__head">
                  <span
                    className="node-chip is-off"
                    title={`${name}: ${offline ? 'node offline' : 'no storage data'}`}
                  >
                    <i />
                    {name}
                  </span>
                  <span className="tiny-tag">{offline ? 'node offline' : 'not reported'}</span>
                </div>
                <span className="storage-node__off">
                  {offline
                    ? 'Storage is not read while this node is offline.'
                    : 'No storage data was reported for this node.'}
                </span>
              </div>
            );
          }
          const state = nodeState(node);
          const active = state === 'active';
          const hasCapacity = active && node.total > 0;
          return (
            <div key={name} className="storage-node">
              <div className="storage-node__head">
                <span className={`node-chip ${active ? 'is-on' : 'is-off'}`} title={`${name}: ${state}`}>
                  <i />
                  {name}
                </span>
                {hasCapacity ? (
                  <span className="storage-node__pct">{formatPercent(node.usedFraction, 1)} used</span>
                ) : (
                  <span className="tiny-tag">{active ? 'no capacity' : state}</span>
                )}
              </div>
              {hasCapacity ? (
                <>
                  <Meter
                    value={node.usedFraction}
                    tone={usageTone(node.usedFraction)}
                    size="sm"
                    label={`${storage.storage} usage on ${name}`}
                  />
                  <div className="storage-node__figures">
                    <span>
                      Used <b>{formatBytes(node.used)}</b>
                    </span>
                    <span>
                      Free <b>{formatBytes(node.avail)}</b>
                    </span>
                    <span>
                      Total <b>{formatBytes(node.total)}</b>
                    </span>
                  </div>
                </>
              ) : (
                <span className="storage-node__off">
                  {active ? 'No capacity was reported on this node.' : `This storage is ${state} on this node.`}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
