/** Stable load identifiers. The QR/barcode encodes ONLY the load code, e.g. "LOAD-000001". */

const LOAD_CODE_RE = /^LOAD-(\d{6,})$/;

export function formatLoadCode(sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new Error(`Invalid load sequence: ${sequence}`);
  }
  return `LOAD-${String(sequence).padStart(6, "0")}`;
}

export function isLoadCode(value: string): boolean {
  return LOAD_CODE_RE.test(value);
}

/** Human display including link revision: LOAD-000002, LOAD-000002-m1, ... */
export function displayLoadCode(code: string, revision: number): string {
  return revision > 0 ? `${code}-m${revision}` : code;
}

/**
 * Normalizes raw scanner/manual input into a load code, or null if unrecognizable.
 * Tolerates: surrounding whitespace/control chars, lowercase, missing zero padding,
 * a trailing display revision ("-m1"), bare numbers ("15" → LOAD-000015), and HID
 * keyboard-layout artifacts where '-' arrives as "'" or '/' (common with ES layouts).
 */
export function parseScannedCode(raw: string): string | null {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .toUpperCase();
  if (!cleaned) return null;
  if (/^\d{1,9}$/.test(cleaned))
    return Number(cleaned) >= 1 ? formatLoadCode(Number(cleaned)) : null;
  const m = /^LOAD['\-/_ ]?(\d{1,9})(?:['\-/_ ]?M\d+)?$/.exec(cleaned);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 ? formatLoadCode(n) : null;
}
