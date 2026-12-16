import type { Metadata } from "next";
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { getNews, newsSeenUntil, NEWS_DAYS, type NewsCategory } from "@/application/queries/news";
import { requirePermission } from "@/app/lib/session";
import { prisma } from "@/infrastructure/db/prisma";
import { formatDateTime } from "@/ui/format";
import { cx, EmptyState, PageHeader } from "@/ui/kit";
import { markAllNewsReadAction } from "./actions";

export const metadata: Metadata = { title: "Noticias" };
export const dynamic = "force-dynamic";

const CATEGORY: Record<
  NewsCategory,
  { label: string; plural: string; edge: string; badge: string }
> = {
  ERROR: {
    label: "Error",
    plural: "Errores",
    edge: "border-l-edge-critical",
    badge: "bg-hold-bg text-hold",
  },
  DISCREPANCY: {
    label: "Discrepancia",
    plural: "Discrepancias",
    edge: "border-l-edge-warning",
    badge: "bg-warn-bg text-warn",
  },
  NOTICE: {
    label: "Aviso",
    plural: "Avisos",
    edge: "border-l-edge-info",
    badge: "bg-wait-bg text-wait",
  },
};

/**
 * BR-57: news for ADMIN/SUPERADMIN — every error, discrepancy and alert of the last NEWS_DAYS
 * days, newest first, as notifications. Unread ones (after the user's last "marcar como leído")
 * are highlighted and counted on the tab.
 */
export default async function NewsPage({ searchParams }: PageProps<"/admin/noticias">) {
  const user = await requirePermission("news.view");
  const { c } = await searchParams;
  const filter = (["ERROR", "DISCREPANCY", "NOTICE"] as const).find((x) => x === c) ?? null;
  const now = new Date();
  const [all, seen] = await Promise.all([getNews(prisma, now), newsSeenUntil(prisma, user.userId)]);
  const isNew = (at: string) => !seen || new Date(at) > seen;
  const unread = all.filter((i) => isNew(i.at)).length;
  const shown = filter ? all.filter((i) => i.category === filter) : all;
  const count = (k: NewsCategory) => all.filter((i) => i.category === k).length;

  const chip = (href: string, label: string, active: boolean) => (
    <Link
      href={href}
      className={cx(
        "rounded-control border px-3 py-1 text-sm",
        active
          ? "border-accent bg-selected font-semibold text-brand"
          : "border-line bg-panel text-ink-2 hover:bg-hover",
      )}
    >
      {label}
    </Link>
  );

  return (
    <>
      <PageHeader
        title="Noticias"
        subtitle={`Errores, discrepancias y avisos de los últimos ${NEWS_DAYS} días · ${unread} sin leer`}
        right={
          <form action={markAllNewsReadAction}>
            <button
              type="submit"
              disabled={unread === 0}
              className="h-9 rounded-control border border-line-strong bg-panel px-3 text-sm font-semibold text-brand hover:bg-hover disabled:opacity-50"
            >
              Marcar todo como leído
            </button>
          </form>
        }
      />
      <div className="flex flex-wrap gap-2">
        {chip("/admin/noticias", `Todas (${all.length})`, !filter)}
        {(["ERROR", "DISCREPANCY", "NOTICE"] as const).map((k) =>
          chip(`/admin/noticias?c=${k}`, `${CATEGORY[k].plural} (${count(k)})`, filter === k),
        )}
      </div>
      {shown.length === 0 ? (
        <EmptyState className="rounded-card border border-line bg-panel">
          Sin noticias en los últimos {NEWS_DAYS} días.
        </EmptyState>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {shown.map((i) => {
            const k = CATEGORY[i.category];
            const fresh = isNew(i.at);
            return (
              <li key={i.id}>
                {(() => {
                  const body = (
                    <>
                      <span className={cx("rounded-badge px-1.5 text-xs font-semibold", k.badge)}>
                        {k.label}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p
                          className={cx(
                            "text-sm text-ink",
                            fresh ? "font-semibold" : "font-medium",
                          )}
                        >
                          {i.title}
                          {fresh && (
                            <span className="ml-2 rounded-badge bg-accent px-1.5 text-[11px] font-semibold text-white">
                              Nueva
                            </span>
                          )}
                        </p>
                        <p className="text-sm text-ink-2">{i.detail}</p>
                      </div>
                      <div className="text-right text-xs text-ink-3">
                        {i.loadCode && (
                          <span className="block font-mono font-semibold text-brand">
                            {i.loadCode}
                          </span>
                        )}
                        <span className="tabular block">{formatDateTime(i.at)}</span>
                        {i.by && <span className="block">{i.by}</span>}
                      </div>
                      {i.href && (
                        <ChevronRight
                          size={16}
                          aria-hidden
                          className="shrink-0 self-center text-ink-3"
                        />
                      )}
                    </>
                  );
                  const cls = cx(
                    "flex flex-wrap items-start gap-x-3 gap-y-1 rounded-card border border-l-[3px] border-line px-3 py-2",
                    k.edge,
                    fresh ? "bg-panel shadow-card" : "bg-surface-2/40",
                  );
                  // Clicking a news item opens where it happened.
                  return i.href ? (
                    <Link
                      href={i.href}
                      className={cx(
                        cls,
                        "transition-colors hover:border-accent hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent",
                      )}
                    >
                      {body}
                    </Link>
                  ) : (
                    <div className={cls}>{body}</div>
                  );
                })()}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
