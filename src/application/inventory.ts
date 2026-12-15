import { z } from "zod";
import { DomainError } from "@/domain/errors";
import { cleanScannedText, parseScannedCode } from "@/domain/ids";
import {
  INVENTORY_FUNCTIONS,
  assertCampaignAdmin,
  assertTransition,
  locationAccess,
  type Assignment,
  type CampaignStatus,
} from "@/domain/inventory/access";
import {
  linesOfLocation,
  reconcile,
  summarize,
  type Line,
  type RCount,
} from "@/domain/inventory/reconcile";
import type { Actor } from "@/domain/load/snapshot";
import { can, isReadOnlyRole } from "@/domain/permissions";
import { INVENTORY_STATES } from "@/domain/states";
import type { PrismaClient } from "@/generated/prisma/client";
import { withIdempotency } from "@/infrastructure/db/idempotency";
import type { Tx } from "@/infrastructure/db/types";
import { TX_OPTIONS, makeCtx, type Deps } from "./deps";

/**
 * Physical inventory campaigns (Phase 6). Verification only: nothing here changes load
 * quantities (BR-15). Every administrative step and every decision is audited; captures and
 * decisions are immutable in the database.
 */

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new DomainError("INVALID_INPUT", "Datos incompletos o inválidos. Revisa la captura.", {
      issues: r.error.issues,
    });
  }
  return r.data;
}

async function audit(
  tx: Tx,
  actor: Actor,
  action: string,
  entityId: string,
  now: Date,
  metadata: object,
  clientActionId?: string,
) {
  await tx.auditLog.create({
    data: {
      actorId: actor.userId,
      action,
      entityType: "inventory",
      entityId,
      metadata: JSON.parse(JSON.stringify({ role: actor.role, ...metadata })),
      clientActionId: clientActionId ?? null,
      createdAt: now,
    },
  });
}

async function lockCampaign(tx: Tx, campaignId: string) {
  const rows = await tx.$queryRaw<{ id: string; status: CampaignStatus; name: string }[]>`
    SELECT id, status::text AS status, name FROM inventory_campaign WHERE id = ${campaignId}::uuid FOR UPDATE`;
  if (!rows[0]) throw new DomainError("NOT_FOUND", "No existe la campaña de inventario.");
  return rows[0];
}

async function accessFor(db: PrismaClient | Tx, actor: Actor, campaignLocationId: string) {
  const cl = await db.inventoryCampaignLocation.findUnique({
    where: { id: campaignLocationId },
    include: { campaign: true, location: true, assignments: true },
  });
  if (!cl) throw new DomainError("NOT_FOUND", "No existe esa localización en la campaña.");
  const hasCapturesHere =
    (await db.inventoryCount.count({ where: { campaignLocationId, countedById: actor.userId } })) >
    0;
  const access = locationAccess({
    role: actor.role,
    userId: actor.userId,
    status: cl.campaign.status,
    campaignLocationId,
    assignments: cl.assignments.map((a) => ({
      campaignLocationId: a.campaignLocationId,
      userId: a.userId,
      function: a.function,
    })),
    hasCapturesHere,
  });
  return { cl, access };
}

/** Access of the signed-in user to one campaign location (for screens). */
export async function locationAccessFor(
  db: PrismaClient,
  actor: Actor,
  campaignLocationId: string,
) {
  return (await accessFor(db, actor, campaignLocationId)).access;
}

// ───────────────────────── Admin: locations and campaigns ─────────────────────────

export const locationSchema = z.object({
  code: z.string().trim().min(1).max(20),
  name: z.string().trim().min(1).max(120),
  processCodes: z.array(z.string().trim().min(1).max(20)).max(30).default([]),
  inventoryStates: z.array(z.enum(INVENTORY_STATES)).max(4).default([]),
  active: z.boolean().default(true),
});

export async function upsertLocation(deps: Deps, actor: Actor, raw: unknown) {
  assertCampaignAdmin(actor.role);
  const req = parse(locationSchema, raw);
  const ctx = makeCtx(deps);
  return deps.db.$transaction(async (tx) => {
    const before = await tx.inventoryLocation.findUnique({ where: { code: req.code } });
    const loc = await tx.inventoryLocation.upsert({
      where: { code: req.code },
      update: req,
      create: req,
    });
    await audit(
      tx,
      actor,
      before ? "INVENTORY_LOCATION_UPDATED" : "INVENTORY_LOCATION_CREATED",
      loc.id,
      ctx.now,
      { before, after: req },
    );
    return { id: loc.id };
  }, TX_OPTIONS);
}

