/**
 * Stable load identifiers. The QR/barcode encodes ONLY the load code.
 *
 *   LOAD-000001              original load
 *   LOAD-000001-R1           child split off for partial rework (BR-04b); nests: -R1-R2
 *   RETURN-LOAD-000001-R1    customer return of LOAD-000001 (BR-14)
 *
 * The "-m1" suffix shown on screen is only the link revision (BR-02), never part of the code.
 */
const LOAD_CODE_RE = /^(RETURN-)?LOAD-\d{6,}(-R\d+)*$/;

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

/** Prefix under which derived codes are numbered: "<parent>-R" or "RETURN-<original>-R". */
export function reworkChildPrefix(parentCode: string): string {
  return `${parentCode}-R`;
}
export function returnPrefix(originalCode: string): string {
  return `${originalCode.startsWith("RETURN-") ? "" : "RETURN-"}${originalCode}-R`;
}

/** Next derived code given the codes that already exist under the same prefix. */
export function nextDerivedCode(prefix: string, existing: string[]): string {
  const used = existing
    .filter((c) => c.startsWith(prefix))
    .map((c) => /^(\d+)$/.exec(c.slice(prefix.length))?.[1])
    .filter((n): n is string => !!n)
    .map(Number);
  return `${prefix}${Math.max(0, ...used) + 1}`;
}

const SEP = "['\\-/_ ]?"; // HID layouts may turn '-' into ', / or _

/**
 * Scanned part numbers and shop orders, key by key. A scanner set to a US keyboard on a Spanish
 * (Latin America) Windows types the '-' key as an apostrophe: "201-00724-001-M1" arrives as
 * "201'00724'001'M1". No part number or shop order has an apostrophe, so it is always a '-'.
 * Also drops control chars and ZPL ^ ~. Safe on every keystroke (see cleanScannedText).
 */
export function fixScannedText(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f^~]/g, "").replace(/'/g, "-");
}

/**
 * Final value of a scanned part number / shop order: fixScannedText, trimmed, without the
 * trailing '-' some labels add ("201'00724'001'"). No part number or shop order ends in '-'.
 */
export function cleanScannedText(raw: string): string {
  return fixScannedText(raw).trim().replace(/-+$/, "");
}

const SCAN_RE = new RegExp(
  `^(RETURN${SEP})?LOAD${SEP}(\\d{1,9})((?:${SEP}R\\d+)*)(?:${SEP}M\\d+)?$`,
);

/**
 * Normalizes raw scanner/manual input into a load code, or null if unrecognizable.
 * Tolerates whitespace/control chars, lowercase, missing zero padding, bare numbers
 * ("15" → LOAD-000015), HID layout artifacts and a trailing display revision ("-m1").
 */
export function parseScannedCode(raw: string): string | null {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .toUpperCase();
  if (!cleaned) return null;
  if (/^\d{1,9}$/.test(cleaned))
    return Number(cleaned) >= 1 ? formatLoadCode(Number(cleaned)) : null;
  const m = SCAN_RE.exec(cleaned);
  if (!m) return null;
  const n = Number(m[2]);
  if (n < 1) return null;
  const suffix = (m[3] ?? "").replace(new RegExp(`${SEP}R`, "g"), "-R");
  return `${m[1] ? "RETURN-" : ""}${formatLoadCode(n)}${suffix}`;
}
