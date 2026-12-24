export function LogoMark({ size = 36 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true" className="logo-mark">
      <rect x="2" y="2" width="36" height="36" rx="11" className="logo-mark__bg" />
      <path
        d="M20 8.4 30.6 14.5v11L20 31.6 9.4 25.5v-11L20 8.4Z"
        className="logo-mark__line"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path d="M20 20 30.6 14.5M20 20 9.4 14.5M20 20v11.6" className="logo-mark__line" strokeWidth="2" strokeLinejoin="round" />
      <circle cx="20" cy="20" r="2.7" className="logo-mark__dot" />
    </svg>
  );
}
