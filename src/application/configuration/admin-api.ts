import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { isDomainError, type DomainErrorCode } from "@/domain/errors";
import type { Deps } from "../deps";
import { COMMANDS, isConfigCommand, type UseCase } from "./commands";

/**
 * OLYMPUS admin API (OLY-019): POST /api/v1/admin/config/{command} runs the same configuration
 * configuration commands (COMMANDS), as an Atlas user OLYMPUS names in `X-Olympus-Actor`.
 * Service auth = Bearer token whose sha256 matches OLYMPUS_SERVICE_TOKEN_SHA256 (only the hash
 * lives in Atlas). The use cases still check `config.manage` for that user.
 */

export type AdminApiRequest = {
  command: string;
  authorization: string | null;
  actorId: string | null;
  /** Parsed JSON body; `null` when it was not valid JSON. */
  body: unknown;
  /** Expected sha256 (hex) of the service token; unset = API closed. */
  tokenSha256: string | undefined;
};

type ErrorCode = DomainErrorCode | "UNAUTHENTICATED" | "INTERNAL";
export type AdminApiResponse = {
  status: number;
  body: { ok: true; data: unknown } | { ok: false; error: { code: ErrorCode; message: string } };
};

const fail = (status: number, code: ErrorCode, message: string): AdminApiResponse => ({
  status,
  body: { ok: false, error: { code, message } },
});

const UNAUTHORIZED = fail(401, "UNAUTHENTICATED", "No autorizado.");

const bodySchema = z.object({
  input: z.looseObject({ clientActionId: z.uuid() }),
  olympus: z.object({
    userId: z.string().trim().min(1).max(100),
    username: z.string().trim().min(1).max(100),
    requestId: z.string().trim().min(1).max(100),
  }),
});

const HTTP_STATUS: Partial<Record<DomainErrorCode, number>> = {
  INVALID_INPUT: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
};

export function tokenMatches(authorization: string | null, expectedSha256: string | undefined) {
  if (!expectedSha256 || !/^[0-9a-f]{64}$/i.test(expectedSha256.trim())) return false;
  const m = /^Bearer\s+(\S+)$/.exec(authorization?.trim() ?? "");
  if (!m) return false;
  const got = createHash("sha256").update(m[1]).digest();
  return timingSafeEqual(got, Buffer.from(expectedSha256.trim(), "hex"));
}

export async function runAdminConfigCommand(
  deps: Deps,
  req: AdminApiRequest,
): Promise<AdminApiResponse> {
  if (!tokenMatches(req.authorization, req.tokenSha256)) return UNAUTHORIZED;
  if (!isConfigCommand(req.command)) {
    return fail(404, "NOT_FOUND", `Comando desconocido: ${req.command}.`);
  }

  const actorId = req.actorId?.trim() ?? "";
  const user = z.uuid().safeParse(actorId).success
    ? await deps.db.user.findUnique({ where: { id: actorId } })
    : null;
  if (!user || !user.active) {
    return fail(403, "FORBIDDEN", "El usuario de ATLAS no existe o está inactivo.");
  }

  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return fail(
      400,
      "INVALID_INPUT",
      `Cuerpo inválido (${issue?.path.join(".") || "body"}): ${issue?.message ?? "datos inválidos"}.`,
    );
  }
  const { input, olympus } = parsed.data;

  try {
    const run: UseCase = COMMANDS[req.command];
    const data = await run(
      { ...deps, auditMetadata: { ...deps.auditMetadata, olympus } },
      { userId: user.id, role: user.role, displayName: user.displayName },
      input,
    );
    return { status: 200, body: { ok: true, data } };
  } catch (e) {
    if (isDomainError(e)) {
      if (e.code === "INVALID_INPUT" || e.code === "DUPLICATE_ACTION_CONFLICT") {
        console.warn(
          `[admin-api:${req.command}] ${e.code} request=${olympus.requestId}`,
          e.details ?? "",
        );
      }
      // Remaining business codes (STALE_STATE, DUPLICATE_ACTION_CONFLICT, INVALID_STATE…) = 409.
      return fail(HTTP_STATUS[e.code] ?? 409, e.code, e.message);
    }
    const ref = randomUUID().slice(0, 8);
    console.error(`[admin-api:${req.command}] ref=${ref} request=${olympus.requestId}`, e);
    return fail(500, "INTERNAL", `Error inesperado; referencia ${ref}.`);
  }
}