export async function createCampaign(deps: Deps, actor: Actor, raw: unknown) {
  assertCampaignAdmin(actor.role);
  const req = parse(
    z.object({
      clientActionId: z.uuid(),
      name: z.string().trim().min(3).max(120),
      notes: z.string().trim().max(1000).nullish(),
    }),
    raw,
  );
  const ctx = makeCtx(deps);
  const { result } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "CREATE_CAMPAIGN",
          request: req,
        },
        async () => {
          const c = await tx.inventoryCampaign.create({
            data: {
              name: req.name,
              notes: req.notes ?? null,
              createdById: actor.userId,
              createdAt: ctx.now,
            },
          });
          await audit(
            tx,
            actor,
            "INVENTORY_CAMPAIGN_CREATED",
            c.id,
            ctx.now,
            { name: req.name },
            req.clientActionId,
          );
          return { campaignId: c.id };
        },
      ),
    TX_OPTIONS,
  );
  return result;
}

export async function addCampaignLocation(deps: Deps, actor: Actor, raw: unknown) {
  assertCampaignAdmin(actor.role);
  const req = parse(z.object({ campaignId: z.uuid(), locationId: z.uuid() }), raw);
  const ctx = makeCtx(deps);
  return deps.db.$transaction(async (tx) => {
    const c = await lockCampaign(tx, req.campaignId);
    if (c.status !== "DRAFT")
      throw new DomainError(
        "INVALID_STATE",
        "Las localizaciones se agregan mientras la campaña está en preparación.",
      );
    const exists = await tx.inventoryCampaignLocation.findUnique({
      where: { campaignId_locationId: req },
    });
    if (exists) return { campaignLocationId: exists.id };
    const cl = await tx.inventoryCampaignLocation.create({ data: req });
    await audit(tx, actor, "INVENTORY_LOCATION_ADDED", req.campaignId, ctx.now, req);
    return { campaignLocationId: cl.id };
  }, TX_OPTIONS);
}

export async function removeCampaignLocation(deps: Deps, actor: Actor, raw: unknown) {
  assertCampaignAdmin(actor.role);
  const req = parse(z.object({ campaignLocationId: z.uuid() }), raw);
  const ctx = makeCtx(deps);
  return deps.db.$transaction(async (tx) => {
    const cl = await tx.inventoryCampaignLocation.findUniqueOrThrow({
      where: { id: req.campaignLocationId },
    });
    const c = await lockCampaign(tx, cl.campaignId);
    if (c.status !== "DRAFT")
      throw new DomainError("INVALID_STATE", "Solo se quitan localizaciones en preparación.");
    await tx.inventoryAssignment.deleteMany({ where: { campaignLocationId: cl.id } });
    await tx.inventoryCampaignLocation.delete({ where: { id: cl.id } });
    await audit(tx, actor, "INVENTORY_LOCATION_REMOVED", cl.campaignId, ctx.now, {
      locationId: cl.locationId,
    });
  }, TX_OPTIONS);
}

export const assignSchema = z.object({
  campaignLocationId: z.uuid(),
  userId: z.uuid(),
  function: z.enum(INVENTORY_FUNCTIONS),
});

export async function assignUser(deps: Deps, actor: Actor, raw: unknown) {
  assertCampaignAdmin(actor.role);
  const req = parse(assignSchema, raw);
  const ctx = makeCtx(deps);
  return deps.db.$transaction(async (tx) => {
    const cl = await tx.inventoryCampaignLocation.findUniqueOrThrow({
      where: { id: req.campaignLocationId },
    });
    const c = await lockCampaign(tx, cl.campaignId);
    if (c.status === "CLOSED") throw new DomainError("INVALID_STATE", "La campaña está cerrada.");
    const user = await tx.user.findUnique({ where: { id: req.userId } });
    if (!user?.active) throw new DomainError("INVALID_INPUT", "Usuario inexistente o inactivo.");
    if (isReadOnlyRole(user.role))
      throw new DomainError(
        "INVALID_INPUT",
        `${user.displayName} es Administrador (solo lectura): no puede contar, auditar ni validar.`,
      );
    const a = await tx.inventoryAssignment.upsert({
      where: { campaignLocationId_userId_function: req },
      update: {},
      create: {
        ...req,
        campaignId: cl.campaignId,
        assignedById: actor.userId,
        assignedAt: ctx.now,
      },
    });
    await audit(tx, actor, "INVENTORY_ASSIGNED", cl.campaignId, ctx.now, {
      ...req,
      username: user.username,
    });
    return { assignmentId: a.id };
  }, TX_OPTIONS);
}

