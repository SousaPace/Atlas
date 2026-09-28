import { z } from "zod";
import { DomainError } from "@/domain/errors";
import type { Actor } from "@/domain/load/snapshot";
import type { Deps } from "../deps";
import { base, configAction, reasonText, text } from "./shared";

/**
 * Operation data. Quality is NOT here: it belongs to the route step (BR-05 revised).
 * Name/department may stay unknown (null) when the source does not provide them (D4).
 */
const fields = {
  name: text(80).nullish(),
  department: z.number().int().min(0).max(99_999).nullish(),
  /** Minutes; null = no target. Only NEW routes/loads use a change (loads keep their snapshot). */
  targetMinutes: z.number().int().min(1).max(100_000).nullish(),
};

export async function createProcess(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({
    ...base,
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9][A-Z0-9-]{0,19}$/, "Código inválido."),
    ...fields,
  });
  return configAction(deps, actor, raw, schema, "CREATE_PROCESS", async (tx, req, _ctx, audit) => {
    if (await tx.process.findUnique({ where: { code: req.code } }))
      throw new DomainError("INVALID_INPUT", `El proceso ${req.code} ya existe.`);
    const data = {
      code: req.code,
      name: req.name?.trim() || null,
      department: req.department ?? null,
      targetMinutes: req.targetMinutes ?? null,
    };
    const p = await tx.process.create({ data });
    await audit({ action: "CREATE_PROCESS", entityType: "process", entityId: p.id, after: data });
    return { processId: p.id };
  });
}

/**
 * Name, department and target time. Frozen routes of existing loads keep their own snapshot,
 * so this never changes history — only loads created afterwards.
 */
export async function updateProcess(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({ ...base, processId: z.uuid(), ...fields });
  return configAction(deps, actor, raw, schema, "UPDATE_PROCESS", async (tx, req, _ctx, audit) => {
    const before = await tx.process.findUnique({ where: { id: req.processId } });
    if (!before) throw new DomainError("NOT_FOUND", "Proceso no encontrado.");
    const { processId } = req;
    const data = {
      name: req.name?.trim() || null,
      department: req.department ?? null,
      targetMinutes: req.targetMinutes ?? null,
    };
    await tx.process.update({ where: { id: processId }, data });
    await audit({
      action: "UPDATE_PROCESS",
      entityType: "process",
      entityId: processId,
      before: {
        name: before.name,
        department: before.department,
        targetMinutes: before.targetMinutes,
      },
      after: data,
      metadata: { code: before.code },
    });
    return { processId };
  });
}

/**
 * BR-38: logical (de)activation with reason. A process that is part of a CURRENT master route
 * cannot be deactivated (publish a route without it first). Loads whose frozen route contains
 * it keep completing it normally.
 */
export async function setProcessActive(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({
    ...base,
    processId: z.uuid(),
    active: z.boolean(),
    reason: reasonText,
  });
  return configAction(
    deps,
    actor,
    raw,
    schema,
    "SET_PROCESS_ACTIVE",
    async (tx, req, _ctx, audit) => {
      const p = await tx.process.findUnique({ where: { id: req.processId } });
      if (!p) throw new DomainError("NOT_FOUND", "Proceso no encontrado.");
      if (p.active === req.active)
        throw new DomainError(
          "INVALID_STATE",
          `${p.code} ya está ${p.active ? "activo" : "inactivo"}.`,
        );
      if (!req.active) {
        const inRoutes = await tx.productRouteVersion.findMany({
          where: { isCurrent: true, steps: { some: { processId: p.id } } },
          select: { product: { select: { partNumber: true } } },
        });
        if (inRoutes.length)
          throw new DomainError(
            "INVALID_STATE",
            `El proceso ${p.code} está en la ruta vigente de ${inRoutes
              .map((r) => r.product.partNumber)
              .join(", ")}. Publica primero una ruta nueva sin él.`,
          );
      }
      await tx.process.update({ where: { id: p.id }, data: { active: req.active } });
      await audit({
        action: req.active ? "ACTIVATE_PROCESS" : "DEACTIVATE_PROCESS",
        entityType: "process",
        entityId: p.id,
        before: { active: p.active },
        after: { active: req.active },
        metadata: { code: p.code, reason: req.reason },
      });
      return { processId: p.id, active: req.active };
    },
  );
}
