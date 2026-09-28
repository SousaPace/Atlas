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

/** Route editor sends "100, 150, 200" (in order). */
async function publishRouteFromText(deps: Deps, actor: Actor, raw: unknown) {
  const r = (raw ?? {}) as Record<string, unknown>;
  const codes =
    typeof r.processCodes === "string"
      ? r.processCodes
          .split(/[\s,>→]+/)
          .map((c) => c.trim().toUpperCase())
          .filter(Boolean)
      : r.processCodes;
  return publishProductRoute(deps, actor, { ...r, processCodes: codes });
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
