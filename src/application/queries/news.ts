import type { PrismaClient } from "@/generated/prisma/client";

/**
 * BR-57 (2026-12-16, owner's decision): "Noticias" for ADMIN/SUPERADMIN — every error,
 * discrepancy and alert, as notifications. Read-only view over what Atlas already records (load
 * events and audit log); the only state of its own is up to when each user has read them.
 */

export type NewsCategory = "ERROR" | "DISCREPANCY" | "NOTICE";

export type NewsItem = {
  id: string;
  category: NewsCategory;
  title: string;
  detail: string;
  /** Load it is about (links to its detail), when there is one. */
  loadCode: string | null;
  by: string | null;
  at: string;
  /** Where it happened: clicking the news opens it (null = nowhere to go). */
  href: string | null;
};

type Payload = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const n = (v: unknown) => Number(v ?? 0).toLocaleString("es-MX");

/** Load events that are news, with how they read. null = this one is not news. */
const EVENT_NEWS: Record<
  string,
  (p: Payload) => { category: NewsCategory; title: string; detail: string } | null
> = {
  LOAD_MISPLACED_REPORTED: (p) => ({
    category: "ERROR",
    title: "Carga fuera de lugar",
    detail: `Debía estar en ${str(p.expectedLabel)}; el Cycle Counter la encontró en ${str(p.reportedLabel)}${p.note ? ` · ${str(p.note)}` : ""}`,
  }),
  HOLD_CREATED: (p) => ({
    category: "ERROR",
    title: "Carga retenida (HOLD)",
    detail: `${str(p.reason)} · en ${str(p.location)}${p.comment ? ` · ${str(p.comment)}` : ""}`,
  }),
  LOAD_DEPLETED: (p) => ({
    category: "ERROR",
    title: "Carga quedó en 0 piezas",
    detail: str(p.reason),
  }),
  QUANTITY_INCREASE_REQUESTED: (p) => ({
    category: "DISCREPANCY",
    title: "Aumento de cantidad por aprobar",
    detail: `${n(p.from)} → ${n(p.proposed)} pzs (+${n(p.delta)})${p.processCode ? ` en ${str(p.processCode)}` : ""} · ${str(p.reason)}`,
  }),
  QUANTITY_ADJUSTED: (p) =>
    p.cause === "DECREASE_BY_CC"
      ? {
          category: "DISCREPANCY",
          title: "Faltan piezas en el conteo",
          detail: `${n(p.from)} → ${n(p.to)} pzs (${n(p.delta)})${p.processCode ? ` en ${str(p.processCode)}` : ""}${p.reason ? ` · ${str(p.reason)}` : ""}`,
        }
      : null,
  SCRAP_RECORDED: (p) => ({
    category: "DISCREPANCY",
    title: "Scrap registrado",
    detail: `${n(p.quantity)} pzs en ${str(p.location)} · ${str(p.reason)}`,
  }),
  VALIDATION_CANCELLED: (p) => ({
    category: "NOTICE",
    title: "No se pudo validar",
    detail: str(p.reason),
  }),
  SHOP_ORDER_PN_DIFFERS: (p) => ({
    category: "NOTICE",
    title: "Conversión de número de parte",
    detail: `SO ${str(p.shopOrderNumber)}: tenía ${(p.otherPartNumbers as string[] | undefined)?.join(", ") ?? ""}; ahora también ${str(p.partNumber)}`,
  }),
  SHIP_STEP_REOPENED: (p) => ({
    category: "NOTICE",
    title: "Caja bajada del camión",
    detail: `${str(p.shipmentNumber)} · ${str(p.reason)}`,
  }),
  RETURN_RECEIVED: (p) => ({
    category: "NOTICE",
    title: "Devolución de cliente",
    detail: `${n(p.quantity)} pzs de ${str(p.shipmentNumber)} · ${str(p.reason)} · nueva carga ${str(p.returnLoadCode)}`,
  }),
  TICKET_PRINTED: (p) =>
    p.reprint
      ? { category: "NOTICE", title: "Ticket reimpreso", detail: str(p.reason) || "Sin motivo" }
      : null,
};

/** Audit-log actions that are news. */
const AUDIT_NEWS: Record<
  string,
  (m: Payload) => {
    category: NewsCategory;
    title: string;
    detail: string;
    loadCode: string | null;
    /** Fixed destination; shipments are resolved by number below. */
    href?: string;
    shipmentNumber?: string;
  }
