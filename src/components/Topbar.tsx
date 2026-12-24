import { ArrowLeftRight, LogOut, RefreshCw, Settings, SlidersHorizontal } from 'lucide-react';
import type { Overview } from '../../shared/types';
import { formatClock, formatDateTime } from '../lib/format';
import { VIEW_TITLES, type View } from '../lib/nav';

interface TopbarProps {
  view: View;
  overview: Overview;
  syncedAt: string;
  refreshing: boolean;
  onRefresh: () => void;
  onOpenSettings: () => void;
  onOpenCustomize: () => void;
  onOpenWizard: () => void;
  onSignOut: () => void;
}

export function Topbar({
  view,
  overview,
  syncedAt,
  refreshing,
  onRefresh,
  onOpenSettings,
  onOpenCustomize,
  onOpenWizard,
  onSignOut,
}: TopbarProps) {
  const demo = overview.mode === 'demo';
  return (
    <header className="topbar">
      <div className="topbar__title">
        <span className="topbar__eyebrow">
          <span>{demo ? 'Demo sandbox' : 'Live cluster'}</span>
          <span className="sep">/</span>
          <span>{overview.clusterName}</span>
        </span>
        <h1>{VIEW_TITLES[view]}</h1>
      </div>
      <div className="topbar__actions">
        <span className="sync-note" title={`Cluster data read at ${formatDateTime(syncedAt)}`}>
          <span className="sync-note__led" />
          <span>Synced {formatClock(syncedAt)}</span>
        </span>
        <button
          type="button"
          className="icon-btn"
          onClick={onRefresh}
          disabled={refreshing}
          aria-label="Refresh cluster data"
          title="Refresh cluster data"
        >
          <RefreshCw size={17} className={refreshing ? 'spin' : ''} />
        </button>
        <button
          type="button"
          className="icon-btn topbar__settings"
          onClick={onOpenSettings}
          aria-label="Node settings"
          title="Node settings"
        >
          <Settings size={17} />
        </button>
        <button
          type="button"
          className="icon-btn topbar__customize"
          onClick={onOpenCustomize}
          aria-label="Customize appearance"
          title="Customize appearance"
        >
          <SlidersHorizontal size={17} />
        </button>
        <button type="button" className="icon-btn" onClick={onSignOut} aria-label="Sign out" title="Sign out">
          <LogOut size={17} />
        </button>
        <button type="button" className="btn btn--primary topbar__cta" onClick={onOpenWizard}>
          <ArrowLeftRight size={16} />
          <span>New migration</span>
        </button>
      </div>
    </header>
  );
}
