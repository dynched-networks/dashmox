import { useId } from 'react';

// Site mark: the traced Dynched Networks node glyph in the Proxmox palette.
// Glyph geometry is traced from https://www.dynched.net/img/dynched_networks.png.
// The top and left route (two solid nodes and the small relay ring) is Proxmox orange;
// the right and bottom route (relay ring and bottom node) is Proxmox light.
// The glyph is centred in the square tile at 48 of 64 units high.
// Keep geometry and colors in sync with public/favicon.svg.
const GLYPH_TRANSFORM = 'translate(18.256 7.412) scale(0.16813)';
const ORANGE = '#e57000';
const LIGHT = '#f4f1ea';

export function LogoMark({ size = 42 }: { size?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const tileGrad = `dm-logo-tile-${uid}`;
  const tileGlow = `dm-logo-glow-${uid}`;
  const tileEdge = `dm-logo-edge-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      role="img"
      aria-label="Dashmox: Dynched Networks for Proxmox VE"
      className="logo-mark"
    >
      <defs>
        <linearGradient id={tileGrad} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#1a1e26" />
          <stop offset=".55" stopColor="#0e1117" />
          <stop offset="1" stopColor="#1e1309" />
        </linearGradient>
        <radialGradient id={tileGlow} cx=".75" cy=".68" r=".8">
          <stop offset="0" stopColor="#e57000" stopOpacity=".35" />
          <stop offset="1" stopColor="#e57000" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={tileEdge} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffffff" stopOpacity=".22" />
          <stop offset=".5" stopColor="#ffffff" stopOpacity=".07" />
          <stop offset="1" stopColor="#e57000" stopOpacity=".4" />
        </linearGradient>
      </defs>
      <rect x=".5" y=".5" width="63" height="63" rx="16" fill="#0d1015" />
      <rect x=".5" y=".5" width="63" height="63" rx="16" fill={`url(#${tileGrad})`} />
      <rect x=".5" y=".5" width="63" height="63" rx="16" fill={`url(#${tileGlow})`} />
      <rect x=".5" y=".5" width="63" height="63" rx="16" stroke={`url(#${tileEdge})`} />
      <g transform={GLYPH_TRANSFORM}>
        <g fill="none" strokeWidth="12" strokeLinecap="round" strokeLinejoin="round">
          <path d="M139.5 28 24 140" stroke={ORANGE} />
          <path d="M24 140 78 195.7" stroke={ORANGE} />
          <path d="M148 125.5V220l-48 45" stroke={LIGHT} />
        </g>
        <circle cx="139.5" cy="28" r="24.5" fill={ORANGE} />
        <circle cx="24" cy="140" r="24.5" fill={ORANGE} />
        <circle cx="100" cy="265" r="24" fill={LIGHT} />
        <circle cx="148" cy="114" r="11.5" fill="#12151b" stroke={LIGHT} strokeWidth="9" />
        <circle cx="86" cy="204" r="11.5" fill="#12151b" stroke={ORANGE} strokeWidth="9" />
      </g>
    </svg>
  );
}
