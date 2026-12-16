import { DomainError } from "@/domain/errors";
import { NON_ACTIVITY_EVENTS, type LoadEvent } from "@/domain/events";
import type { FrozenStep } from "@/domain/load/create";
import type { Actor, LoadSnapshot, StepSnapshot } from "@/domain/load/snapshot";
import type { Prisma } from "@/generated/prisma/client";
import type { Tx } from "./types";

/** Locks the load row for the rest of the transaction. Serializes concurrent commands. */
export async function lockLoadByCode(
  tx: Tx,
  code: string,
): Promise<{ id: string; version: number }> {
  const rows = await tx.$queryRaw<{ id: string; version: number }[]>`
    SELECT id, version FROM load WHERE code = ${code} FOR UPDATE`;
  if (rows.length === 0) {
    throw new DomainError(
      "NOT_FOUND",
      `No existe la carga ${code}. Revisa el ticket o escanea de nuevo.`,
    );
  }
  return rows[0];
}

export async function readLoadSnapshot(tx: Tx, loadId: string): Promise<LoadSnapshot> {
  const load = await tx.load.findUniqueOrThrow({
    where: { id: loadId },
    include: {
      product: { select: { partNumber: true } },
      shopOrder: { select: { number: true } },
      steps: { orderBy: { position: "asc" }, include: { seals: true } },
      holds: { where: { releasedAt: null }, orderBy: { createdAt: "asc" } },
      misplacements: { where: { resolvedAt: null } },
      discrepancies: { where: { status: "PENDING" } },
      reworks: {
        select: { id: true, status: true, startedAt: true, requestedAt: true },
        orderBy: { requestedAt: "asc" },
      },
      returnedAs: {
        select: {
          id: true,
          holdId: true,
          resolution: true,
          originalLoad: {
            select: { steps: { where: { kind: "NORMAL" }, orderBy: { position: "asc" } } },
          },
        },
      },
      _count: { select: { events: { where: { type: "TICKET_PRINTED" } } } },
    },
  });
  // BR-45: any row beyond creation and ticket printing is activity (blocks the trash).
  const activity = await tx.load.findUniqueOrThrow({
    where: { id: loadId },
    select: {
      _count: {
        select: {
          events: { where: { type: { notIn: [...NON_ACTIVITY_EVENTS] } } },
          seals: true,
          holds: true,
          discrepancies: true,
          rcvReviews: true,
          reworks: true,
          reworkChildren: true,
          scraps: true,
          parentLinks: true,
          childLinks: true,
          shipmentItems: true,
          returnsOf: true,
          inventoryCounts: true,
          inventorySnapshots: true,
        },
      },
      returnedAs: { select: { id: true } },
    },
  });

  const steps: StepSnapshot[] = load.steps.map((st) => ({
    id: st.id,
    position: st.position,
    processId: st.processId,
    processCode: st.processCodeSnapshot,
    processName: st.processNameSnapshot,
    // BR-55 (2026-12-16): Quality left the process; flags frozen before are ignored.
    requiresQualitySeal: false,
    kind: st.kind,
    status: st.status,
    arrivedAt: st.arrivedAt,
    completedAt: st.completedAt,
    locationConfirmedAt: st.locationConfirmedAt,
    targetMinutes: st.targetMinutesSnapshot,
    routingSeq: st.routingSeqSnapshot,
    stepClass: st.stepClassSnapshot,
    seals: Object.fromEntries(
      st.seals.map((s) => [s.type, { userId: s.userId, quantity: s.quantity, at: s.createdAt }]),
    ),
  }));

  const d = load.discrepancies[0];
  const active = load.reworks.find((r) => r.status === "IN_PROGRESS");
  const activeLast = active
    ? [...load.steps].reverse().find((st) => st.reworkId === active.id)
    : undefined;
  const ret = load.returnedAs;
  return {
    id: load.id,
    code: load.code,
    revision: load.revision,
    version: load.version,
    productId: load.productId,
    partNumber: load.product.partNumber,
    shopOrderNumber: load.shopOrder.number,
    quantity: load.quantity,
    workflowState: load.workflowState,
    qualityState: load.qualityState,
    inventoryState: load.inventoryState,
    shipmentState: load.shipmentState,
    currentStepId: load.currentStepId,
    steps,
    openHolds: load.holds.map((h) => ({
      id: h.id,
      reason: h.reason,
      comment: h.comment,
      location: h.locationSnapshot,
      createdById: h.createdById,
      createdAt: h.createdAt,
    })),
    pendingDiscrepancy: d
      ? {
          id: d.id,
          previousQty: d.previousQty,
          proposedQty: d.proposedQty,
          reason: d.reason,
          requestedById: d.requestedById,
          requestedAt: d.requestedAt,
        }
      : null,
    activeRework: active && activeLast ? { id: active.id, lastStepId: activeLast.id } : null,
    pendingReturn:
      ret && ret.resolution === "PENDING" && ret.holdId ? { id: ret.id, holdId: ret.holdId } : null,
    printCount: load._count.events,
    openMisplacement: load.misplacements[0]
      ? {
          id: load.misplacements[0].id,
          expectedStepId: load.misplacements[0].expectedStepId,
          expectedLabel: load.misplacements[0].expectedLabel,
          reportedStepId: load.misplacements[0].reportedStepId,
          reportedLabel: load.misplacements[0].reportedLabel,
          reportedById: load.misplacements[0].reportedById,
          reportedAt: load.misplacements[0].reportedAt,
        }
      : null,
    referenceRoute: ret
      ? ret.originalLoad.steps.map((st) => ({
          id: st.id,
          position: st.position,
          processId: st.processId,
          processCode: st.processCodeSnapshot,
          processName: st.processNameSnapshot,
          requiresQualitySeal: false,
          targetMinutes: st.targetMinutesSnapshot,
          routingSeq: st.routingSeqSnapshot,
          stepClass: st.stepClassSnapshot,
          kind: st.kind,
          status: st.status,
          arrivedAt: st.arrivedAt,
          completedAt: st.completedAt,
          seals: {},
        }))
      : null,
    trash:
      load.trashedAt && load.trashedById
        ? { at: load.trashedAt, byId: load.trashedById, reason: load.trashReason ?? "" }
        : null,
    hasActivity: activity.returnedAs !== null || Object.values(activity._count).some((n) => n > 0),
  };
}

