import { z } from "zod";
import { DomainError } from "@/domain/errors";
import type { Actor } from "@/domain/load/snapshot";
import { plantDateOf, shiftNames } from "@/domain/shifts";
import { getShiftHistory } from "@/infrastructure/config/shift-schedule";
import type { Deps } from "../deps";
import { base, configAction, dateOnly, planDate } from "./shared";

/**
 * BR-40: a target series is (period, PN?, shift?, process?). Setting a value adds a row from a
 * plant date (today or later: past attainment never changes); quantity null retires the series
 * from that date. Rows are never edited or deleted.
 */
export async function setTarget(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({
    ...base,
    period: z.enum(["DAY", "WEEK", "MONTH"]),
    productId: z.uuid().nullish(),
    shiftName: z.string().trim().min(1).max(40).nullish(),
    processId: z.uuid().nullish(),
    quantity: z.number().int().min(1).max(100_000_000).nullable(),
    effectiveFrom: planDate,
  });
  return configAction(deps, actor, raw, schema, "SET_TARGET", async (tx, req, ctx, audit) => {
    const history = await getShiftHistory(tx);
    const today = plantDateOf(ctx.now, history[history.length - 1].schedule.timeZone);
    if (req.effectiveFrom < today)
      throw new DomainError("INVALID_INPUT", "Una meta aplica desde hoy o una fecha futura.");
    if (req.shiftName && !shiftNames(history).includes(req.shiftName))
      throw new DomainError("INVALID_INPUT", `No existe el turno "${req.shiftName}".`);
    const product = req.productId
      ? await tx.product.findUnique({ where: { id: req.productId } })
      : null;
    if (req.productId && !product)
      throw new DomainError("NOT_FOUND", "Número de parte no encontrado.");
    const process = req.processId
      ? await tx.process.findUnique({ where: { id: req.processId } })
      : null;
    if (req.processId && !process) throw new DomainError("NOT_FOUND", "Proceso no encontrado.");

    const series = {
      period: req.period,
      productId: req.productId ?? null,
      shiftName: req.shiftName ?? null,
      processId: req.processId ?? null,
    };
    const same = await tx.productionTarget.findFirst({
      where: { ...series, effectiveFrom: dateOnly(req.effectiveFrom) },
    });
    if (same)
      throw new DomainError(
        "INVALID_INPUT",
        "Ya existe una meta para esa combinación con esa misma fecha. Usa otra fecha de vigencia.",
      );
    const previous = await tx.productionTarget.findFirst({
      where: { ...series, effectiveFrom: { lt: dateOnly(req.effectiveFrom) } },
      orderBy: { effectiveFrom: "desc" },
    });
    if (req.quantity === null && (!previous || previous.quantity === null))
      throw new DomainError("INVALID_INPUT", "Esa combinación no tiene meta vigente que retirar.");

    const t = await tx.productionTarget.create({
      data: {
        ...series,
        quantity: req.quantity,
        effectiveFrom: dateOnly(req.effectiveFrom),
        createdById: actor.userId,
      },
    });
    await audit({
      action: req.quantity === null ? "RETIRE_TARGET" : "SET_TARGET",
      entityType: "production_target",
      entityId: t.id,
      before: previous
        ? { quantity: previous.quantity, effectiveFrom: previous.effectiveFrom }
        : null,
      after: { ...series, quantity: req.quantity, effectiveFrom: req.effectiveFrom },
      metadata: { partNumber: product?.partNumber ?? null, processCode: process?.code ?? null },
    });
    return { targetId: t.id };
  });
}