export async function unassignUser(deps: Deps, actor: Actor, raw: unknown) {
  assertCampaignAdmin(actor.role);
  const req = parse(z.object({ assignmentId: z.uuid() }), raw);
  const ctx = makeCtx(deps);
  return deps.db.$transaction(async (tx) => {
    const a = await tx.inventoryAssignment.findUniqueOrThrow({ where: { id: req.assignmentId } });
    await lockCampaign(tx, a.campaignId);
    await tx.inventoryAssignment.delete({ where: { id: a.id } });
    await audit(tx, actor, "INVENTORY_UNASSIGNED", a.campaignId, ctx.now, {
      campaignLocationId: a.campaignLocationId,
      userId: a.userId,
      function: a.function,
    });
  }, TX_OPTIONS);
}

/**
 * Forward transition. Entering COUNTING freezes the ATLAS cut-off snapshot of every live load.
 * Entering CLOSED freezes the summary. Loads are never modified.
 */
export async function advanceCampaign(deps: Deps, actor: Actor, raw: unknown) {
  assertCampaignAdmin(actor.role);
  const req = parse(
    z.object({
      clientActionId: z.uuid(),
      campaignId: z.uuid(),
      to: z.enum(["COUNTING", "RECONCILING", "CLOSED"]),
    }),
    raw,
  );
  const ctx = makeCtx(deps);
  const { result } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "ADVANCE_CAMPAIGN",
          request: req,
        },
        async () => {
          const c = await lockCampaign(tx, req.campaignId);
          const locs = await tx.inventoryCampaignLocation.findMany({
            where: { campaignId: c.id },
            include: {
              location: true,
              assignments: true,
              counts: { select: { countedById: true } },
            },
          });
          const assignments: Assignment[] = locs.flatMap((l) =>
            l.assignments.map((a) => ({
              campaignLocationId: a.campaignLocationId,
              userId: a.userId,
              function: a.function,
            })),
          );
          assertTransition({
            from: c.status,
            to: req.to,
            locations: locs.map((l) => ({
              campaignLocationId: l.id,
              code: l.location.code,
              validated: !!l.validatedAt,
              counterIds: l.counts.map((x) => x.countedById),
            })),
            assignments,
          });
          if (req.to === "COUNTING") {
            const inserted = await tx.$executeRaw`
            INSERT INTO inventory_snapshot_line
              (id, campaign_id, load_id, load_code, part_number, quantity, load_version, process_code, inventory_state, unit_price, taken_at)
            SELECT gen_random_uuid(), ${c.id}::uuid, l.id, l.code, p.part_number, l.quantity, l.version,
                   s.process_code_snapshot, l.inventory_state,
                   product_price_at(p.id, ${ctx.now}), ${ctx.now}
              FROM load l
              JOIN product p ON p.id = l.product_id
              LEFT JOIN load_route_step s ON s.id = l.current_step_id
             WHERE l.workflow_state NOT IN ('DEPLETED', 'CLOSED') AND l.inventory_state <> 'OUT'
               AND l.trashed_at IS NULL`;
            await tx.inventoryCampaign.update({
              where: { id: c.id },
              data: {
                status: "COUNTING",
                countingStartedAt: ctx.now,
                countingStartedById: actor.userId,
              },
            });
            await audit(
              tx,
              actor,
              "INVENTORY_COUNTING_STARTED",
              c.id,
              ctx.now,
              { snapshotLines: inserted },
              req.clientActionId,
            );
          } else if (req.to === "RECONCILING") {
            await tx.inventoryCampaign.update({
              where: { id: c.id },
              data: {
                status: "RECONCILING",
                countingClosedAt: ctx.now,
                countingClosedById: actor.userId,
              },
            });
            await audit(
              tx,
              actor,
              "INVENTORY_COUNTING_CLOSED",
              c.id,
              ctx.now,
              {},
              req.clientActionId,
            );
          } else {
            const rec = await buildReconciliation(tx, c.id);
            const summary = {
              total: summarize(rec.lines),
              byLocation: rec.locations.map((l) => ({
                code: l.code,
                name: l.name,
                ...summarize(linesOfLocation(rec.lines, l.campaignLocationId)),
              })),
            };
            await tx.inventoryCampaign.update({
              where: { id: c.id },
              data: {
                status: "CLOSED",
                closedAt: ctx.now,
                closedById: actor.userId,
                summary: JSON.parse(JSON.stringify(summary)),
              },
            });
            await audit(
              tx,
              actor,
              "INVENTORY_CAMPAIGN_CLOSED",
              c.id,
              ctx.now,
              { summary: summary.total },
              req.clientActionId,
            );
          }
          return { status: req.to };
        },
      ),
    TX_OPTIONS,
  );
  return result;
}

