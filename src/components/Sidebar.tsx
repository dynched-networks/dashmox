import { Settings, SlidersHorizontal } from 'lucide-react';
import type { ClusterNodeSettings } from '../../shared/settings';
import { summarizeNodeAvailability } from '../../shared/nodeHealth';
import type { Overview } from '../../shared/types';
import { NAV_ITEMS, type View } from '../lib/nav';
import { LogoMark } from './Logo';

interface SidebarProps {
  view: View;
  overview: Overview;
  settings: ClusterNodeSettings;
  activeRuns: number;
  onNavigate: (view: View) => void;
  onOpenSettings: () => void;
  onOpenCustomize: () => void;
}

export function Sidebar({
  view,
  overview,
  settings,
  activeRuns,
  onNavigate,
  onOpenSettings,
  onOpenCustomize,
}: SidebarProps) {
  const demo = overview.mode === 'demo';
  const availability = summarizeNodeAvailability(overview.nodes, settings);
  const ackedOffline = availability.acknowledgedOffline.length;
  const needsAttention = overview.nodeCount === 0 || overview.quorum === false || availability.needsAttention.length > 0;
  const chipClass = demo ? 'cluster-chip--demo' : needsAttention ? 'cluster-chip--warn' : 'cluster-chip--live';

  return (
    <aside className="sidebar">
      <button type="button" className="brand" onClick={() => onNavigate('overview')} aria-label="Dashmox overview">
        <LogoMark size={42} />
        <span className="brand__text">
          <span className="brand__name">
            dashmox<span>.</span>
          </span>
          <span className="brand__sub brand__sub--cobrand">
            <span>Dynched Networks</span>
            <span>× Proxmox VE</span>
          </span>
        </span>
      </button>

      <div className="sidebar__label">Workspace</div>
      <nav className="nav" aria-label="Main navigation">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = view === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={`nav__item ${active ? 'is-active' : ''}`}
              onClick={() => onNavigate(item.id)}
              aria-current={active ? 'page' : undefined}
            >
              <Icon size={18} strokeWidth={1.8} />
              <span>{item.label}</span>
              {item.id === 'migrations' && activeRuns > 0 && <span className="nav__badge">{activeRuns}</span>}
            </button>
          );
        })}
      </nav>

      <div className="sidebar__spacer" />

      <div className="sidebar__foot">
        <div className={`cluster-chip ${chipClass}`}>
          <div className="cluster-chip__eyebrow">
            <span className="cluster-chip__led" />
            <span>{demo ? 'Demo sandbox' : 'Live cluster'}</span>
          </div>
          <strong>{overview.clusterName}</strong>
          <span className="cluster-chip__meta">
            {overview.onlineNodes}/{overview.nodeCount} nodes online
            {ackedOffline > 0 ? ` · ${ackedOffline} offline as planned` : ''}
            {demo ? ' · simulated' : ''}
          </span>
        </div>
        <button type="button" className="sidebar__customize sidebar__settings" onClick={onOpenSettings}>
          <Settings size={16} />
          <span>Node settings</span>
          <span className="sidebar__customize-hint">Acks</span>
        </button>
        <button type="button" className="sidebar__customize" onClick={onOpenCustomize}>
          <SlidersHorizontal size={16} />
          <span>Customize</span>
          <span className="sidebar__customize-hint">Look &amp; feel</span>
        </button>
      </div>
    </aside>
  );
}
