import { useId } from 'react';

// Site mark: the Dynched Networks node glyph beside the Proxmox X mark.
// Glyph geometry is traced from https://www.dynched.net/img/dynched_networks.png.
// The Proxmox X uses the paths from the official Proxmox logo (orange side chevrons,
// light top and bottom chevrons for dark surfaces).
const PROXMOX_CHEVRONS = [
  'M 19.35157,0 C 17.87755,0 16.59295,0.26384 15.34571,0.79297 14.13626,1.3221 13.0777,2.0395 12.13282,2.98438 L 35.98243,29.13867 59.79297,2.98438 C 58.84809,2.0395 57.78895,1.3221 56.50391,0.79297 55.33226,0.26384 53.97265,0 52.57422,0 51.10021,0 49.70233,0.30221 48.45508,0.86914 47.17004,1.43607 46.11159,2.26732 45.12891,3.25 L 35.98243,13.37891 26.72266,3.25 C 25.77778,2.26732 24.71932,1.43607 23.39649,0.86914 22.22484,0.30221 20.82558,0 19.35157,0 Z',
  'M 35.98243,33.10742 12.13282,59.30078 c 0.94488,0.90709 2.00344,1.66228 3.21289,2.19141 1.24724,0.52913 2.53321,0.79297 3.93164,0.79297 1.5496,0 2.87189,-0.34001 4.11914,-0.86914 1.32283,-0.60473 2.45551,-1.39818 3.40039,-2.38086 l 9.18555,-10.12891 9.18359,10.12891 c 0.94488,0.98268 2.00402,1.77613 3.28906,2.38086 1.24725,0.52913 2.60733,0.86914 4.11914,0.86914 1.39843,0 2.75804,-0.26384 3.92969,-0.79297 1.28504,-0.52913 2.34418,-1.28432 3.28906,-2.19141 z',
].join(' ');

const PROXMOX_ORANGE = [
  'M 7.86133,7.86133 C 6.34952,7.89913 4.87557,8.20065 3.55274,8.76758 2.19211,9.33451 1.02048,10.12865 0,11.11133 L 18.21875,31.14258 0,51.13672 c 1.02048,1.02047 2.19211,1.81325 3.55274,2.41797 1.32283,0.60472 2.79678,0.86972 4.30859,0.94531 1.6252,-0.0756 3.13869,-0.33921 4.53711,-1.01953 1.39843,-0.64252 2.60648,-1.51331 3.62695,-2.60937 L 33.97852,31.14258 16.02539,11.45117 C 14.92933,10.39291 13.7578,9.52407 12.35938,8.84375 10.96095,8.20123 9.48653,7.89913 7.86133,7.86133 Z',
  'm 56.08985,0 c -1.6252,0.0378 -3.06252,0.3399 -4.46094,0.98242 -1.39843,0.68032 -2.60775,1.54916 -3.66602,2.60742 L 37.94727,31.14258 55.82422,50.8711 c 1.05827,1.09606 2.26759,1.96685 3.66602,2.60937 1.39842,0.68032 2.83574,0.94394 4.46094,1.01953 1.62519,-0.0756 3.02286,-0.34059 4.3457,-0.94531 1.43622,-0.60472 2.53226,-1.3975 3.55273,-2.41797 L 53.66993,31.14258 71.84961,11.11133 C 70.82914,10.12865 69.7331,9.33451 68.29688,8.76758 66.97404,8.20065 65.57637,7.89913 63.95118,7.86133 Z',
].join(' ');

function DynchedGlyph() {
  return (
    <>
      <g fill="none" stroke="#e3e3e3" strokeWidth="12" strokeLinejoin="round">
        <path d="M139.5 28 24 140" />
        <path d="M24 140 78 195.7" />
        <path d="M148 125.5V220l-48 45" />
      </g>
      <g fill="#e3e3e3">
        <circle cx="139.5" cy="28" r="24.5" />
        <circle cx="24" cy="140" r="24.5" />
        <circle cx="100" cy="265" r="24" />
      </g>
      <g fill="none" stroke="#e3e3e3" strokeWidth="9">
        <circle cx="148" cy="114" r="11.5" />
        <circle cx="86" cy="204" r="11.5" />
      </g>
    </>
  );
}

export function LogoMark({ size = 42 }: { size?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const tileGrad = `dm-logo-tile-${uid}`;
  const tileGlow = `dm-logo-glow-${uid}`;
  const tileEdge = `dm-logo-edge-${uid}`;
  const width = Math.round((size * 76) / 48);

  return (
    <svg
      width={width}
      height={size}
      viewBox="0 0 76 48"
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
        <radialGradient id={tileGlow} cx=".78" cy=".68" r=".8">
          <stop offset="0" stopColor="#e57000" stopOpacity=".34" />
          <stop offset="1" stopColor="#e57000" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={tileEdge} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffffff" stopOpacity=".22" />
          <stop offset=".5" stopColor="#ffffff" stopOpacity=".07" />
          <stop offset="1" stopColor="#e57000" stopOpacity=".38" />
        </linearGradient>
      </defs>
      <rect x=".5" y=".5" width="75" height="47" rx="13" fill="#0d1015" />
      <rect x=".5" y=".5" width="75" height="47" rx="13" fill={`url(#${tileGrad})`} />
      <rect x=".5" y=".5" width="75" height="47" rx="13" fill={`url(#${tileGlow})`} />
      <rect x=".5" y=".5" width="75" height="47" rx="13" stroke={`url(#${tileEdge})`} />
      <g transform="translate(8 6) scale(0.1232876712)">
        <DynchedGlyph />
      </g>
      <g transform="translate(35.824 10.724) scale(0.440857)" fillRule="evenodd">
        <path d={PROXMOX_CHEVRONS} fill="#f4f1ea" />
        <path d={PROXMOX_ORANGE} fill="#e57000" />
      </g>
    </svg>
  );
}