// ───────────────────────── Counter: blind capture ─────────────────────────

/** What a counter may see about a scanned ticket: identity only, never quantities. */
export async function identifyForCount(
  db: PrismaClient,
  actor: Actor,
  campaignLocationId: string,
  raw: string,
) {
  const { access } = await accessFor(db, actor, campaignLocationId);
  if (!access.canCount)
    throw new DomainError(
      "FORBIDDEN",
      "No estás asignado como Contador en esta localización o el conteo no está abierto.",
    );
  const code = parseScannedCode(raw);
  const load = code
    ? await db.load.findFirst({
        where: { code, trashedAt: null }, // BR-45: a load in the trash counts as unregistered
        select: { code: true, product: { select: { partNumber: true, description: true } } },
      })
    : null;
  return load
    ? {
        known: true as const,
        code: load.code,
        partNumber: load.product.partNumber,
        description: load.product.description,
      }
    : { known: false as const, code: code ?? raw.trim().toUpperCase() };
}

export const captureSchema = z.object({
  clientActionId: z.uuid(),
  campaignLocationId: z.uuid(),
  code: z.string().trim().min(1).max(60),
  countedQty: z.number().int().min(0).max(1_000_000),
  partNumberNote: z
    .string()
    .trim()
    .max(60)
    .nullish()
    .transform((v) => (v ? cleanScannedText(v) || null : v)),
  notes: z.string().trim().max(500).nullish(),
});

/** Saves a blind capture. The response never includes system quantities or differences. */
export async function captureCount(deps: Deps, actor: Actor, raw: unknown) {
  const req = parse(captureSchema, raw);
  const ctx = makeCtx(deps);
  const { result } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "INVENTORY_CAPTURE",
          request: req,
        },
        async () => {
          const { cl, access } = await accessFor(tx, actor, req.campaignLocationId);
          await lockCampaign(tx, cl.campaignId);
          if (!access.canCount) {
            throw new DomainError(
              "FORBIDDEN",
              "No estás asignado como Contador en esta localización o el conteo no está abierto.",
            );
          }
          const code = parseScannedCode(req.code);
          const load = code
            ? await tx.load.findFirst({
                where: { code, trashedAt: null }, // BR-45: trashed = unregistered
                select: { id: true, code: true, quantity: true, version: true },
              })
            : null;
          if (!load && !req.partNumberNote && !req.notes) {
            throw new DomainError(
              "INVALID_INPUT",
              "Código no registrado en ATLAS: captura el número de parte o una nota para identificar el material.",
            );
          }
          const c = await tx.inventoryCount.create({
            data: {
              campaignId: cl.campaignId,
              campaignLocationId: cl.id,
              loadId: load?.id ?? null,
              scannedCode: load?.code ?? req.code.trim().toUpperCase(),
              partNumberNote: req.partNumberNote ?? null,
              notes: req.notes ?? null,
              countedQty: req.countedQty,
              systemQtyAtCount: load?.quantity ?? null, // stored for audit, never returned
              loadVersionAtCount: load?.version ?? null,
              countedById: actor.userId,
              countedAt: ctx.now,
            },
          });
          return { captureId: c.id, code: c.scannedCode, registered: !!load };
        },
      ),
    TX_OPTIONS,
  );
  return result;
}

