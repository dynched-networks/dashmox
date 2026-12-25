export type ThemeName = 'dark' | 'light';
export type Density = 'comfortable' | 'compact';
export type UiScale = 80 | 85 | 90 | 95 | 100;

export const UI_SCALES: UiScale[] = [80, 85, 90, 95, 100];

export interface Prefs {
  theme: ThemeName;
  accent: string;
  density: Density;
  scale: UiScale;
  grid: boolean;
}

export const ACCENT_PRESETS = [
  { id: 'ember', name: 'Ember', color: '#ff6b35', note: 'Warm signal orange' },
  { id: 'volt', name: 'Volt', color: '#c8f24a', note: 'Charged lime' },
  { id: 'ion', name: 'Ion', color: '#4dd8f0', note: 'Cool cyan' },
  { id: 'orchid', name: 'Orchid', color: '#c59bff', note: 'Soft violet' },
] as const;

export const DEFAULT_PREFS: Prefs = {
  theme: 'dark',
  accent: '#ff6b35',
  density: 'comfortable',
  scale: 90,
  grid: true,
};

const STORAGE_KEY = 'dashmox.prefs.v1';
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export function normalizeAccent(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return HEX_COLOR.test(trimmed) ? trimmed.toLowerCase() : null;
}

export function normalizeScale(value: unknown): UiScale | null {
  return typeof value === 'number' && (UI_SCALES as readonly number[]).includes(value) ? (value as UiScale) : null;
}

export function supportsUiScale(): boolean {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('zoom', '0.5');
}

export function loadPrefs(): Prefs {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<Prefs>;
    const accent = normalizeAccent(parsed.accent);
    return {
      theme: parsed.theme === 'light' || parsed.theme === 'dark' ? parsed.theme : DEFAULT_PREFS.theme,
      accent: accent ?? DEFAULT_PREFS.accent,
      density: parsed.density === 'compact' ? 'compact' : 'comfortable',
      scale: normalizeScale(parsed.scale) ?? DEFAULT_PREFS.scale,
      grid: typeof parsed.grid === 'boolean' ? parsed.grid : DEFAULT_PREFS.grid,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function savePrefs(prefs: Prefs): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Storage can be unavailable in private windows. Appearance still applies for this session.
  }
}

export function hexToRgb(hex: string): [number, number, number] {
  const normalized = normalizeAccent(hex) ?? DEFAULT_PREFS.accent;
  return [
    parseInt(normalized.slice(1, 3), 16),
    parseInt(normalized.slice(3, 5), 16),
    parseInt(normalized.slice(5, 7), 16),
  ];
}

/** Pick dark or light text for a solid accent-colored background. */
export function contrastInk(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.6 ? '#0b0d10' : '#ffffff';
}

export function applyPrefs(prefs: Prefs): void {
  const root = document.documentElement;
  const accent = normalizeAccent(prefs.accent) ?? DEFAULT_PREFS.accent;
  const [r, g, b] = hexToRgb(accent);
  const scale = normalizeScale(prefs.scale) ?? DEFAULT_PREFS.scale;
  root.dataset.theme = prefs.theme;
  root.dataset.density = prefs.density;
  root.dataset.scale = String(scale);
  root.style.setProperty('--ui-scale', supportsUiScale() ? String(scale / 100) : '1');
  root.dataset.grid = prefs.grid ? 'on' : 'off';
  root.style.setProperty('--accent', accent);
  root.style.setProperty('--accent-ink', contrastInk(accent));
  root.style.setProperty('--accent-rgb', `${r}, ${g}, ${b}`);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', prefs.theme === 'dark' ? '#0c0d10' : '#f4f1ea');
}
