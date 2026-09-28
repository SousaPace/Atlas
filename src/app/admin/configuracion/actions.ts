"use server";

import { revalidatePath } from "next/cache";
import {
  cancelPrice,
  correctPrice,
  createProduct,
  schedulePrice,
  setProductActive,
  updateProduct,
} from "@/application/configuration/products";
import {
  createProcess,
  setProcessActive,
  updateProcess,
} from "@/application/configuration/processes";
import {
  cancelShiftVersion,
  createReason,
  scheduleShiftVersion,
  setPrintingConfig,
  setReasonActive,
  updateReason,
} from "@/application/configuration/settings";
import { setTarget } from "@/application/configuration/targets";
import {
  changeUserRole,
  createUser,
  resetUserPassword,
  setUserActive,
  updateUserName,
} from "@/application/configuration/users";
import type { Deps } from "@/application/deps";
import { publishProductRoute } from "@/application/product-routes";
import { runAction, UNAUTHENTICATED, type ActionResult } from "@/app/lib/action-result";
import { getSessionUser, toActor } from "@/app/lib/session";
import { DomainError } from "@/domain/errors";
import type { Actor } from "@/domain/load/snapshot";
import { zonedTimeToUtc } from "@/domain/shifts";
import { getPlantTimeZone } from "@/infrastructure/config/shift-schedule";
import { prisma } from "@/infrastructure/db/prisma";

type UseCase = (deps: Deps, actor: Actor, raw: unknown) => Promise<unknown>;

/** Whitelist of configuration commands. Every use case re-checks `config.manage`. */
const COMMANDS = {
  createProduct,
  updateProduct,
  setProductActive,
  schedulePrice: schedulePriceFromDate,
  cancelPrice,
  correctPrice,
  publishRoute: publishRouteFromText,
  createProcess,
  updateProcess,
  setProcessActive,
  setTarget,
  createUser,
  updateUserName,
  changeUserRole,
  setUserActive,
  resetUserPassword,
  createReason,
  updateReason,
  setReasonActive,
  scheduleShiftVersion,
  cancelShiftVersion,
  setPrintingConfig: setPrintingFromForm,
} satisfies Record<string, UseCase>;

export type ConfigCommand = keyof typeof COMMANDS;

/** Forms send a plant date ("YYYY-MM-DD" → 00:00 plant time) or nothing (= from now). */
async function schedulePriceFromDate(deps: Deps, actor: Actor, raw: unknown) {
  const r = (raw ?? {}) as Record<string, unknown>;
  const date = typeof r.effectiveDate === "string" && r.effectiveDate ? r.effectiveDate : null;
  let effectiveFrom: string | null = null;
  if (date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!m) throw new DomainError("INVALID_INPUT", "Fecha de vigencia inválida.");
    const tz = await getPlantTimeZone(deps.db);
    effectiveFrom = zonedTimeToUtc(
      Number(m[1]),
      Number(m[2]),
      Number(m[3]),
      0,
      0,
      tz,
    ).toISOString();
  }
  const { effectiveDate: _drop, ...rest } = r;
  void _drop;
  return schedulePrice(deps, actor, { ...rest, effectiveFrom });
}

/**
 * Route editor: one step per line, in execution order (line order = step order):
 *   CODE [routing_seq] [Q | NOQ] [OP | SYS | REV]
 * Without Q/NOQ the rule applies: the step with routing_seq 900 requires Quality (BR-05).
 * A single comma-separated line of codes is still accepted (short form).
 */
async function publishRouteFromText(deps: Deps, actor: Actor, raw: unknown) {
  const r = (raw ?? {}) as Record<string, unknown>;
  const text = typeof r.routeText === "string" ? r.routeText : "";
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const rows = lines.length === 1 && lines[0].includes(",") ? lines[0].split(",") : lines;
  const CLASS: Record<string, "OPERATIONAL" | "SYSTEM" | "REVIEW_REQUIRED"> = {
    OP: "OPERATIONAL",
    SYS: "SYSTEM",
    REV: "REVIEW_REQUIRED",
  };
  const steps = rows.map((row, i) => {
    const [code, ...rest] = row.trim().split(/\s+/);
    const step: Record<string, unknown> = { processCode: code };
    for (const t of rest.map((x) => x.toUpperCase())) {
      if (/^\d+$/.test(t)) step.routingSeq = Number(t);
      else if (t === "Q") step.requiresQualitySeal = true;
      else if (t === "NOQ") step.requiresQualitySeal = false;
      else if (CLASS[t]) step.stepClass = CLASS[t];
      else
        throw new DomainError(
          "INVALID_INPUT",
          `Paso ${i + 1}: "${t}" no se reconoce (usa routing_seq, Q/NOQ, OP/SYS/REV).`,
        );
    }
    return step;
  });
  return publishProductRoute(deps, actor, {
    clientActionId: r.clientActionId,
    partNumber: r.partNumber,
    steps,
  });
}

/** Printing form sends flat fields. */
async function setPrintingFromForm(deps: Deps, actor: Actor, raw: unknown) {
  const r = (raw ?? {}) as Record<string, unknown>;
  return setPrintingConfig(deps, actor, {
    clientActionId: r.clientActionId,
    value: {
      mode: r.mode,
      host: typeof r.host === "string" && r.host.trim() ? r.host.trim() : null,
      port: Number(r.port),
      dpi: Number(r.dpi),
      darkness: Number(r.darkness),
    },
  });
}

export async function configCommandAction(
  command: ConfigCommand,
  payload: unknown,
): Promise<ActionResult<unknown>> {
  const user = await getSessionUser();
  if (!user) return UNAUTHENTICATED;
  const fn: UseCase | undefined = COMMANDS[command];
  if (!fn) return { ok: false, error: { code: "INVALID_INPUT", message: "Acción desconocida." } };
  const res = await runAction(`config:${command}`, () =>
    fn({ db: prisma }, toActor(user), payload),
  );
  if (res.ok) revalidatePath("/admin/configuracion");
  return res;
}