export async function voidCount(deps: Deps, actor: Actor, raw: unknown) {
  const req = parse(
    z.object({ captureId: z.uuid(), reason: z.string().trim().min(1).max(300) }),
    raw,
  );
  const ctx = makeCtx(deps);
  return deps.db.$transaction(async (tx) => {
    const c = await tx.inventoryCount.findUniqueOrThrow({ where: { id: req.captureId } });
    await lockCampaign(tx, c.campaignId);
    if (c.countedById !== actor.userId)
      throw new DomainError("FORBIDDEN", "Solo quien hizo la captura puede anularla.");
    if (c.voidedAt) throw new DomainError("INVALID_STATE", "Esa captura ya está anulada.");
    await tx.inventoryCount.update({
      where: { id: c.id },
      data: { voidedAt: ctx.now, voidedById: actor.userId, voidReason: req.reason },
    });
    await audit(tx, actor, "INVENTORY_CAPTURE_VOIDED", c.campaignId, ctx.now, {
      captureId: c.id,
      code: c.scannedCode,
      reason: req.reason,
    });
  }, TX_OPTIONS);
}

/** The counter's own captures in a location: code, what THEY counted, time. No system data. */
export async function myCaptures(db: PrismaClient, actor: Actor, campaignLocationId: string) {
  const rows = await db.inventoryCount.findMany({
    where: { campaignLocationId, countedById: actor.userId },
    orderBy: { countedAt: "desc" },
    select: {
      id: true,
      scannedCode: true,
      countedQty: true,
      countedAt: true,
      voidedAt: true,
      voidReason: true,
      partNumberNote: true,
    },
  });
  return rows.map((r) => ({
    ...r,
    countedAt: r.countedAt.toISOString(),
    voidedAt: r.voidedAt?.toISOString() ?? null,
  }));
}

// ───────────────────────── Reconciliation ─────────────────────────

export async function buildReconciliation(db: PrismaClient | Tx, campaignId: string) {
  const campaign = await db.inventoryCampaign.findUniqueOrThrow({ where: { id: campaignId } });
  const locs = await db.inventoryCampaignLocation.findMany({
    where: { campaignId },
    include: { location: true },
  });
  const snapshot = await db.inventorySnapshotLine.findMany({ where: { campaignId } });
  const counts = await db.inventoryCount.findMany({
    where: { campaignId },
    include: {
      load: { select: { code: true, createdAt: true, product: { select: { partNumber: true } } } },
    },
  });
  const resolutions = await db.inventoryResolution.findMany({ where: { campaignId } });
  const snapIds = new Set(snapshot.map((s) => s.loadId));
  const cutoff = campaign.countingStartedAt;
  const locations = locs.map((l) => ({
    campaignLocationId: l.id,
    code: l.location.code,
    name: l.location.name,
    processCodes: l.location.processCodes,
    inventoryStates: l.location.inventoryStates,
    validatedAt: l.validatedAt,
  }));
  const rcounts: RCount[] = counts.map((c) => ({
    id: c.id,
    campaignLocationId: c.campaignLocationId,
    loadId: c.loadId,
    scannedCode: c.scannedCode,
    loadCode: c.load?.code ?? null,
    partNumber: c.load?.product.partNumber ?? c.partNumberNote,
    countedQty: c.countedQty,
    systemQtyAtCount: c.systemQtyAtCount,
    loadVersionAtCount: c.loadVersionAtCount,
    countedById: c.countedById,
    countedAt: c.countedAt,
    voided: !!c.voidedAt,
    outsideSnapshot:
      c.loadId && !snapIds.has(c.loadId)
        ? cutoff && c.load && c.load.createdAt > cutoff
          ? "CREATED_AFTER_CUTOFF"
          : "INACTIVE"
        : !c.loadId
          ? "UNKNOWN"
          : undefined,
  }));
  const lines = reconcile({
    locations,
    snapshot: snapshot.map((s) => ({
      loadId: s.loadId,
      code: s.loadCode,
      partNumber: s.partNumber,
      quantity: s.quantity,
      loadVersion: s.loadVersion,
      processCode: s.processCode,
      inventoryState: s.inventoryState,
      unitPrice: s.unitPrice === null ? null : Number(s.unitPrice),
    })),
    counts: rcounts,
    resolutions: resolutions.map((r) => ({
      lineKey: r.lineKey,
      campaignLocationId: r.campaignLocationId,
      validCountId: r.validCountId,
      physicalQty: r.physicalQty,
      note: r.note,
      resolvedById: r.resolvedById,
      resolvedAt: r.resolvedAt,
    })),
  });
  return { campaign, locations, lines };
}

