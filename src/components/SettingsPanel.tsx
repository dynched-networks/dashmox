import { X } from 'lucide-react';
import type { NodeInfo } from '../../shared/types';
import type { ClusterNodeSettings } from '../../shared/settings';
import { isNodeAcknowledgedOffline, summarizeNodeAvailability } from '../../shared/nodeHealth';
import { Modal } from './Modal';

interface SettingsPanelProps {
  open: boolean;
  settings: ClusterNodeSettings;
  nodes: NodeInfo[];
  saving: boolean;
  demo: boolean;
  onSetAcknowledged: (node: string, acknowledged: boolean) => void;
  onClose: () => void;
}

export function SettingsPanel({
  open,
  settings,
  nodes,
  saving,
  demo,
  onSetAcknowledged,
  onClose,
}: SettingsPanelProps) {
  const knownNodes = new Set(nodes.map((node) => node.node));
  const staleNames = settings.acknowledgedOfflineNodes.filter((name) => !knownNodes.has(name));
  const summary = summarizeNodeAvailability(nodes, settings);
  const ackedNow = summary.acknowledgedOffline.length;

  return (
    <Modal open={open} onClose={onClose} drawer className="customize node-settings" label="Node settings">
      <header className="panel-head">
        <div>
          <span className="eyebrow">Settings</span>
          <h2>Acknowledge offline nodes</h2>
          <p>Turn off warnings for nodes you stop on purpose, such as nodes you power off to save energy.</p>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close node settings">
          <X size={18} />
        </button>
      </header>

      <div className="customize__body">
        <section className="customize__section">
          <div className="customize__heading">
            <h3>Cluster nodes</h3>
            <span>
              {nodes.length === 0
                ? 'No nodes reported yet.'
                : ackedNow > 0
                  ? `${ackedNow} acknowledged offline now. Switch on the nodes you stop on purpose.`
                  : 'Switch on the nodes you stop on purpose. You can do this before you shut a node down.'}
            </span>
          </div>
          {nodes.length === 0 ? (
            <div className="mini-empty">Dashmox has not read any cluster nodes yet.</div>
          ) : (
            <div className="node-settings__list">
              {nodes.map((node) => {
                const online = node.status === 'online';
                const ackedOffline = isNodeAcknowledgedOffline(node, settings);
                const armed = settings.acknowledgedOfflineNodes.includes(node.node);
                const statusText = online
                  ? armed
                    ? 'Online now · will be acknowledged when offline'
                    : 'Online now'
                  : ackedOffline
                    ? 'Offline now · acknowledged, no warning'
                    : node.status === 'offline'
                      ? 'Offline now · needs attention'
                      : armed
                        ? 'Status unknown · needs attention until it reports offline'
                        : 'Status unknown · needs attention';
                return (
                  <div className={`node-setting ${ackedOffline ? 'is-acked' : ''}`} key={node.node}>
                    <div className="node-setting__id">
                      <span className={`led ${online ? 'is-on' : ackedOffline ? 'is-acked' : 'is-off'}`} />
                      <div>
                        <strong>{node.node}</strong>
                        <span>{statusText}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={armed}
                      aria-label={`Acknowledge ${node.node} when offline`}
                      title={armed ? `Stop acknowledging ${node.node}` : `Acknowledge ${node.node} when offline`}
                      className={`switch ${armed ? 'is-on' : ''}`}
                      onClick={() => onSetAcknowledged(node.node, !armed)}
                      disabled={saving}
                    >
                      <span />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          <p className="customize__hint">
            When Dashmox sees an acknowledged node online again after it was offline, it removes the acknowledgement.
            If the node goes offline again later, it needs attention again. Acknowledgements never hide lost quorum or
            unknown node status. Migration planning still treats acknowledged nodes as offline and does not target them.
          </p>
        </section>

        {staleNames.length > 0 && (
          <section className="customize__section">
            <div className="customize__heading">
              <h3>Saved names not in this cluster</h3>
              <span>Keep these if a node will return, or remove them.</span>
            </div>
            <div className="node-settings__list">
              {staleNames.map((name) => (
                <div className="node-setting" key={name}>
                  <div className="node-setting__id">
                    <div>
                      <strong>{name}</strong>
                      <span>Not reported by the cluster</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn--ghost btn--small"
                    onClick={() => onSetAcknowledged(name, false)}
                    disabled={saving}
                    aria-label={`Remove saved acknowledgement for ${name}`}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>

      <footer className="panel-foot">
        <span className="panel-foot__note">
          {saving
            ? 'Saving…'
            : demo
              ? `Saved for this demo session for cluster ${settings.cluster || 'this cluster'}. Restart resets it.`
              : `Saved on the Dashmox server for cluster ${settings.cluster || 'this cluster'}.`}
        </span>
        <div className="panel-foot__actions">
          <button type="button" className="btn btn--ghost btn--small" onClick={onClose}>
            Close
          </button>
        </div>
      </footer>
    </Modal>
  );
}