function stepIdOf(e: LoadEvent): string | null {
  const p = e.payload as { stepId?: string | null; toStepId?: string; fromStepId?: string };
  return p.stepId ?? p.toStepId ?? p.fromStepId ?? null;
}

function json(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value));
}

function stateSummary(s: LoadSnapshot) {
  return {
    version: s.version,
    partNumber: s.partNumber,
    revision: s.revision,
    quantity: s.quantity,
    workflowState: s.workflowState,
    qualityState: s.qualityState,
    inventoryState: s.inventoryState,
    shipmentState: s.shipmentState,
    currentStepId: s.currentStepId,
    trashedAt: s.trash?.at ?? null,
  };
}

/** Appends events and applies their projection. Must run inside the locking transaction. */
async function appendAndProject(
  tx: Tx,
  loadId: string,
  version: number,
  events: LoadEvent[],
  actor: Actor,
  clientActionId: string | null,
  now: Date,
): Promise<bigint[]> {
  const ids: bigint[] = [];
  for (const e of events) {
    const row = await tx.loadEvent.create({
      data: {
        loadId,
        loadVersion: version,
        type: e.type,
        occurredAt: now,
        actorId: actor.userId,
        actorRole: actor.role, // BR-37: role at the moment of the action
        routeStepId: stepIdOf(e),
        payload: json(e.payload),
        clientActionId,
      },
      select: { id: true },
    });
    await project(tx, loadId, e, row.id, actor, now);
    ids.push(row.id);
  }
  return ids;
}