export type ReconciliationView = {
  campaign: { id: string; name: string; status: CampaignStatus };
  location: { id: string; code: string; name: string; validatedAt: string | null } | null;
  lines: (Omit<Line, "counts" | "resolution"> & {
    counts: {
      id: string;
      location: string;
      countedQty: number;
      countedBy: string;
      countedAt: string;
    }[];
    resolution: {
      physicalQty: number;
      note: string;
      by: string;
      at: string;
      validCountId: string | null;
    } | null;
  })[];
  summary: ReturnType<typeof summarize>;
  access: { canResolve: boolean; canValidate: boolean };
};

/** System vs physical vs difference. Denied to anyone who counted in that location. */
export async function getReconciliation(
  db: PrismaClient,
  actor: Actor,
  campaignId: string,
  campaignLocationId: string | null,
): Promise<ReconciliationView> {
  let access = { canResolve: false, canValidate: false };
  if (campaignLocationId) {
    const a = await accessFor(db, actor, campaignLocationId);
    if (!a.access.canSeeSystem) {
      throw new DomainError(
        "FORBIDDEN",
        "No puedes ver la conciliación de esta localización (no estás asignado como Auditor/Validador o participaste como Contador).",
      );
    }
    access = { canResolve: a.access.canResolve, canValidate: a.access.canValidate };
  } else if (!can(actor.role, "admin.view")) {
    throw new DomainError(
      "FORBIDDEN",
      "La vista global de conciliación es solo para Administrador.",
    );
  }
  const rec = await buildReconciliation(db, campaignId);
  if (rec.campaign.status === "DRAFT")
    throw new DomainError("INVALID_STATE", "La campaña aún no inicia el conteo.");
  const lines = campaignLocationId ? linesOfLocation(rec.lines, campaignLocationId) : rec.lines;
  const userIds = [
    ...new Set(
      lines.flatMap((l) => [
        ...l.counts.map((c) => c.countedById),
        ...(l.resolution ? [l.resolution.resolvedById] : []),
      ]),
    ),
  ];
  const users = await db.user.findMany({
    where: { id: { in: userIds } },
    select: { id: true, displayName: true },
  });
  const name = (id: string) => users.find((u) => u.id === id)?.displayName ?? "—";
  const locCode = (id: string) =>
    rec.locations.find((l) => l.campaignLocationId === id)?.code ?? "?";
  const loc = campaignLocationId
    ? rec.locations.find((l) => l.campaignLocationId === campaignLocationId)!
    : null;
  return {
    campaign: { id: rec.campaign.id, name: rec.campaign.name, status: rec.campaign.status },
    location: loc
      ? {
          id: loc.campaignLocationId,
          code: loc.code,
          name: loc.name,
          validatedAt: loc.validatedAt?.toISOString() ?? null,
        }
      : null,
    lines: lines.map((l) => ({
      ...l,
      expectedLocationIds: l.expectedLocationIds.map(locCode),
      countedLocationIds: l.countedLocationIds.map(locCode),
      locationIds: l.locationIds.map(locCode),
      counts: l.counts.map((c) => ({
        id: c.id,
        location: locCode(c.campaignLocationId),
        countedQty: c.countedQty,
        countedBy: name(c.countedById),
        countedAt: c.countedAt.toISOString(),
      })),
      resolution: l.resolution
        ? {
            physicalQty: l.resolution.physicalQty,
            note: l.resolution.note,
            by: name(l.resolution.resolvedById),
            at: l.resolution.resolvedAt.toISOString(),
            validCountId: l.resolution.validCountId,
          }
        : null,
    })),
    summary: summarize(lines),
    access,
  };
}

export const resolveSchema = z.object({
  clientActionId: z.uuid(),
  campaignLocationId: z.uuid(),
  lineKey: z.string().regex(/^(load|count):[0-9a-f-]{36}$/),
  validCountId: z.uuid().nullish(),
  physicalQty: z.number().int().min(0).max(1_000_000).nullish(),
  note: z.string().trim().min(1).max(500),
});

