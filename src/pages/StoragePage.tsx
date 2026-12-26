import { ArrowLeftRight, HardDrive, Info } from 'lucide-react';
import type { Overview } from '../../shared/types';
import { formatBytes, formatPercent, storageTypeLabel } from '../lib/format';
import { Meter, usageTone } from '../components/Meter';
import { SnapshotsPanel } from '../components/SnapshotsPanel';
import type { ToastKind } from '../components/Toasts';

interface StoragePageProps {
  overview: Overview;
  onOpenWizard: () => void;
  onSnapshotsDeleted: () => void;
  notify: (kind: ToastKind, title: string, message?: string) => void;
}

export function StoragePage({ overview, onOpenWizard, onSnapshotsDeleted, notify }: StoragePageProps) {
  const storages = [...overview.storages].sort((a, b) => b.total - a.total);
  const total = storages.reduce((sum, storage) => sum + storage.total, 0);
  const used = storages.reduce((sum, storage) => sum + storage.used, 0);
  const free = storages.reduce((sum, storage) => sum + storage.avail, 0);

  return (
    <div className="page-stack">
      <section className="page-lead">
        <div className="lead-stats">
          <div>
            <strong>{formatBytes(total)}</strong>
            <span>managed</span>
          </div>
          <div>
            <strong>{formatBytes(used)}</strong>
            <span>used</span>
          </div>
          <div>
            <strong>{formatBytes(free)}</strong>
            <span>free</span>
          </div>
        </div>
      </section>

      {storages.length === 0 ? (
        <div className="panel">
          <div className="mini-empty mini-empty--panel mini-empty--big">
            <HardDrive size={24} />
            <strong>No storage reported.</strong>
            <span>Check that the Proxmox token can read storage status on each online node.</span>
          </div>
        </div>
      ) : (
        <div className="storage-grid">
          {storages.map((storage) => {
            const activeNodes = storage.nodes.filter((node) => node.active && node.enabled).length;
            return (
              <article
                key={storage.storage}
                className={`storage-card ${storage.usedFraction >= 0.85 ? 'is-hot' : ''}`}
              >
                <header className="storage-card__head">
                  <span className="storage-card__icon">
                    <HardDrive size={19} />
                  </span>
                  <div className="storage-card__title">
                    <h3>{storage.storage}</h3>
                    <p>
                      {storageTypeLabel(storage.type)} · {activeNodes}/{storage.nodes.length} nodes active
                    </p>
                  </div>
                  <span className={`badge ${storage.shared ? 'badge--accent' : 'badge--muted'}`}>
                    {storage.shared ? 'Shared' : 'Node-local'}
                  </span>
                </header>

                <div className="storage-card__usage">
                  <div className="storage-card__percent">
                    <strong>{formatPercent(storage.usedFraction, 1)}</strong>
                    <span>used</span>
                  </div>
                  <div className="storage-card__figures">
                    <div>
                      <span>Free</span>
                      <b>{formatBytes(storage.avail)}</b>
                    </div>
                    <div>
                      <span>Used</span>
                      <b>{formatBytes(storage.used)}</b>
                    </div>
                    <div>
                      <span>Total</span>
                      <b>{formatBytes(storage.total)}</b>
                    </div>
                  </div>
                </div>

                <Meter
                  value={storage.usedFraction}
                  tone={usageTone(storage.usedFraction)}
                  size="lg"
                  label={`${storage.storage} usage`}
                />

                <div className="storage-card__rows">
                  <div className="storage-card__row">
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
                  <div className="storage-card__row">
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
                  {storage.supportedFormats.length > 0 && (
                    <div className="storage-card__row">
                      <span className="mini-label">Formats</span>
                      <span className="formats-line">{storage.supportedFormats.join(' · ')}</span>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <SnapshotsPanel nodes={overview.nodes} onSnapshotsDeleted={onSnapshotsDeleted} notify={notify} />

      <section className="move-callout">
        <div className="move-callout__copy">
          <h2>Move disks</h2>
          <p>Move the disks of one VM or a saved group to another storage.</p>
        </div>
        <button type="button" className="btn btn--primary" onClick={onOpenWizard}>
          <ArrowLeftRight size={16} />
          New storage move
        </button>
      </section>

      <div className="scope-note">
        <Info size={16} />
        <p>
          <strong>Scope of this proof of concept:</strong> Storage moves send disks to storage that is available on the
          VM’s current node. To move a VM to another node, use a host migration. Host migrations need shared storage on
          every disk and do not copy node-local disks.
        </p>
      </div>
    </div>
  );
}
