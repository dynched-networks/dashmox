import { useId } from 'react';

// Site mark: a single X that fuses the Dynched Networks node graph with the Proxmox X.
// Four links meet at an orange relay ring in the middle. The solid corner nodes and the
// hollow relay ring follow the traced Dynched Networks glyph
// (https://www.dynched.net/img/dynched_networks.png); the X silhouette and the light and
// orange pairing follow the official Proxmox mark. Keep geometry and colors in sync with
// public/favicon.svg.
const CORNERS = [
  { x: 17.8, y: 17.8, fill: '#f4f1ea' },
  { x: 46.2, y: 17.8, fill: '#e57000' },
  { x: 17.8, y: 46.2, fill: '#e57000' },
  { x: 46.2, y: 46.2, fill: '#f4f1ea' },
];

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
      <g strokeWidth="3.7" strokeLinecap="round">
        {CORNERS.map((corner) => (
          <path key={`${corner.x}:${corner.y}`} d={`M32 32 ${corner.x} ${corner.y}`} stroke={corner.fill} />
        ))}
      </g>
      <circle cx="32" cy="32" r="5.1" fill="#12151b" stroke="#e57000" strokeWidth="3" />
      {CORNERS.map((corner) => (
        <circle key={`${corner.x}:${corner.y}`} cx={corner.x} cy={corner.y} r="4.5" fill={corner.fill} />
      ))}
    </svg>
  );
}