async function project(
  tx: Tx,
  loadId: string,
  e: LoadEvent,
  eventId: bigint,
  actor: Actor,
  now: Date,
) {
  switch (e.type) {
    case "CYCLE_SEALED":
    case "QUALITY_SEALED":
      await tx.seal.create({
        data: {
          loadId,
          routeStepId: e.payload.stepId,
          type: e.type === "CYCLE_SEALED" ? "CYCLE" : "QUALITY",
          userId: actor.userId,
          quantity: e.payload.quantity,
          eventId,
          createdAt: now,
        },
      });
      return;
    case "PROCESS_COMPLETED":
      await tx.loadRouteStep.update({
        where: { id: e.payload.stepId },
        data: { status: "COMPLETED", completedAt: now },
      });
      return;
    case "PROCESS_MOVED":
      // BR-55: moves are the Cycle Counter confirming the load is at the next step.
      await tx.loadRouteStep.update({
        where: { id: e.payload.toStepId },
        data: { status: "IN_PROCESS", arrivedAt: now, locationConfirmedAt: now },
      });
      return;
    case "LOCATION_CONFIRMED":
      await tx.loadRouteStep.update({
        where: { id: e.payload.stepId },
        data: { locationConfirmedAt: now },
      });
      return;
    case "LOAD_MISPLACED_REPORTED":
      await tx.misplacementReport.create({
        data: {
          id: e.payload.reportId,
          loadId,
          expectedStepId: e.payload.expectedStepId,
          expectedLabel: e.payload.expectedLabel,
          reportedStepId: e.payload.reportedStepId,
          reportedLabel: e.payload.reportedLabel,
          note: e.payload.note,
          reportedById: actor.userId,
          reportedAt: now,
        },
      });
      return;
    case "MISPLACEMENT_DISMISSED":
      await tx.misplacementReport.update({
        where: { id: e.payload.reportId },
        data: {
          resolvedAt: now,
          resolvedById: actor.userId,
          resolution: "DISMISSED",
          resolutionNote: e.payload.note,
        },
      });
      return;
    case "STEP_FILLED_BY_ADMIN":
      await tx.seal.create({
        data: {
          loadId,
          routeStepId: e.payload.stepId,
          type: "CYCLE",
          userId: actor.userId,
          quantity: e.payload.quantity,
          eventId,
          createdAt: now,
        },
      });
      await tx.loadRouteStep.update({
        where: { id: e.payload.stepId },
        data: { status: "COMPLETED", completedAt: now },
      });
      return;
    case "LOAD_RELOCATED":
      if (e.payload.toStepId) {
        const to = await tx.loadRouteStep.findUniqueOrThrow({
          where: { id: e.payload.toStepId },
          select: { arrivedAt: true },
        });
        await tx.loadRouteStep.update({
          where: { id: e.payload.toStepId },
          data: { status: "IN_PROCESS", arrivedAt: to.arrivedAt ?? now, locationConfirmedAt: now },
        });
      }
      if (e.payload.reportId) {
        await tx.misplacementReport.update({
          where: { id: e.payload.reportId },
          data: {
            resolvedAt: now,
            resolvedById: actor.userId,
            resolution: "RELOCATED",
            resolutionNote: e.payload.note,
          },
        });
      }
      return;
    case "QUANTITY_INCREASE_REQUESTED":
      await tx.quantityDiscrepancy.create({
        data: {
          id: e.payload.discrepancyId,
          loadId,
          routeStepId: e.payload.stepId,
          previousQty: e.payload.from,
          proposedQty: e.payload.proposed,
          reason: e.payload.reason,
          requestedById: actor.userId,
          requestedAt: now,
        },
      });
      return;
    case "QUANTITY_ADJUSTED":
      if (e.payload.discrepancyId) {
        await tx.quantityDiscrepancy.update({
          where: { id: e.payload.discrepancyId },
          data: {
            status: "APPROVED",
            resolvedById: actor.userId,
            resolvedAt: now,
            resolutionNote: e.payload.reason,
          },
        });
      }
      return;
    case "QUANTITY_INCREASE_REJECTED":
      await tx.quantityDiscrepancy.update({
        where: { id: e.payload.discrepancyId },
        data: {
          status: "REJECTED",
          resolvedById: actor.userId,
          resolvedAt: now,
          resolutionNote: e.payload.note,
        },
      });
      return;
    case "HOLD_CREATED":
      await tx.hold.create({
        data: {
          id: e.payload.holdId,
          loadId,
          routeStepId: e.payload.stepId,
          locationSnapshot: e.payload.location,
          reason: e.payload.reason,
          reasonId: e.payload.reasonId ?? null,
          comment: e.payload.comment,
          createdById: actor.userId,
          createdAt: now,
        },
      });
      return;
    case "HOLD_RELEASED":
      await tx.hold.update({
        where: { id: e.payload.holdId },
        data: {
          releasedById: actor.userId,
          releasedAt: now,
          releaseComment: e.payload.comment,
          releaseResolution: e.payload.resolution ?? "RELEASED",
        },
      });
      return;
    case "SCRAP_RECORDED":
      await tx.scrapRecord.create({
        data: {
          id: e.payload.scrapId,
          loadId,
          routeStepId: e.payload.stepId,
          holdId: e.payload.holdId,
          quantity: e.payload.quantity,
          reason: e.payload.reason,
          reasonId: e.payload.reasonId ?? null,
          comment: e.payload.comment ?? null,
          location: e.payload.location,
          userId: actor.userId,
          eventId,
          createdAt: now,
        },
      });
      return;
    case "REWORK_STARTED": {
      const p = e.payload;
      await tx.rework.create({
        data: {
          id: p.reworkId,
          loadId,
          parentLoadId: p.parentLoadId ?? null,
          quantity: p.quantity,
          reason: p.reason,
          reasonId: p.reasonId ?? null,
          comment: p.comment ?? null,
          returnToProcessId: p.newSteps[0].processId,
          returnToPosition: p.returnToPosition,
          status: "IN_PROGRESS",
          requestedById: actor.userId,
          authorizedById: actor.userId,
          administrative: p.administrative,
          requestedAt: now,
          startedAt: now,
        },
      });
      if (p.skippedStepIds.length) {
        await tx.loadRouteStep.updateMany({
          where: { id: { in: p.skippedStepIds } },
          data: { status: "SKIPPED" },
        });
      }
      await tx.loadRouteStep.createMany({
        data: p.newSteps.map((n, i) => ({
          id: n.stepId,
          loadId,
          position: n.position,
          processId: n.processId,
          processCodeSnapshot: n.processCode,
          processNameSnapshot: n.processName,
          requiresQualitySeal: n.requiresQualitySeal,
          targetMinutesSnapshot: n.targetMinutes,
          routingSeqSnapshot: n.routingSeq ?? null,
          stepClassSnapshot: n.stepClass ?? "OPERATIONAL",
          kind: "REWORK" as const,
          reworkId: p.reworkId,
          status: i === 0 ? ("IN_PROCESS" as const) : ("PENDING" as const),
          arrivedAt: i === 0 ? now : null,
        })),
      });
      return;
    }
    case "REWORK_COMPLETED":
      await tx.rework.update({
        where: { id: e.payload.reworkId },
        data: { status: "COMPLETED", completedAt: now },
      });
      return;
    case "RETURN_DISPOSITIONED":
      await tx.customerReturn.update({
        where: { id: e.payload.returnId },
        data: {
          resolution: e.payload.resolution,
          resolutionNote: e.payload.note,
          resolvedById: actor.userId,
          resolvedAt: now,
        },
      });
      return;
    case "RCV_APPROVED":
      await tx.rcvReview.create({
        data: {
          id: e.payload.rcvReviewId,
          loadId,
          userId: actor.userId,
          decision: "APPROVED",
          comment: e.payload.comment,
          eventId,
          createdAt: now,
        },
      });
      return;
    case "RCV_REJECTED":
      await tx.rcvReview.create({
        data: {
          id: e.payload.rcvReviewId,
          loadId,
          userId: actor.userId,
          decision: "REJECTED",
          reason: e.payload.reason,
          reasonId: e.payload.reasonId ?? null,
          comment: e.payload.comment ?? null,
          eventId,
          createdAt: now,
        },
      });
      return;
    case "SHIP_STEP_COMPLETED":
      await tx.loadRouteStep.updateMany({
        where: { id: { in: e.payload.stepIds } },
        // No arrivedAt: SHIP is not a production step (process times, BR-35 compliance).
        data: { status: "COMPLETED", completedAt: now },
      });
      return;
    case "SHIP_STEP_REOPENED":
      await tx.loadRouteStep.updateMany({
        where: { id: { in: e.payload.stepIds } },
        data: { status: "PENDING", arrivedAt: null, completedAt: null },
      });
      return;
    case "LOAD_CREATED":
    case "SHOP_ORDER_PN_DIFFERS":
    case "LOAD_DEPLETED":
    case "PN_CORRECTED": // product id written with the load row
    case "REWORK_SPLIT": // child load + lineage written by the use case
    case "LOAD_SPLIT_CREATED":
    case "LOAD_LINKED": // lineage written by the use case
    case "SHIPMENT_COMPLETED": // shipment rows written by the use case
    case "RETURN_RECEIVED": // customer_return written by the use case
    case "RETURN_LOAD_CREATED":
    case "TICKET_PRINTED":
    case "VALIDATION_CANCELLED":
    case "PRE_WAREHOUSE_ENTERED":
    case "WAREHOUSE_ENTERED":
    case "LOAD_CONVERTED": // variant loads + lineage written by the use case
    case "LOAD_CONVERSION_CREATED": // steps written with the new load
    case "LOAD_TRASHED": // trash columns written with the load row
    case "LOAD_RESTORED":
      return;
  }
}

