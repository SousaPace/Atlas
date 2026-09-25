import { createHmac, randomBytes } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import type { Role } from "@/domain/states";
import { sessionExpiry } from "@/domain/shifts";
import { getConfig } from "../config/system-config";
import { DUMMY_HASH, verifyPassword } from "./password";

export const SESSION_COOKIE = "traza_session";

function secret(): string {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set (>= 32 chars)");
  return s;
}

/** Only an HMAC of the token is stored: a DB leak does not yield usable session cookies. */
export function hashToken(token: string): string {
  return createHmac("sha256", secret()).update(token).digest("hex");
}

export type SessionUser = {
  sessionId: string;
  userId: string;
  username: string;
  displayName: string;
  role: Role;
  expiresAt: Date;
};

// Simple in-process brute-force brake. Good enough for a single app server on the plant LAN.
const failures = new Map<string, { count: number; until: number }>();
const MAX_FAILURES = 5;
const LOCK_MS = 5 * 60_000;

export type LoginResult =
  | { ok: true; token: string; user: SessionUser }
  | { ok: false; reason: "INVALID" | "LOCKED" };

export async function login(
  db: PrismaClient,
  input: { username: string; password: string; userAgent?: string | null; ip?: string | null },
  now = new Date(),
): Promise<LoginResult> {
  const username = input.username.trim().toLowerCase();
  const f = failures.get(username);
  if (f && f.count >= MAX_FAILURES && f.until > now.getTime()) return { ok: false, reason: "LOCKED" };

  const user = await db.user.findUnique({ where: { username } });
  const valid = await verifyPassword(input.password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !user.active || !valid) {
    const prev = f && f.until > now.getTime() ? f.count : 0;
    failures.set(username, { count: prev + 1, until: now.getTime() + LOCK_MS });
    await db.auditLog.create({
      data: {
        actorId: user?.id ?? null,
        action: "LOGIN_FAILED",
        entityType: "user",
        entityId: user?.id ?? username,
        metadata: { username, ip: input.ip ?? null, inactive: user ? !user.active : undefined },
      },
    });
    return { ok: false, reason: "INVALID" };
  }
  failures.delete(username);

  // BR-01: the session ends at the end of the current shift (or next shift boundary).
  const schedule = await getConfig(db, "shifts");
  const expiresAt = sessionExpiry(now, schedule);
  const token = randomBytes(32).toString("base64url");
  const session = await db.session.create({
    data: {
      tokenHash: hashToken(token),
      userId: user.id,
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
      userAgent: input.userAgent?.slice(0, 300) ?? null,
      ip: input.ip ?? null,
    },
  });
  await db.auditLog.create({
    data: {
      actorId: user.id,
      action: "LOGIN",
      entityType: "user",
      entityId: user.id,
      metadata: { sessionId: session.id, expiresAt: expiresAt.toISOString(), ip: input.ip ?? null },
    },
  });
  return {
    ok: true,
    token,
    user: {
      sessionId: session.id,
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
      expiresAt,
    },
  };
}

/** Returns the user of a valid session, or null (expired at shift change, revoked, inactive user). */
export async function validateSession(
  db: PrismaClient,
  token: string | undefined,
  now = new Date(),
): Promise<SessionUser | null> {
  if (!token || token.length > 200) return null;
  const session = await db.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: true },
  });
  if (!session || session.revokedAt || session.expiresAt <= now || !session.user.active) return null;
  if (now.getTime() - session.lastSeenAt.getTime() > 5 * 60_000) {
    await db.session.update({ where: { id: session.id }, data: { lastSeenAt: now } });
  }
  return {
    sessionId: session.id,
    userId: session.userId,
    username: session.user.username,
    displayName: session.user.displayName,
    role: session.user.role,
    expiresAt: session.expiresAt,
  };
}

export async function logout(db: PrismaClient, token: string | undefined, now = new Date()) {
  if (!token) return;
  const session = await db.session.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!session || session.revokedAt) return;
  await db.session.update({ where: { id: session.id }, data: { revokedAt: now } });
  await db.auditLog.create({
    data: {
      actorId: session.userId,
      action: "LOGOUT",
      entityType: "user",
      entityId: session.userId,
      metadata: { sessionId: session.id },
    },
  });
}
