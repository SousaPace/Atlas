import { createHash } from "node:crypto";
import { DomainError } from "@/domain/errors";
import type { Tx } from "./types";

/** Deterministic JSON (sorted keys) so equivalent requests hash identically. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

export function requestHash(request: unknown): string {
  return createHash("sha256").update(stableStringify(request)).digest("hex");
}

export type IdempotencyKey = {
  clientActionId: string;
  userId: string;
  actionType: string;
  request: unknown;
};

export type IdempotentResult<T> = { result: T; replayed: boolean };

/**
 * Runs `fn` at most once per clientActionId, INSIDE the caller's transaction.
 *
 * - First call: inserts the ledger row, runs fn, stores its result. All in one transaction,
 *   so if fn fails the ledger row is rolled back too and a retry can run again.
 * - Duplicate (double tap, network retry, refresh): the INSERT conflicts, fn is NOT run and
 *   the stored result is returned. A concurrent duplicate blocks on the unique key until the
 *   first transaction commits, then replays.
 * - Same id reused for a different user/action/payload: rejected.
 */
export async function withIdempotency<T>(
  tx: Tx,
  key: IdempotencyKey,
  fn: () => Promise<T>,
): Promise<IdempotentResult<T>> {
  const hash = requestHash(key.request);
  const inserted = await tx.$executeRaw`
    INSERT INTO client_action (id, user_id, action_type, request_hash)
    VALUES (${key.clientActionId}::uuid, ${key.userId}::uuid, ${key.actionType}, ${hash})
    ON CONFLICT (id) DO NOTHING`;

  if (inserted === 0) {
    const row = await tx.clientAction.findUnique({ where: { id: key.clientActionId } });
    if (
      !row ||
      row.userId !== key.userId ||
      row.actionType !== key.actionType ||
      row.requestHash !== hash
    ) {
      throw new DomainError(
        "DUPLICATE_ACTION_CONFLICT",
        "Esta operación ya fue registrada con otros datos. Actualiza la pantalla e inténtalo de nuevo.",
        { clientActionId: key.clientActionId },
      );
    }
    return { result: row.result as T, replayed: true };
  }

  const result = await fn();
  await tx.clientAction.update({
    where: { id: key.clientActionId },
    data: { result: JSON.parse(JSON.stringify(result ?? null)) },
  });
  return { result, replayed: false };
}