/** Persists a decided command: events, child-table projection, load row (optimistic), audit. */
export async function persistDecision(
  tx: Tx,
  input: {
    before: LoadSnapshot;
    after: LoadSnapshot;
    events: LoadEvent[];
    actor: Actor;
    action: string;
    clientActionId: string;
    now: Date;
  },
) {
  const { before, after, events, actor, now } = input;
  const eventIds = await appendAndProject(
    tx,
    before.id,
    after.version,
    events,
    actor,
    input.clientActionId,
    now,
  );

  // Optimistic guard on top of the row lock: never overwrite a version we did not read.
  const updated = await tx.load.updateMany({
    where: { id: before.id, version: before.version },
    data: {
      quantity: after.quantity,
      workflowState: after.workflowState,
      qualityState: after.qualityState,
      inventoryState: after.inventoryState,
      shipmentState: after.shipmentState,
      currentStepId: after.currentStepId,
      revision: after.revision,
      productId: after.productId,
      version: after.version,
      trashedAt: after.trash?.at ?? null,
      trashedById: after.trash?.byId ?? null,
      trashReason: after.trash?.reason ?? null,
    },
  });
  if (updated.count !== 1) {
    throw new DomainError(
      "STALE_STATE",
      `La carga ${before.code} cambió mientras se procesaba. Intenta de nuevo.`,
    );
  }

  await tx.auditLog.create({
    data: {
      actorId: actor.userId,
      action: input.action,
      entityType: "load",
      entityId: before.id,
      before: json(stateSummary(before)),
      after: json(stateSummary(after)),
      metadata: json({
        code: before.code,
        events: events.map((e) => e.type),
        role: actor.role,
        // Print audit carries PRINT/REPRINT and the mandatory reprint reason (BR-27).
        ...(events[0]?.type === "TICKET_PRINTED" ? { print: events[0].payload } : {}),
      }),
      clientActionId: input.clientActionId,
      createdAt: now,
    },
  });
  return eventIds;
}

