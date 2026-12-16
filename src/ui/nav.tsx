"use client";

import {
  Bell,
  ChartNoAxesCombined,
  ClipboardList,
  Boxes,
  Factory,
  LayoutDashboard,
  Link2,
  Menu,
  Trash2,
  Warehouse,
  Ticket,
  Truck,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx, tabItem } from "./kit";

/** Icons by key: the server picks the tabs (permissions), the client draws them. */
const ICONS = {
  admin: LayoutDashboard,
  piso: Factory,
  ticket: Ticket,
  enlace: Link2,
  embarques: Truck,
  devoluciones: Undo2,
  almacen: Warehouse,
  dashboard: LayoutDashboard,
  inventario: Boxes,
  fisico: ClipboardList,
  estadisticas: ChartNoAxesCombined,
  basurero: Trash2,
  noticias: Bell,
} satisfies Record<string, LucideIcon>;

export type NavTab = {
  href: string;
  label: string;
  icon: keyof typeof ICONS;
  /** Path prefixes that make this tab active (default: the href and its subpaths). */
  match?: string[];
  /** Exact match only (the dashboard is /admin, not every /admin/…). */
  exact?: boolean;
  /** Count shown next to the label (e.g. unread news); 0/absent = nothing. */
  badge?: number;
};

function isActive(tab: NavTab, pathname: string, all: NavTab[]): boolean {
  if (tab.exact) return pathname === tab.href;
  const hit = (p: string) => pathname === p || pathname.startsWith(`${p}/`);
  if (!(tab.match ?? [tab.href]).some(hit)) return false;
  // a more specific tab wins (/piso/enlace is Enlazar, not Piso)
  return !all.some(
    (o) =>
      o !== tab && o.href.length > tab.href.length && o.href.startsWith(tab.href) && hit(o.href),
  );
}

/**
 * Main navigation as U-Frame tabs (same geometry as Argos's header): each tab its own open-top U in
 * Argos Blue — left, bottom and right lines, never shared, square corners. The U is 28 px tall; the
 * link around it is 44 px (hit area). Lines are a pseudo-element, so 1 px → 2 px moves nothing, and
 * the label reserves its semibold width, so selecting never shifts the row. Below lg: a menu.
 */
export function UFrameNav({ tabs }: { tabs: NavTab[] }) {
  const pathname = usePathname();
  const current = tabs.find((t) => isActive(t, pathname, tabs));
  return (
    <>
      <nav
        aria-label="Módulos"
        className="mt-[9px] hidden h-11 min-w-0 items-start gap-3 overflow-x-auto px-1 [scrollbar-width:none] lg:flex"
      >
        {tabs.map((t) => {
          const active = t === current;
          const Icon = ICONS[t.icon];
          return (
            <Link
              key={t.href}
              href={t.href}
              aria-current={active ? "page" : undefined}
              className="group flex h-11 shrink-0 items-start pt-2 focus-visible:outline-none!"
            >
              <span
                className={cx(
                  "relative flex h-7 items-center gap-1.5 px-3 pb-px text-sm text-brand transition-colors duration-150 group-focus-visible:outline-2 group-focus-visible:outline-offset-[3px] group-focus-visible:outline-brand motion-reduce:transition-none",
                  "before:pointer-events-none before:absolute before:inset-0 before:border-accent before:content-['']",
                  active
                    ? "bg-uframe-active before:border-x-2 before:border-b-2"
                    : "before:border-x before:border-b group-hover:bg-uframe-hover group-active:bg-selected",
                )}
              >
                <Icon size={16} aria-hidden className="shrink-0" />
                <span className="grid">
                  <span
                    className={cx(
                      "col-start-1 row-start-1",
                      active ? "font-semibold" : "font-medium",
                    )}
                  >
                    {t.label}
                  </span>
                  <span aria-hidden className="invisible col-start-1 row-start-1 font-semibold">
                    {t.label}
                  </span>
                </span>
              </span>
            </Link>
          );
        })}
      </nav>

      {/* below lg: the current module and a menu with all of them (remounted on every page, so it
          is closed after choosing one) */}
      <details key={pathname} className="relative mt-[13px] lg:hidden">
        <summary className="flex h-9 cursor-pointer list-none items-center gap-1.5 rounded-[4px] border border-line-strong px-2.5 text-sm font-semibold text-brand [&::-webkit-details-marker]:hidden">
          <Menu size={16} aria-hidden />
          <span className="max-w-[6.5rem] truncate sm:max-w-[9rem]">
            {current?.label ?? "Módulos"}
          </span>
        </summary>
        <nav
          aria-label="Módulos"
          className="absolute top-full left-0 z-50 mt-2 flex w-56 flex-col border border-b-2 border-line border-b-accent bg-panel py-1 shadow-float"
        >
          {tabs.map((t) => {
            const on = t === current;
            const Icon = ICONS[t.icon];
            return (
              <Link
                key={t.href}
                href={t.href}
                aria-current={on ? "page" : undefined}
                className={cx(
                  "flex h-11 items-center gap-2 border-l-2 px-3 text-sm text-brand focus-visible:-outline-offset-2",
                  on
                    ? "border-accent bg-uframe-active font-semibold"
                    : "border-transparent font-medium hover:bg-uframe-hover",
                )}
              >
                <Icon size={16} aria-hidden />
                {t.label}
              </Link>
            );
          })}
        </nav>
      </details>
    </>
  );
}

/** Contextual navigation (second level): text tabs with a 2 px Argos Blue underline. */
export function ContextNav({ tabs, label }: { tabs: NavTab[]; label: string }) {
  const pathname = usePathname();
  return (
    <nav
      aria-label={label}
      className="flex h-full min-w-0 items-stretch gap-5 overflow-x-auto [scrollbar-width:none]"
    >
      {tabs.map((t) => {
        const active = isActive(t, pathname, tabs);
        const Icon = ICONS[t.icon];
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
            className={cx(tabItem(active), "shrink-0 focus-visible:-outline-offset-2")}
          >
            <Icon size={15} aria-hidden className="shrink-0" />
            {/* reserve the semibold width: selecting never shifts the row */}
            <span className="grid">
              <span className="col-start-1 row-start-1">{t.label}</span>
              <span aria-hidden className="invisible col-start-1 row-start-1 font-semibold">
                {t.label}
              </span>
            </span>
            {!!t.badge && (
              <span
                className="tabular rounded-full bg-hold px-1.5 text-xs leading-5 font-semibold text-white"
                aria-label={`${t.badge} sin leer`}
              >
                {t.badge > 99 ? "99+" : t.badge}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
