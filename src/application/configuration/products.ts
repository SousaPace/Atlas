import { z } from "zod";
import { DomainError } from "@/domain/errors";
import type { Actor } from "@/domain/load/snapshot";
import { Prisma } from "@/generated/prisma/client";
import type { Tx } from "@/infrastructure/db/types";
import type { Deps } from "../deps";
import { base, configAction, reasonText, text } from "./shared";

const money = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,4})?$/, "Precio inválido (hasta 4 decimales).");
const partNumber = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9._\-/]{0,59}$/, "Número de parte inválido.");

// ───────────────────────── Products (BR-38) ─────────────────────────

export async function createProduct(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({
    ...base,
    partNumber,
    /** Optional (D8): the source may not provide it. */
    description: text(200).nullish(),
    /** Optional (D9): unknown price is NULL, never 0. */
    unitPrice: money.nullish(),
  });
  return configAction(deps, actor, raw, schema, "CREATE_PRODUCT", async (tx, req, ctx, audit) => {
    if (await tx.product.findUnique({ where: { partNumber: req.partNumber } }))
      throw new DomainError("INVALID_INPUT", `El número de parte ${req.partNumber} ya existe.`);
    const p = await tx.product.create({
      data: {
        partNumber: req.partNumber,
        description: req.description?.trim() || null,
        // The first price covers the product's whole history (BR-36); none = unknown.
        ...(req.unitPrice
          ? {
              prices: {
                create: {
                  unitPrice: req.unitPrice,
                  effectiveFrom: new Date(0),
                  reason: "Precio inicial",
                  createdById: actor.userId,
                },
              },
            }
          : {}),
      },
    });
    await audit({
      action: "CREATE_PRODUCT",
      entityType: "product",
      entityId: p.id,
      after: {
        partNumber: p.partNumber,
        description: p.description,
        unitPrice: req.unitPrice ?? null,
      },
    });
    return { productId: p.id, partNumber: p.partNumber, at: ctx.now.toISOString() };
  });
}

export async function updateProduct(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({
    ...base,
    productId: z.uuid(),
    description: text(200).nullish(),
  });
  return configAction(deps, actor, raw, schema, "UPDATE_PRODUCT", async (tx, req, _ctx, audit) => {
    const before = await tx.product.findUnique({ where: { id: req.productId } });
    if (!before) throw new DomainError("NOT_FOUND", "Número de parte no encontrado.");
    await tx.product.update({
      where: { id: req.productId },
      data: { description: req.description?.trim() || null },
    });
    await audit({
      action: "UPDATE_PRODUCT",
      entityType: "product",
      entityId: req.productId,
      before: { description: before.description },
      after: { description: req.description },
      metadata: { partNumber: before.partNumber },
    });
    return { productId: req.productId };
  });
}

/**
 * Logical (de)activation, never deletion (BR-38). An inactive product still gets new loads
 * (user decision 2026-12-09, OLY-013); existing loads continue with their frozen route. Reactivation keeps the same entity.
 */
export async function setProductActive(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({
    ...base,
    productId: z.uuid(),
    active: z.boolean(),
    reason: reasonText,
  });
  return configAction(
    deps,
    actor,
    raw,
    schema,
    "SET_PRODUCT_ACTIVE",
    async (tx, req, _ctx, audit) => {
      const p = await tx.product.findUnique({ where: { id: req.productId } });
      if (!p) throw new DomainError("NOT_FOUND", "Número de parte no encontrado.");
      if (p.active === req.active)
        throw new DomainError(
          "INVALID_STATE",
          `${p.partNumber} ya está ${p.active ? "activo" : "inactivo"}.`,
        );
      await tx.product.update({ where: { id: p.id }, data: { active: req.active } });
      await audit({
        action: req.active ? "ACTIVATE_PRODUCT" : "DEACTIVATE_PRODUCT",
        entityType: "product",
        entityId: p.id,
        before: { active: p.active },
        after: { active: req.active },
        metadata: { partNumber: p.partNumber, reason: req.reason },
      });
      return { productId: p.id, active: req.active };
    },
  );
}

// ───────────────────────── Prices (BR-36) ─────────────────────────

/**
 * Schedules a new price: in force from `effectiveFrom` (a future instant) or from now.
 * Never retroactive, never two ACTIVE prices at the same instant for one PN.
 */