> = {
  DOCK_WRONG_TRUCK: (m) => ({
    category: "ERROR",
    title: "Caja en el camión equivocado",
    detail: `${str(m.loadCode)} no va en ${str(m.shipmentNumber)}${m.dock ? ` (andén ${str(m.dock)})` : ""}: se rechazó el escaneo`,
    loadCode: m.loadCode ? str(m.loadCode) : null,
    shipmentNumber: m.shipmentNumber ? str(m.shipmentNumber) : undefined,
  }),
  TICKET_PRINT_FAILED: (m) => ({
    category: "ERROR",
    title: "Falló la impresión del ticket",
    detail: `${str(m.printer)}${m.error ? ` · ${str(m.error)}` : ""}`,
    loadCode: m.loadCode ? str(m.loadCode) : null,
  }),
  SYSTEM_JOB_FAILED: (m) => ({
    category: "ERROR",
    title: "Falló un proceso automático",
    detail: `Reprogramación de embarques tarde · ${str(m.error)}`,
    loadCode: null,
    href: "/embarques",
  }),
  TRASH_PASSWORD_FAILED: () => ({
    category: "ERROR",
    title: "Contraseña incorrecta en una acción protegida",
    detail: "Basurero o acomodar carga",
    loadCode: null,
    href: "/admin/basurero",
  }),
  SHIPMENT_RESCHEDULED: (m) => ({
    category: "NOTICE",
    title: "Embarque reprogramado por tarde",
    detail: `${str(m.number)} · andén ${str(m.dock)}`,
    loadCode: null,
    shipmentNumber: m.number ? str(m.number) : undefined,
  }),
};

export const NEWS_DAYS = 30;
const LIMIT = 300;

export async function getNews(db: PrismaClient, now: Date): Promise<NewsItem[]> {
  const since = new Date(now.getTime() - NEWS_DAYS * 24 * 3600_000);
  const [events, audits] = await Promise.all([
    db.loadEvent.findMany({
      where: { type: { in: Object.keys(EVENT_NEWS) }, occurredAt: { gte: since } },
      orderBy: { id: "desc" },
      take: LIMIT * 2,
      select: {
        id: true,
        type: true,
        occurredAt: true,
        actorId: true,
        payload: true,
        load: { select: { code: true } },
      },
    }),
    db.auditLog.findMany({
      where: { action: { in: Object.keys(AUDIT_NEWS) }, createdAt: { gte: since } },
      orderBy: { id: "desc" },
      take: LIMIT,
      select: { id: true, action: true, createdAt: true, actorId: true, metadata: true },
    }),
  ]);
  const loadHref = (code: string | null) => (code ? `/admin/cargas/${code}` : null);
  const ids = [
    ...new Set([...events, ...audits].map((x) => x.actorId).filter((x): x is string => !!x)),
  ];
  const users = await db.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, displayName: true },
  });
  const name = (id: string | null) =>
    id ? (users.find((u) => u.id === id)?.displayName ?? "—") : null;

  const items: NewsItem[] = [];
  for (const e of events) {
    const m = EVENT_NEWS[e.type]?.((e.payload ?? {}) as Payload);
    if (!m) continue;
    const p = (e.payload ?? {}) as Payload;
    // A return opens the NEW load that holds the returned pieces.
    const target =
      e.type === "RETURN_RECEIVED" && p.returnLoadCode ? str(p.returnLoadCode) : e.load.code;
    items.push({
      id: `e${e.id}`,
      ...m,
      loadCode: e.load.code,
      by: name(e.actorId),
      at: e.occurredAt.toISOString(),
      href: loadHref(target),
    });
  }
  const audited = audits.map((a) => ({
    a,
    m: AUDIT_NEWS[a.action]((a.metadata ?? {}) as Payload),
  }));
  const numbers = [
    ...new Set(audited.map(({ m }) => m.shipmentNumber).filter((x): x is string => !!x)),
  ];
  const shipments = numbers.length
    ? await db.shipment.findMany({
        where: { number: { in: numbers } },
        select: { id: true, number: true },
      })
    : [];
  for (const { a, m } of audited) {
    const shipment = shipments.find((x) => x.number === m.shipmentNumber);
    items.push({
      id: `a${a.id}`,
      category: m.category,
      title: m.title,
      detail: m.detail,
      loadCode: m.loadCode,
      by: name(a.actorId) ?? "Sistema",
      at: a.createdAt.toISOString(),
      href: shipment ? `/embarques/${shipment.id}` : (m.href ?? loadHref(m.loadCode)),
    });
  }
  return items.sort((x, y) => y.at.localeCompare(x.at)).slice(0, LIMIT);
}

/** Up to when the user has read the news (null = never: everything in the window is unread). */
export async function newsSeenUntil(db: PrismaClient, userId: string): Promise<Date | null> {
  const row = await db.newsSeen.findUnique({ where: { userId } });
  return row?.seenUntil ?? null;
}

/** Unread news for the badge (same rules as getNews, counted after the user's mark). */
export async function unreadNewsCount(
  db: PrismaClient,
  userId: string,
  now: Date,
): Promise<number> {
  const seen = await newsSeenUntil(db, userId);
  const since = new Date(now.getTime() - NEWS_DAYS * 24 * 3600_000);
  const from = seen && seen > since ? seen : since;
  const items = await getNews(db, now);
  return items.filter((i) => new Date(i.at) > from).length;
}

export async function markNewsRead(db: PrismaClient, userId: string, until: Date) {
  await db.newsSeen.upsert({
    where: { userId },
    create: { userId, seenUntil: until },
    update: { seenUntil: until },
  });
}