/** AUDITOR decision for one line: pick the valid capture or state the physical quantity. */
export async function resolveLine(deps: Deps, actor: Actor, raw: unknown) {
  const req = parse(resolveSchema, raw);
  const ctx = makeCtx(deps);
  const { result } = await deps.db.$transaction(
    (tx) =>
      withIdempotency(
        tx,
        {
          clientActionId: req.clientActionId,
          userId: actor.userId,
          actionType: "INVENTORY_RESOLVE",
          request: req,
        },
        async () => {
          const { cl, access } = await accessFor(tx, actor, req.campaignLocationId);
          await lockCampaign(tx, cl.campaignId);
          if (!access.canResolve) {
            throw new DomainError(
              "FORBIDDEN",
              "Solo un Auditor asignado que no contó en esta localización puede conciliar, y solo durante la conciliación.",
            );
          }
          if (cl.validatedAt)
            throw new DomainError("INVALID_STATE", "La localización ya fue validada.");
          const rec = await buildReconciliation(tx, cl.campaignId);
          const line = linesOfLocation(rec.lines, cl.id).find((l) => l.key === req.lineKey);
          if (!line)
            throw new DomainError("NOT_FOUND", "Esa línea no pertenece a esta localización.");
          let physicalQty = req.physicalQty ?? null;
          if (req.validCountId) {
            const chosen = line.counts.find((c) => c.id === req.validCountId);
            if (!chosen)
              throw new DomainError(
                "INVALID_INPUT",
                "La captura elegida no pertenece a esta línea.",
              );
            physicalQty = chosen.countedQty;
          }
          if (physicalQty === null)
            throw new DomainError(
              "INVALID_INPUT",
              "Elige la captura válida o indica la cantidad física.",
            );
          const r = await tx.inventoryResolution.create({
            data: {
              campaignId: cl.campaignId,
              campaignLocationId: cl.id,
              lineKey: req.lineKey,
              validCountId: req.validCountId ?? null,
              physicalQty,
              note: req.note,
              resolvedById: actor.userId,
              resolvedAt: ctx.now,
            },
          });
          await audit(
            tx,
            actor,
            "INVENTORY_LINE_RESOLVED",
            cl.campaignId,
            ctx.now,
            {
              line: req.lineKey,
              code: line.code,
              systemQty: line.systemQty,
              physicalQty,
              note: req.note,
            },
            req.clientActionId,
          );
          return { resolutionId: r.id };
        },
      ),
    TX_OPTIONS,
  );
  return result;
}

/** VALIDATOR final validation of a location: every line needing review must be reviewed. */
export async function validateLocation(deps: Deps, actor: Actor, raw: unknown) {
  const req = parse(
    z.object({ campaignLocationId: z.uuid(), note: z.string().trim().max(500).nullish() }),
    raw,
  );
  const ctx = makeCtx(deps);
  return deps.db.$transaction(async (tx) => {
    const { cl, access } = await accessFor(tx, actor, req.campaignLocationId);
    await lockCampaign(tx, cl.campaignId);
    if (!access.canValidate) {
      throw new DomainError(
        "FORBIDDEN",
        "Solo un Validador asignado que no contó en esta localización puede validar, y solo durante la conciliación.",
      );
    }
    if (cl.validatedAt) throw new DomainError("INVALID_STATE", "La localización ya fue validada.");
    const rec = await buildReconciliation(tx, cl.campaignId);
    const pending = linesOfLocation(rec.lines, cl.id).filter((l) => l.needsReview && !l.reviewed);
    if (pending.length) {
      throw new DomainError(
        "INVALID_STATE",
        `Faltan ${pending.length} línea(s) por conciliar (Auditor): ${pending
          .slice(0, 5)
          .map((l) => l.code)
          .join(", ")}${pending.length > 5 ? "…" : ""}.`,
      );
    }
    await tx.inventoryCampaignLocation.update({
      where: { id: cl.id },
      data: { validatedAt: ctx.now, validatedById: actor.userId, validationNote: req.note ?? null },
    });
    const s = summarize(linesOfLocation(rec.lines, cl.id));
    await audit(tx, actor, "INVENTORY_LOCATION_VALIDATED", cl.campaignId, ctx.now, {
      location: cl.location.code,
      summary: s,
    });
  }, TX_OPTIONS);
}

// ───────────────────────── Queries ─────────────────────────

