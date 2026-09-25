/**
 * Inline SVG icons. Emoji/symbol glyphs (⛔ ⏸ …) render as empty boxes on devices without the
 * right fonts (cheap Android phones, headless Linux), so status icons never rely on fonts.
 */
type P = { className?: string };
const base = "inline-block h-[1em] w-[1em] shrink-0";

export const IconCheck = ({ className = "" }: P) => (
  <svg viewBox="0 0 16 16" aria-hidden className={`${base} ${className}`}>
    <path d="M2 8.5 6 12.5 14 3.5" fill="none" stroke="currentColor" strokeWidth="2.5" />
  </svg>
);
export const IconStop = ({ className = "" }: P) => (
  <svg viewBox="0 0 16 16" aria-hidden className={`${base} ${className}`}>
    <path d="M5 1h6l4 4v6l-4 4H5l-4-4V5z" fill="currentColor" />
    <path d="M4.5 8h7" stroke="#fff" strokeWidth="2.2" />
  </svg>
);
export const IconBlock = ({ className = "" }: P) => (
  <svg viewBox="0 0 16 16" aria-hidden className={`${base} ${className}`}>
    <rect x="2" y="2" width="12" height="12" fill="currentColor" />
  </svg>
);
export const IconPause = ({ className = "" }: P) => (
  <svg viewBox="0 0 16 16" aria-hidden className={`${base} ${className}`}>
    <rect x="3" y="2" width="3.5" height="12" fill="currentColor" />
    <rect x="9.5" y="2" width="3.5" height="12" fill="currentColor" />
  </svg>
);
export const IconRework = ({ className = "" }: P) => (
  <svg viewBox="0 0 16 16" aria-hidden className={`${base} ${className}`}>
    <path d="M13 8a5 5 0 1 1-1.5-3.6" fill="none" stroke="currentColor" strokeWidth="2.2" />
    <path d="M13.5 1.5v4h-4z" fill="currentColor" />
  </svg>
);
export const IconBox = ({ className = "" }: P) => (
  <svg viewBox="0 0 16 16" aria-hidden className={`${base} ${className}`}>
    <rect x="2" y="2" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" />
    <rect x="5" y="5" width="6" height="6" fill="currentColor" />
  </svg>
);
export const IconX = ({ className = "" }: P) => (
  <svg viewBox="0 0 16 16" aria-hidden className={`${base} ${className}`}>
    <path d="M3 3l10 10M13 3 3 13" stroke="currentColor" strokeWidth="2.5" />
  </svg>
);
export const IconEmpty = ({ className = "" }: P) => (
  <svg viewBox="0 0 16 16" aria-hidden className={`${base} ${className}`}>
    <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="2" />
    <path d="M3 13 13 3" stroke="currentColor" strokeWidth="2" />
  </svg>
);
export const IconCamera = ({ className = "" }: P) => (
  <svg viewBox="0 0 16 16" aria-hidden className={`${base} ${className}`}>
    <path d="M1 5h3l1.5-2h5L12 5h3v9H1z" fill="none" stroke="currentColor" strokeWidth="1.8" />
    <circle cx="8" cy="9" r="2.5" fill="currentColor" />
  </svg>
);
