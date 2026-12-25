import { Check, RotateCcw, X } from 'lucide-react';
import { ACCENT_PRESETS, DEFAULT_PREFS, UI_SCALES, normalizeAccent, supportsUiScale, type Prefs, type ThemeName } from '../lib/prefs';
import { Modal } from './Modal';

interface CustomizePanelProps {
  open: boolean;
  prefs: Prefs;
  onChange: (next: Prefs) => void;
  onReset: () => void;
  onClose: () => void;
}

const THEMES: Array<{ id: ThemeName; name: string; note: string }> = [
  { id: 'dark', name: 'Night ops', note: 'Low-glare graphite' },
  { id: 'light', name: 'Daylight', note: 'Warm paper & ink' },
];

export function CustomizePanel({ open, prefs, onChange, onReset, onClose }: CustomizePanelProps) {
  const isPreset = ACCENT_PRESETS.some((preset) => preset.color === prefs.accent);
  const scaleSupported = supportsUiScale();
  return (
    <Modal open={open} onClose={onClose} drawer className="customize" label="Customize dashboard appearance">
      <header className="panel-head">
        <div>
          <span className="eyebrow">Appearance</span>
          <h2>Make it yours</h2>
          <p>Saved in this browser, applied right away.</p>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close customization">
          <X size={18} />
        </button>
      </header>

      <div className="customize__body">
        <section className="customize__section">
          <div className="customize__heading">
            <h3>Canvas</h3>
            <span>Background and surface contrast</span>
          </div>
          <div className="theme-options">
            {THEMES.map((theme) => {
              const active = prefs.theme === theme.id;
              return (
                <button
                  key={theme.id}
                  type="button"
                  className={`theme-option ${active ? 'is-active' : ''}`}
                  onClick={() => onChange({ ...prefs, theme: theme.id })}
                  aria-pressed={active}
                >
                  <span className={`theme-option__preview theme-option__preview--${theme.id}`}>
                    <span className="theme-option__rail" />
                    <span className="theme-option__panel theme-option__panel--a" />
                    <span className="theme-option__panel theme-option__panel--b" />
                    <span className="theme-option__signal" />
                  </span>
                  <span className="theme-option__copy">
                    <strong>{theme.name}</strong>
                    <small>{theme.note}</small>
                  </span>
                  {active && (
                    <span className="theme-option__check">
                      <Check size={13} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </section>

        <section className="customize__section">
          <div className="customize__heading">
            <h3>Signal color</h3>
            <span>Used for actions, charts, and highlights</span>
          </div>
          <div className="accent-grid">
            {ACCENT_PRESETS.map((preset) => {
              const active = prefs.accent === preset.color;
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`accent-tile ${active ? 'is-active' : ''}`}
                  onClick={() => onChange({ ...prefs, accent: preset.color })}
                  aria-pressed={active}
                  title={preset.note}
                >
                  <span className="accent-tile__swatch" style={{ background: preset.color }}>
                    {active && <Check size={14} />}
                  </span>
                  <span className="accent-tile__name">{preset.name}</span>
                </button>
              );
            })}
            <label className={`accent-tile accent-tile--custom ${!isPreset ? 'is-active' : ''}`}>
              <input
                type="color"
                value={prefs.accent}
                onChange={(event) => onChange({ ...prefs, accent: normalizeAccent(event.target.value) ?? prefs.accent })}
                aria-label="Pick a custom accent color"
              />
              <span className="accent-tile__swatch accent-tile__swatch--custom">
                {!isPreset && <Check size={14} />}
              </span>
              <span className="accent-tile__name">Custom</span>
            </label>
          </div>
          <p className="customize__hint">
            Current signal <code>{prefs.accent}</code>
            {!isPreset ? ' · custom' : ''}
          </p>
        </section>

        <section className="customize__section">
          <div className="customize__heading">
            <h3>Density</h3>
            <span>How tightly panels and rows pack</span>
          </div>
          <div className="segmented segmented--wide">
            {(['comfortable', 'compact'] as const).map((density) => (
              <button
                key={density}
                type="button"
                className={prefs.density === density ? 'is-active' : ''}
                onClick={() => onChange({ ...prefs, density })}
                aria-pressed={prefs.density === density}
              >
                {density === 'comfortable' ? 'Comfortable' : 'Compact'}
              </button>
            ))}
          </div>
        </section>

        <section className="customize__section">
          <div className="customize__heading">
            <h3>Scale</h3>
            <span>{scaleSupported ? 'Zoom the whole dashboard in or out' : 'Dashboard scale is not supported in this browser'}</span>
          </div>
          <div className="segmented segmented--wide">
            {UI_SCALES.map((scale) => (
              <button
                key={scale}
                type="button"
                className={prefs.scale === scale ? 'is-active' : ''}
                onClick={() => onChange({ ...prefs, scale })}
                disabled={!scaleSupported}
                aria-pressed={prefs.scale === scale}
                aria-label={`Set dashboard scale to ${scale}%`}
              >
                {scale}%
              </button>
            ))}
          </div>
        </section>

        <section className="customize__section customize__switch-row">
          <div className="customize__heading">
            <h3>Blueprint grid</h3>
            <span>Faint plotting grid behind the panels</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.grid}
            aria-label="Toggle blueprint grid"
            className={`switch ${prefs.grid ? 'is-on' : ''}`}
            onClick={() => onChange({ ...prefs, grid: !prefs.grid })}
          >
            <span />
          </button>
        </section>
      </div>

      <footer className="panel-foot">
        <button type="button" className="btn btn--ghost btn--small" onClick={onReset}>
          <RotateCcw size={14} />
          Reset defaults
        </button>
        <span className="panel-foot__note">Default signal is {DEFAULT_PREFS.accent}</span>
      </footer>
    </Modal>
  );
}