/** The inventory work of the signed-in user: per campaign location, their functions and access. */
export async function myInventoryWork(db: PrismaClient, actor: Actor) {
  const assignments = await db.inventoryAssignment.findMany({
    where: {
      userId: actor.userId,
      campaign: { status: { in: ["DRAFT", "COUNTING", "RECONCILING"] } },
    },
    include: { campaign: true, campaignLocation: { include: { location: true } } },
    orderBy: [{ campaign: { createdAt: "desc" } }],
  });
  const byLoc = new Map<
    string,
    {
      campaignId: string;
      campaign: string;
      status: CampaignStatus;
      campaignLocationId: string;
      code: string;
      name: string;
      functions: string[];
      validated: boolean;
    }
  >();
  for (const a of assignments) {
    const cur = byLoc.get(a.campaignLocationId) ?? {
      campaignId: a.campaignId,
      campaign: a.campaign.name,
      status: a.campaign.status,
      campaignLocationId: a.campaignLocationId,
      code: a.campaignLocation.location.code,
      name: a.campaignLocation.location.name,
      functions: [] as string[],
      validated: !!a.campaignLocation.validatedAt,
    };
    cur.functions.push(a.function);
    byLoc.set(a.campaignLocationId, cur);
  }
  const out = [];
  for (const w of byLoc.values()) {
    const { access } = await accessFor(db, actor, w.campaignLocationId);
    out.push({ ...w, access, isCounterOnly: access.participatedAsCounter && !access.canSeeSystem });
  }
  return out;
}

export async function listCampaigns(db: PrismaClient) {
  const rows = await db.inventoryCampaign.findMany({
    orderBy: { createdAt: "desc" },
    include: { _count: { select: { locations: true, counts: true } } },
  });
  return rows.map((c) => ({
    id: c.id,
    name: c.name,
    status: c.status,
    createdAt: c.createdAt.toISOString(),
    closedAt: c.closedAt?.toISOString() ?? null,
    locations: c._count.locations,
    captures: c._count.counts,
    summary: c.summary as {
      total: ReturnType<typeof summarize>;
      byLocation: (ReturnType<typeof summarize> & { code: string; name: string })[];
    } | null,
  }));
}

export async function getCampaignAdmin(db: PrismaClient, campaignId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(campaignId)) return null;
  const c = await db.inventoryCampaign.findUnique({
    where: { id: campaignId },
    include: {
      locations: {
        include: {
          location: true,
          assignments: { include: { user: { select: { displayName: true, username: true } } } },
          _count: { select: { counts: true } },
        },
        orderBy: { location: { code: "asc" } },
      },
      _count: { select: { snapshot: true, counts: true } },
    },
  });
  if (!c) return null;
  const [allLocations, users] = await Promise.all([
    db.inventoryLocation.findMany({ where: { active: true }, orderBy: { code: "asc" } }),
    db.user.findMany({
      where: { active: true },
      orderBy: { displayName: "asc" },
      select: { id: true, displayName: true, role: true },
    }),
  ]);
  let summary: {
    total: ReturnType<typeof summarize>;
    byLocation: Record<string, ReturnType<typeof summarize>>;
  } | null = null;
  if (c.status !== "DRAFT") {
    const rec = await buildReconciliation(db, c.id);
    summary = {
      total: summarize(rec.lines),
      byLocation: Object.fromEntries(
        rec.locations.map((l) => [
          l.campaignLocationId,
          summarize(linesOfLocation(rec.lines, l.campaignLocationId)),
        ]),
      ),
    };
  }
  return {
    id: c.id,
    name: c.name,
    notes: c.notes,
    status: c.status,
    createdAt: c.createdAt.toISOString(),
    countingStartedAt: c.countingStartedAt?.toISOString() ?? null,
    countingClosedAt: c.countingClosedAt?.toISOString() ?? null,
    closedAt: c.closedAt?.toISOString() ?? null,
    snapshotLines: c._count.snapshot,
    captures: c._count.counts,
    locations: c.locations.map((l) => ({
      id: l.id,
      locationId: l.locationId,
      code: l.location.code,
      name: l.location.name,
      scope: [...l.location.processCodes, ...l.location.inventoryStates],
      captures: l._count.counts,
      validatedAt: l.validatedAt?.toISOString() ?? null,
      assignments: l.assignments.map((a) => ({
        id: a.id,
        userId: a.userId,
        name: a.user.displayName,
        function: a.function,
      })),
    })),
    availableLocations: allLocations
      .filter((l) => !c.locations.some((x) => x.locationId === l.id))
      .map((l) => ({ id: l.id, code: l.code, name: l.name })),
    allLocations: allLocations.map((l) => ({
      id: l.id,
      code: l.code,
      name: l.name,
      processCodes: l.processCodes,
      inventoryStates: l.inventoryStates,
    })),
    users,
    summary,
  };
}