export async function schedulePrice(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({
    ...base,
    productId: z.uuid(),
    unitPrice: money,
    /** ISO instant; null/absent = from now. */
    effectiveFrom: z.iso.datetime().nullish(),
    reason: text(500).nullish(),
  });
  return configAction(deps, actor, raw, schema, "SCHEDULE_PRICE", async (tx, req, ctx, audit) => {
    const p = await tx.product.findUnique({ where: { id: req.productId } });
    if (!p) throw new DomainError("NOT_FOUND", "Número de parte no encontrado.");
    const effectiveFrom = req.effectiveFrom ? new Date(req.effectiveFrom) : ctx.now;
    if (effectiveFrom < ctx.now)
      throw new DomainError(
        "INVALID_INPUT",
        "Un precio nuevo no puede aplicar hacia atrás. Para un precio ya vigente usa Corregir.",
      );
    await lockProduct(tx, p.id);
    const clash = await tx.productPrice.findFirst({
      where: { productId: p.id, status: "ACTIVE", effectiveFrom },
    });
    if (clash)
      throw new DomainError(
        "INVALID_INPUT",
        "Ya hay un precio con esa misma vigencia. Cancélalo o elige otra fecha.",
      );
    const price = await tx.productPrice.create({
      data: {
        productId: p.id,
        unitPrice: req.unitPrice,
        effectiveFrom,
        reason: req.reason?.trim() || null,
        createdById: actor.userId,
      },
    });
    await audit({
      action: "SCHEDULE_PRICE",
      entityType: "product",
      entityId: p.id,
      after: { priceId: price.id, unitPrice: req.unitPrice, effectiveFrom },
      metadata: { partNumber: p.partNumber, reason: req.reason ?? null },
    });
    return { priceId: price.id };
  });
}

/** A future price that never applied can be cancelled (with reason). Applied prices cannot. */
export async function cancelPrice(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({ ...base, priceId: z.uuid(), reason: reasonText });
  return configAction(deps, actor, raw, schema, "CANCEL_PRICE", async (tx, req, ctx, audit) => {
    const price = await activePrice(tx, req.priceId);
    if (price.effectiveFrom <= ctx.now)
      throw new DomainError(
        "INVALID_STATE",
        "Ese precio ya entró en vigor y puede estar en uso: no se cancela. Usa Corregir.",
      );
    await tx.productPrice.update({
      where: { id: price.id },
      data: {
        status: "CANCELLED", // cancellation reason goes to the audit log
        statusChangedAt: ctx.now,
        statusChangedById: actor.userId,
      },
    });
    await audit({
      action: "CANCEL_PRICE",
      entityType: "product",
      entityId: price.productId,
      before: { priceId: price.id, unitPrice: price.unitPrice, effectiveFrom: price.effectiveFrom },
      metadata: { reason: req.reason },
    });
    return { priceId: price.id };
  });
}

/**
 * Correction of a price that is (or was) in force: the wrong record is kept as SUPERSEDED and a
 * new ACTIVE record with the SAME effective date replaces it. History valued with that price is
 * recalculated on purpose (that is what a correction means); shipments keep their frozen value.
 */
export async function correctPrice(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({ ...base, priceId: z.uuid(), unitPrice: money, reason: reasonText });
  return configAction(deps, actor, raw, schema, "CORRECT_PRICE", async (tx, req, ctx, audit) => {
    const old = await activePrice(tx, req.priceId);
    if (old.effectiveFrom > ctx.now)
      throw new DomainError(
        "INVALID_STATE",
        "Ese precio aún no aplica: cancélalo y programa el correcto.",
      );
    if (new Prisma.Decimal(req.unitPrice).equals(old.unitPrice))
      throw new DomainError("INVALID_INPUT", "El precio corregido es igual al actual.");
    await lockProduct(tx, old.productId);
    // Free the slot first (partial unique index on ACTIVE rows), then insert the replacement.
    const fixedId = ctx.newId();
    await tx.productPrice.update({
      where: { id: old.id },
      data: {
        status: "SUPERSEDED",
        supersededById: fixedId,
        statusChangedAt: ctx.now,
        statusChangedById: actor.userId,
      },
    });
    const fixed = await tx.productPrice.create({
      data: {
        id: fixedId,
        productId: old.productId,
        unitPrice: req.unitPrice,
        effectiveFrom: old.effectiveFrom,
        reason: req.reason,
        createdById: actor.userId,
      },
    });
    await audit({
      action: "CORRECT_PRICE",
      entityType: "product",
      entityId: old.productId,
      before: { priceId: old.id, unitPrice: old.unitPrice, effectiveFrom: old.effectiveFrom },
      after: { priceId: fixed.id, unitPrice: req.unitPrice, effectiveFrom: old.effectiveFrom },
      metadata: { reason: req.reason },
    });
    return { priceId: fixed.id };
  });
}

async function activePrice(tx: Tx, id: string) {
  const price = await tx.productPrice.findUnique({ where: { id } });
  if (!price || price.status !== "ACTIVE")
    throw new DomainError("STALE_STATE", "Ese precio ya fue cancelado o corregido. Actualiza.");
  return price;
}

async function lockProduct(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM product WHERE id = ${id}::uuid FOR UPDATE`;
}
