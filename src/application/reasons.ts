import { DomainError } from "@/domain/errors";
import type { LoadCommand } from "@/domain/load/commands";
import type { LoadSnapshot } from "@/domain/load/snapshot";
import type { ReasonCategory } from "@/generated/prisma/client";
import type { Tx } from "@/infrastructure/db/types";

export const REASON_CATEGORY_LABELS: Record<ReasonCategory, string> = {
  HOLD: "HOLD",
  REWORK: "Retrabajo",
  RCV_REJECT: "Rechazo RCV",
  LOSS: "Pérdida de conteo",
  SCRAP: "Scrap",
};

/**
 * BR-39: the reason comes from the catalog. The record keeps the catalog id AND the label at
 * that moment (so renaming or deactivating a reason never rewrites history).
 *
 * Transition rule (provisional, docs/DESIGN.md BR-42): while a category has NO active reason
 * configured, free text is still accepted so the plant is never blocked; as soon as one exists,
 * free text is rejected and a catalog reason is required.
 */
export async function resolveCatalogReason(
  tx: Tx,
  category: ReasonCategory,
  input: { reasonId?: string | null; reason?: string | null },
): Promise<{ reason: string | null; reasonId: string | null }> {
  if (input.reasonId) {
    const r = await tx.reason.findUnique({ where: { id: input.reasonId } });
    if (!r || r.category !== category)
      throw new DomainError("INVALID_INPUT", "El motivo elegido no corresponde a esta acción.");
    if (!r.active)
      throw new DomainError(
        "INVALID_INPUT",
        `El motivo "${r.label}" fue desactivado. Elige otro de la lista.`,
      );
    return { reason: r.label, reasonId: r.id };
  }
  const configured = await tx.reason.count({ where: { category, active: true } });
  if (configured > 0 && input.reason?.trim()) {
    throw new DomainError(
      "INVALID_INPUT",
      `Elige un motivo de la lista (${REASON_CATEGORY_LABELS[category]}); usa el comentario para detalles.`,
    );
  }
  return { reason: input.reason ?? null, reasonId: null };
}

/** Fills reason/reasonId of the commands that use a catalog reason. */
export async function withCatalogReason(
  tx: Tx,
  before: LoadSnapshot,
  cmd: LoadCommand,
): Promise<LoadCommand> {
  switch (cmd.type) {
    case "PLACE_HOLD":
    case "REJECT_RCV":
    case "RECORD_SCRAP":
    case "RESOLVE_HOLD_TO_SCRAP":
    case "START_REWORK": {
      const category: ReasonCategory =
        cmd.type === "PLACE_HOLD"
          ? "HOLD"
          : cmd.type === "REJECT_RCV"
            ? "RCV_REJECT"
            : cmd.type === "START_REWORK"
              ? "REWORK"
              : "SCRAP";
      const r = await resolveCatalogReason(tx, category, cmd);
      return { ...cmd, reason: r.reason ?? "", reasonId: r.reasonId };
    }
    case "CHANGE_QUANTITY": {
      // Only a DECREASE is a count loss; an increase request keeps its own free-text reason.
      if (cmd.newQuantity >= before.quantity) return cmd;
      const r = await resolveCatalogReason(tx, "LOSS", cmd);
      return { ...cmd, reason: r.reason, reasonId: r.reasonId };
    }
    default:
      return cmd;
  }
}
