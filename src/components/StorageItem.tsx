import { ChevronDown, HardDrive, Server } from 'lucide-react';
import type { NodeInfo, StorageInfo, VmInfo } from '../../shared/types';
import { formatBytes, formatPercent, pluralize, storageTypeLabel } from '../lib/format';
import { Meter, usageTone } from './Meter';
import { StorageGuests } from './StorageGuests';
import { StorageNodeUsage } from './StorageNodeUsage';

interface StorageItemProps {
  storage: StorageInfo;
  clusterNodes: NodeInfo[];
  guests: VmInfo[];
  open: boolean;
  onToggle: () => void;
}

export function StorageItem({ storage, clusterNodes, guests, open, onToggle }: StorageItemProps) {
  const activeNodes = storage.nodes.filter((node) => node.active && node.enabled).length;
  const nodeCount = storage.shared
    ? storage.nodes.length
    : Math.max(clusterNodes.length, storage.nodes.length);
  const hot = storage.usedFraction >= 0.85;
  const toggleId = `storage-toggle-${storage.storage}`;
  const panelId = `storage-panel-${storage.storage}`;
  const toggleLabel = `${storage.storage}, ${storage.shared ? 'shared' : 'node-local'} storage, ${formatPercent(
    storage.usedFraction,
    1,
  )} used, ${pluralize(guests.length, 'guest')}`;

  return (
    <article className={`storage-item${hot ? ' is-hot' : ''}${open ? ' is-open' : ''}`}>
      <h4 className="storage-item__heading">
        <button
          type="button"
          id={toggleId}
          className="storage-item__toggle"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={toggleLabel}
          onClick={onToggle}
        >
          <span className="storage-item__icon" aria-hidden="true">
            <HardDrive size={19} />
          </span>
          <span className="storage-item__title">
            <span className="storage-item__name-row">
              <span className="storage-item__name">{storage.storage}</span>
              <span className={`badge ${storage.shared ? 'badge--accent' : 'badge--muted'}`}>
                {storage.shared ? 'Shared' : 'Node-local'}
              </span>
            </span>
            <span className="storage-item__meta">
              {storageTypeLabel(storage.type)} · {activeNodes}/{nodeCount} nodes active
            </span>
          </span>
          <span className="storage-item__usage">
            <span className="storage-item__usage-head">
              <span className="storage-item__percent">
                {formatPercent(storage.usedFraction, 1)} <small>used</small>
              </span>
              <span className="storage-item__figures">
                {formatBytes(storage.used)} of {formatBytes(storage.total)} · {formatBytes(storage.avail)} free
              </span>
            </span>
            <span className="storage-item__meter" aria-hidden="true">
              <Meter value={storage.usedFraction} tone={usageTone(storage.usedFraction)} size="md" />
            </span>
          </span>
          <span className="storage-item__guests">
            <Server size={14} aria-hidden="true" />
            <span className="count-badge">{pluralize(guests.length, 'guest')}</span>
          </span>
          <span className="storage-item__chevron" aria-hidden="true">
            <ChevronDown size={18} />
          </span>
        </button>
      </h4>

      <div id={panelId} className="storage-item__body" role="region" aria-labelledby={toggleId} hidden={!open}>
        <div className="storage-item__details">
          <div className="storage-detail-grid">
            <div className="storage-detail">
              <span className="mini-label">Content</span>
              <div className="tag-row">
                {storage.content.length > 0 ? (
                  storage.content.map((item) => (
                    <span key={item} className="tag">
                      {item}
                    </span>
                  ))
                ) : (
                  <span className="muted">None reported</span>
                )}
              </div>
            </div>
            {storage.supportedFormats.length > 0 && (
              <div className="storage-detail">
                <span className="mini-label">Formats</span>
                <span className="formats-line">{storage.supportedFormats.join(' · ')}</span>
              </div>
            )}
            {(storage.shared || storage.nodes.length === 0) && (
              <div className="storage-detail">
                <span className="mini-label">Nodes</span>
                <div className="node-chip-row">
                  {storage.nodes.length > 0 ? (
                    storage.nodes.map((node) => {
                      const state = !node.enabled ? 'disabled' : !node.active ? 'inactive' : 'active';
                      return (
                        <span
                          key={node.node}
                          className={`node-chip ${node.active && node.enabled ? 'is-on' : 'is-off'}`}
                          title={`${node.node}: ${state}`}
                        >
                          <i />
                          {node.node}
                        </span>
                      );
                    })
                  ) : (
                    <span className="muted">Not configured</span>
                  )}
                </div>
              </div>
            )}
          </div>
          {!storage.shared && (storage.nodes.length > 0 || clusterNodes.length > 0) && (
            <StorageNodeUsage storage={storage} clusterNodes={clusterNodes} />
          )}
        </div>
        <StorageGuests storage={storage} guests={guests} />
      </div>
    </article>
  );
}
