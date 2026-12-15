/**
 * Atlas configuration is administered in OLYMPUS (owner's decision 2026-12-11, OLY-021).
 * Its address comes from OLYMPUS_URL; unset or not an http(s) URL → null (show text, no link).
 */
export function olympusUrl(): string | null {
  const raw = process.env.OLYMPUS_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}
