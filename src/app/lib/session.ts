import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { Actor } from "@/domain/load/snapshot";
import { can, type Action } from "@/domain/permissions";
import { SESSION_COOKIE, validateSession, type SessionUser } from "@/infrastructure/auth/sessions";
import { prisma } from "@/infrastructure/db/prisma";

/** Validated once per request. */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return validateSession(prisma, token);
});

export function toActor(u: SessionUser): Actor {
  return { userId: u.userId, role: u.role, displayName: u.displayName };
}

/** For pages: redirects to login when the session is missing or ended with the shift. */
export async function requireUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) redirect("/login?expired=1");
  return user;
}

/** For pages: also checks a permission; unauthorized users go to their home. */
export async function requirePermission(action: Action): Promise<SessionUser> {
  const user = await requireUser();
  if (!can(user.role, action)) redirect(`${homeFor(user)}?denied=1`);
  return user;
}

export function homeFor(user: Pick<SessionUser, "role">): string {
  return user.role === "ADMIN" ? "/piso" : "/piso"; // /admin arrives in phase 3
}
