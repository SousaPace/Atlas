import { z } from "zod";
import { DomainError } from "@/domain/errors";
import type { Actor } from "@/domain/load/snapshot";
import { plantDateOf, plantTimeZone, shiftDefProblems } from "@/domain/shifts";
import { getShiftHistory } from "@/infrastructure/config/shift-schedule";
import {
  getConfig,
  printingConfigSchema,
  shiftScheduleSchema,
} from "@/infrastructure/config/system-config";
import type { Deps } from "../deps";
import { base, configAction, dateOnly, planDate, reasonText, text } from "./shared";

// ───────────────────────── Reason catalog (BR-39) ─────────────────────────

// RCV_REJECT stays in the database for history only (BR-44): no new reasons for it.
const category = z.enum(["HOLD", "REWORK", "LOSS", "SCRAP"]);

export async function createReason(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({
    ...base,
    category,
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9][A-Z0-9_-]{0,29}$/, "Código inválido (letras, números, guion)."),
    label: text(120).min(2, "Escribe el motivo."),
    sortOrder: z.number().int().min(0).max(9999).default(0),
  });
  return configAction(deps, actor, raw, schema, "CREATE_REASON", async (tx, req, _ctx, audit) => {
    const exists = await tx.reason.findUnique({
      where: { category_code: { category: req.category, code: req.code } },
    });
    if (exists)
      throw new DomainError("INVALID_INPUT", `Ya existe el código ${req.code} en esa categoría.`);
    const data = {
      category: req.category,
      code: req.code,
      label: req.label,
      sortOrder: req.sortOrder,
    };
    const r = await tx.reason.create({ data });
    await audit({ action: "CREATE_REASON", entityType: "reason", entityId: r.id, after: data });
    return { reasonId: r.id };
  });
}

/** Renaming never rewrites history: records keep the label they were captured with. */
export async function updateReason(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({
    ...base,
    reasonId: z.uuid(),
    label: text(120).min(2),
    sortOrder: z.number().int().min(0).max(9999),
  });
  return configAction(deps, actor, raw, schema, "UPDATE_REASON", async (tx, req, _ctx, audit) => {
    const r = await tx.reason.findUnique({ where: { id: req.reasonId } });
    if (!r) throw new DomainError("NOT_FOUND", "Motivo no encontrado.");
    await tx.reason.update({
      where: { id: r.id },
      data: { label: req.label, sortOrder: req.sortOrder },
    });
    await audit({
      action: "UPDATE_REASON",
      entityType: "reason",
      entityId: r.id,
      before: { label: r.label, sortOrder: r.sortOrder },
      after: { label: req.label, sortOrder: req.sortOrder },
      metadata: { category: r.category, code: r.code },
    });
    return { reasonId: r.id };
  });
}

export async function setReasonActive(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({ ...base, reasonId: z.uuid(), active: z.boolean(), reason: reasonText });
  return configAction(
    deps,
    actor,
    raw,
    schema,
    "SET_REASON_ACTIVE",
    async (tx, req, _ctx, audit) => {
      const r = await tx.reason.findUnique({ where: { id: req.reasonId } });
      if (!r) throw new DomainError("NOT_FOUND", "Motivo no encontrado.");
      if (r.active === req.active)
        throw new DomainError(
          "INVALID_STATE",
          `El motivo ya está ${r.active ? "activo" : "inactivo"}.`,
        );
      await tx.reason.update({ where: { id: r.id }, data: { active: req.active } });
      await audit({
        action: req.active ? "ACTIVATE_REASON" : "DEACTIVATE_REASON",
        entityType: "reason",
        entityId: r.id,
        before: { active: r.active },
        after: { active: req.active },
        metadata: { category: r.category, code: r.code, label: r.label, reason: req.reason },
      });
      return { reasonId: r.id, active: req.active };
    },
  );
}

// ───────────────────────── Shift schedule versions (BR-41) ─────────────────────────

/**
 * A new schedule applies from a FUTURE plant date (tomorrow or later), so no event that already
 * happened is ever reinterpreted. Old versions are kept for history.
 */
