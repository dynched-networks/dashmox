import { ArrowLeftRight, HardDrive, LayoutDashboard, Server } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export type View = 'overview' | 'vms' | 'storage' | 'migrations';

export interface NavItem {
  id: View;
  label: string;
  icon: LucideIcon;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'vms', label: 'Virtual machines', icon: Server },
  { id: 'storage', label: 'Storage', icon: HardDrive },
  { id: 'migrations', label: 'Storage moves', icon: ArrowLeftRight },
];

export const VIEW_TITLES: Record<View, string> = {
  overview: 'Cluster overview',
  vms: 'Virtual machines',
  storage: 'Storage',
  migrations: 'Storage moves',
};

export function viewFromHash(): View {
  const value = window.location.hash.replace(/^#\/?/, '').split(/[?/]/)[0];
  return value === 'vms' || value === 'storage' || value === 'migrations' ? value : 'overview';
}

export function hashForView(view: View): string {
  return `#/${view}`;
}
