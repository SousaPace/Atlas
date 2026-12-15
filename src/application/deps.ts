import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import type { Ctx } from "@/domain/load/snapshot";

/** Injected dependencies, so use cases run the same in server actions and tests. */
export type Deps = {
  db: PrismaClient;
  clock?: () => Date;
  newId?: () => string;
  /** Extra keys for every audit_log.metadata the call writes (e.g. `olympus` for the admin API). */
  auditMetadata?: Record<string, unknown>;
};

export function makeCtx(deps: Deps): Ctx {
  return { now: deps.clock?.() ?? new Date(), newId: deps.newId ?? randomUUID };
}

export const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;
