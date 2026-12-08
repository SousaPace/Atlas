/**
 * Readable audit entry: a mechanical one-line summary of each side (top-level fields: plain values
 * as they are, lists as their length) and, one click away, the ORIGINAL record as stored, complete
 * and pretty-printed. The summary never interprets the change; the record is never rewritten.
 */
function summarize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `${value.length} elementos`;
  const parts = Object.entries(value as Record<string, unknown>).map(([k, v]) => {
    if (Array.isArray(v)) return `${k}: ${v.length} elementos`;
    if (v !== null && typeof v === "object") return `${k}: {…}`;
    return `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`;
  });
  return parts.length > 6
    ? `${parts.slice(0, 6).join(" · ")} · +${parts.length - 6} campos`
    : parts.join(" · ");
}

export function AuditDetail({
  before,
  after,
  metadata,
}: {
  before: unknown;
  after: unknown;
  metadata?: Record<string, unknown> | null;
}) {
  const reason = metadata?.reason;
  const hasRecord = before != null || after != null || metadata != null;
  return (
    <div className="flex min-w-0 flex-col gap-0.5 text-xs">
      {before != null && (
        <div className="break-words text-ink-2">
          <span className="font-medium text-ink-3">Antes: </span>
          {summarize(before)}
        </div>
      )}
      {after != null && (
        <div className="break-words text-ink-2">
          <span className="font-medium text-ink-3">Después: </span>
          {summarize(after)}
        </div>
      )}
      {reason != null && (
        <div className="break-words text-ink-2">
          <span className="font-medium text-ink-3">Motivo: </span>
          {String(reason)}
        </div>
      )}
      {hasRecord && (
        <details>
          <summary className="cursor-pointer font-medium text-wait hover:underline">
            Detalle técnico (JSON)
          </summary>
          <pre className="mt-1 max-h-72 overflow-auto rounded-control border border-line bg-surface-2 p-2 font-mono text-[11px] leading-snug whitespace-pre-wrap break-all text-ink-2">
            {JSON.stringify(
              { antes: before ?? null, después: after ?? null, metadata: metadata ?? null },
              null,
              2,
            )}
          </pre>
        </details>
      )}
    </div>
  );
}