/** Inserts a brand-new load with its frozen route and creation events. */
export async function insertNewLoad(
  tx: Tx,
  input: {
    state: LoadSnapshot;
    frozenSteps: FrozenStep[];
    events: LoadEvent[];
    productId: string;
    shopOrderId: string;
    routeVersionId: string;
    actor: Actor;
    clientActionId: string;
    now: Date;
    /** Audit action (default CREATE_LOAD) and extra audit metadata. */
    action?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<bigint[]> {
  const { state, actor, now } = input;
  await tx.load.create({
    data: {
      id: state.id,
      code: state.code,
      shopOrderId: input.shopOrderId,
      productId: input.productId,
      routeVersionId: input.routeVersionId,
      quantity: state.quantity,
      workflowState: state.workflowState,
      qualityState: state.qualityState,
      inventoryState: state.inventoryState,
      shipmentState: state.shipmentState,
      version: state.version,
      createdById: actor.userId,
      createdAt: now,
    },
  });
  await tx.loadRouteStep.createMany({
    data: input.frozenSteps.map((st) => ({
      id: st.id,
      loadId: state.id,
      position: st.position,
      processId: st.processId,
      processCodeSnapshot: st.processCode,
      processNameSnapshot: st.processName,
      requiresQualitySeal: st.requiresQualitySeal,
      targetMinutesSnapshot: st.targetMinutes,
      routingSeqSnapshot: st.routingSeq ?? null,
      stepClassSnapshot: st.stepClass ?? "OPERATIONAL",
      kind: st.kind,
      status: st.status,
      arrivedAt: st.arrivedAt,
      locationConfirmedAt: st.locationConfirmedAt ?? null, // BR-55
    })),
  });
  await tx.load.update({ where: { id: state.id }, data: { currentStepId: state.currentStepId } });
  const eventIds = await appendAndProject(
    tx,
    state.id,
    state.version,
    input.events,
    actor,
    input.clientActionId,
    now,
  );
  await tx.auditLog.create({
    data: {
      actorId: actor.userId,
      action: input.action ?? "CREATE_LOAD",
      entityType: "load",
      entityId: state.id,
      after: json(stateSummary(state)),
      metadata: json({
        code: state.code,
        partNumber: state.partNumber,
        shopOrder: state.shopOrderNumber,
        role: actor.role,
        ...input.metadata,
      }),
      clientActionId: input.clientActionId,
      createdAt: now,
    },
  });
  return eventIds;
}

/**
 * Locks several loads in a FIXED order (by code) so two multi-load operations can never
 * deadlock, then checks each expected version (stale screens are rejected).
 */
export async function lockLoads(
  tx: Tx,
  wanted: { code: string; expectedVersion: number | null }[],
): Promise<Map<string, { id: string; version: number }>> {
  const locked = new Map<string, { id: string; version: number }>();
  for (const w of [...wanted].sort((x, y) => x.code.localeCompare(y.code))) {
    const row = await lockLoadByCode(tx, w.code);
    if (w.expectedVersion !== null && row.version !== w.expectedVersion) {
      throw new DomainError(
        "STALE_STATE",
        `La carga ${w.code} cambió mientras la veías. Revisa la información actualizada y confirma de nuevo.`,
        { expectedVersion: w.expectedVersion, actualVersion: row.version },
      );
    }
    locked.set(w.code, row);
  }
  return locked;
}

/** Codes already used under a derived-code prefix (e.g. "LOAD-000001-R"). */
export async function codesWithPrefix(tx: Tx, prefix: string): Promise<string[]> {
  const rows = await tx.load.findMany({
    where: { code: { startsWith: prefix } },
    select: { code: true },
  });
  return rows.map((r) => r.code);
}

/**
 * Inserts a load born from another one (rework child, customer return). Its first events are
 * appended and projected (steps, rework, hold) and then the row gets its final state.
 */
export async function insertDerivedLoad(
  tx: Tx,
  input: {
    initial: LoadSnapshot;
    final: LoadSnapshot;
    events: LoadEvent[];
    shopOrderId: string;
    routeVersionId: string;
    actor: Actor;
    action: string;
    clientActionId: string;
    now: Date;
    metadata: Record<string, unknown>;
  },
): Promise<bigint[]> {
  const { initial, final, actor, now } = input;
  await tx.load.create({
    data: {
      id: initial.id,
      code: initial.code,
      shopOrderId: input.shopOrderId,
      productId: initial.productId,
      routeVersionId: input.routeVersionId,
      quantity: initial.quantity,
      workflowState: initial.workflowState,
      qualityState: initial.qualityState,
      inventoryState: initial.inventoryState,
      shipmentState: initial.shipmentState,
      version: final.version,
      createdById: actor.userId,
      createdAt: now,
    },
  });
  const ids = await appendAndProject(
    tx,
    initial.id,
    final.version,
    input.events,
    actor,
    input.clientActionId,
    now,
  );
  await tx.load.update({
    where: { id: initial.id },
    data: {
      quantity: final.quantity,
      workflowState: final.workflowState,
      qualityState: final.qualityState,
      inventoryState: final.inventoryState,
      currentStepId: final.currentStepId,
    },
  });
  await tx.auditLog.create({
    data: {
      actorId: actor.userId,
      action: input.action,
      entityType: "load",
      entityId: initial.id,
      after: json(stateSummary(final)),
      metadata: json({ code: initial.code, role: actor.role, ...input.metadata }),
      clientActionId: input.clientActionId,
      createdAt: now,
    },
  });
  return ids;
}

export async function insertLineage(
  tx: Tx,
  l: {
    parentLoadId: string;
    childLoadId: string;
    quantity: number;
    kind: "MERGE" | "SPLIT" | "RETURN" | "CONVERSION";
    childRevision: number;
  },
  eventId: bigint,
  now: Date,
) {
  await tx.loadLineage.create({ data: { ...l, eventId, createdAt: now } });
}
