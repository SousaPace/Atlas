import Link from "next/link";
import { btnSecondary, cx } from "./kit";

export const PAGE_SIZE = 20;

export type PageSlice<T> = { page: number; pages: number; total: number; rows: T[] };

/**
 * Cuts a list into pages of `size`. `raw` is the page from the URL (1-based, anything invalid
 * or out of range falls back to the nearest valid page), so a stale link never shows an empty
 * page while there are rows.
 */
export function paginate<T>(items: readonly T[], raw: unknown, size = PAGE_SIZE): PageSlice<T> {
  const total = items.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const n = typeof raw === "string" ? Number.parseInt(raw, 10) : Number.NaN;
  const page = Number.isFinite(n) ? Math.min(Math.max(1, n), pages) : 1;
  return { page, pages, total, rows: items.slice((page - 1) * size, page * size) };
}

/**
 * Footer line of a paginated table: "Página 2 de 6 · 104 cargas" with Anterior / Siguiente as
 * plain links (server-rendered, no JavaScript). `param` is the query parameter that carries the
 * page on `href`; page 1 drops it so the default URL stays clean. Hidden when there is one page.
 */
export function Pager({
  slice,
  href,
  param,
  unit = "cargas",
}: {
  slice: Pick<PageSlice<unknown>, "page" | "pages" | "total">;
  href: string;
  param: string;
  unit?: string;
}) {
  if (slice.pages <= 1) return null;
  const to = (p: number) => (p <= 1 ? href : `${href}?${param}=${p}`);
  const small = cx(btnSecondary, "h-7 px-2 text-xs");
  const disabled = cx(small, "pointer-events-none opacity-40");
  return (
    <nav
      aria-label="Paginación"
      className="flex items-center gap-2 border-t border-line px-3 py-2 text-xs text-ink-3"
    >
      <span className="tabular">
        Página {slice.page} de {slice.pages} · {slice.total} {unit}
      </span>
      <div className="ml-auto flex gap-1">
        {slice.page > 1 ? (
          <Link href={to(slice.page - 1)} className={small} rel="prev">
            ‹ Anterior
          </Link>
        ) : (
          <span className={disabled} aria-disabled="true">
            ‹ Anterior
          </span>
        )}
        {slice.page < slice.pages ? (
          <Link href={to(slice.page + 1)} className={small} rel="next">
            Siguiente ›
          </Link>
        ) : (
          <span className={disabled} aria-disabled="true">
            Siguiente ›
          </span>
        )}
      </div>
    </nav>
  );
}
