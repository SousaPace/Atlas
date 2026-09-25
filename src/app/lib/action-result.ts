import "server-only";
import { randomUUID } from "node:crypto";
import { isDomainError, type DomainErrorCode } from "@/domain/errors";

export type ActionError = {
  code: DomainErrorCode | "UNAUTHENTICATED" | "INTERNAL";
  message: string;
};
export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: ActionError };

/**
 * Wraps a server action: operator-facing messages for business errors, technical details only
 * in the server log (with a reference the operator can report).
 */
export async function runAction<T>(name: string, fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (isDomainError(e)) {
      if (e.code === "INVALID_INPUT" || e.code === "DUPLICATE_ACTION_CONFLICT") {
        console.warn(`[action:${name}] ${e.code}`, e.details ?? "");
      }
      return { ok: false, error: { code: e.code, message: e.message } };
    }
    const ref = randomUUID().slice(0, 8);
    console.error(`[action:${name}] ref=${ref}`, e);
    return {
      ok: false,
      error: {
        code: "INTERNAL",
        message: `No se pudo completar la operación. Intenta de nuevo; si se repite, reporta la referencia ${ref}.`,
      },
    };
  }
}

export const UNAUTHENTICATED: ActionResult<never> = {
  ok: false,
  error: {
    code: "UNAUTHENTICATED",
    message: "Tu sesión terminó (cambio de turno). Inicia sesión de nuevo.",
  },
};