export async function scheduleShiftVersion(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({
    ...base,
    effectiveFrom: planDate,
    timeZone: z.string().trim().min(1),
    shifts: shiftScheduleSchema.shape.shifts.min(1, "Agrega al menos un turno."),
    note: text(500).nullish(),
  });
  return configAction(deps, actor, raw, schema, "SCHEDULE_SHIFTS", async (tx, req, ctx, audit) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: req.timeZone });
    } catch {
      throw new DomainError("INVALID_INPUT", `Zona horaria desconocida: ${req.timeZone}.`);
    }
    const problems = shiftDefProblems(req.shifts);
    if (problems.length) throw new DomainError("INVALID_INPUT", problems.join(" "));
    const history = await getShiftHistory(tx);
    const today = plantDateOf(ctx.now, plantTimeZone(history));
    if (req.effectiveFrom <= today)
      throw new DomainError(
        "INVALID_INPUT",
        "Un horario nuevo aplica desde mañana o después: el histórico no cambia.",
      );
    // Serialize schedule changes.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('shift_schedule_version'))`;
    const clash = await tx.shiftScheduleVersion.findFirst({
      where: { status: "ACTIVE", effectiveFrom: dateOnly(req.effectiveFrom) },
    });
    if (clash)
      throw new DomainError(
        "INVALID_INPUT",
        "Ya hay un horario programado para esa fecha. Cancélalo primero.",
      );
    const v = await tx.shiftScheduleVersion.create({
      data: {
        effectiveFrom: dateOnly(req.effectiveFrom),
        timeZone: req.timeZone,
        shifts: req.shifts,
        note: req.note?.trim() || null,
        createdById: actor.userId,
      },
    });
    await audit({
      action: "SCHEDULE_SHIFTS",
      entityType: "shift_schedule",
      entityId: v.id,
      after: { effectiveFrom: req.effectiveFrom, timeZone: req.timeZone, shifts: req.shifts },
      metadata: { note: req.note ?? null },
    });
    return { versionId: v.id };
  });
}

/** Only a version that has not started yet can be cancelled. */
export async function cancelShiftVersion(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({ ...base, versionId: z.uuid(), reason: reasonText });
  return configAction(deps, actor, raw, schema, "CANCEL_SHIFTS", async (tx, req, ctx, audit) => {
    const v = await tx.shiftScheduleVersion.findUnique({ where: { id: req.versionId } });
    if (!v || v.status !== "ACTIVE")
      throw new DomainError("STALE_STATE", "Ese horario ya fue cancelado.");
    const history = await getShiftHistory(tx);
    const today = plantDateOf(ctx.now, plantTimeZone(history));
    if (v.effectiveFrom.toISOString().slice(0, 10) <= today)
      throw new DomainError(
        "INVALID_STATE",
        "Ese horario ya entró en vigor: no se cancela. Programa uno nuevo a futuro.",
      );
    await tx.shiftScheduleVersion.update({ where: { id: v.id }, data: { status: "CANCELLED" } });
    await audit({
      action: "CANCEL_SHIFTS",
      entityType: "shift_schedule",
      entityId: v.id,
      before: { effectiveFrom: v.effectiveFrom, shifts: v.shifts },
      metadata: { reason: req.reason },
    });
    return { versionId: v.id };
  });
}

// ───────────────────────── Parameters ─────────────────────────

export async function setPrintingConfig(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({ ...base, value: printingConfigSchema });
  return configAction(deps, actor, raw, schema, "SET_PRINTING", async (tx, req, _ctx, audit) => {
    if (req.value.mode === "NETWORK_ZPL" && !req.value.host)
      throw new DomainError(
        "INVALID_INPUT",
        "Para impresión por red escribe la IP de la impresora.",
      );
    if (req.value.mode === "WINDOWS_ZPL" && !req.value.queue)
      throw new DomainError(
        "INVALID_INPUT",
        "Para la Zebra por USB escribe el nombre de la cola de Windows (p. ej. ZDesigner ZT410-203dpi ZPL).",
      );
    const before = await getConfig(tx, "printing");
    await tx.systemConfig.upsert({
      where: { key: "printing" },
      update: { value: req.value, updatedById: actor.userId },
      create: { key: "printing", value: req.value, updatedById: actor.userId },
    });
    await audit({
      action: "SET_PRINTING",
      entityType: "system_config",
      entityId: "printing",
      before,
      after: req.value,
    });
    return { ok: true };
  });
}
