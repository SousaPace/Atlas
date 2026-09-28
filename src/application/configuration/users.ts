import { z } from "zod";
import { DomainError } from "@/domain/errors";
import type { Actor } from "@/domain/load/snapshot";
import { ASSIGNABLE_ROLES, type Role } from "@/domain/states";
import { hashPassword } from "@/infrastructure/auth/password";
import type { Tx } from "@/infrastructure/db/types";
import type { Deps } from "../deps";
import { base, configAction, reasonText, text } from "./shared";

const password = z.string().min(8, "La contraseña debe tener al menos 8 caracteres.").max(200);
// BR-44: RCV is no longer a digital role; it cannot be assigned.
const role = z
  .enum(ASSIGNABLE_ROLES as unknown as [string, ...string[]])
  .transform((r) => r as Role);

/** Closes every open session of a user (role change, deactivation, password reset). */
async function revokeSessions(tx: Tx, userId: string, now: Date) {
  const r = await tx.session.updateMany({
    where: { userId, revokedAt: null, expiresAt: { gt: now } },
    data: { revokedAt: now },
  });
  return r.count;
}

function notSelf(actor: Actor, userId: string, what: string) {
  // Prevents an admin from locking themselves (and possibly the plant) out.
  if (actor.userId === userId)
    throw new DomainError("FORBIDDEN", `No puedes ${what} tu propio usuario. Pide a otro Admin.`);
}

export async function createUser(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({
    ...base,
    username: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9._-]{3,40}$/, "Usuario: 3–40 letras, números, punto, guion."),
    displayName: text(80).min(2, "Escribe el nombre."),
    role,
    password,
  });
  return configAction(deps, actor, raw, schema, "CREATE_USER", async (tx, req, _ctx, audit) => {
    if (await tx.user.findUnique({ where: { username: req.username } }))
      throw new DomainError("INVALID_INPUT", `El usuario ${req.username} ya existe.`);
    const u = await tx.user.create({
      data: {
        username: req.username,
        displayName: req.displayName,
        role: req.role,
        passwordHash: await hashPassword(req.password),
      },
    });
    // The password is NEVER written to the audit log.
    await audit({
      action: "CREATE_USER",
      entityType: "user",
      entityId: u.id,
      after: { username: u.username, displayName: u.displayName, role: u.role },
    });
    return { userId: u.id };
  });
}

export async function updateUserName(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({ ...base, userId: z.uuid(), displayName: text(80).min(2) });
  return configAction(deps, actor, raw, schema, "UPDATE_USER", async (tx, req, _ctx, audit) => {
    const u = await tx.user.findUnique({ where: { id: req.userId } });
    if (!u) throw new DomainError("NOT_FOUND", "Usuario no encontrado.");
    await tx.user.update({ where: { id: u.id }, data: { displayName: req.displayName } });
    await audit({
      action: "UPDATE_USER",
      entityType: "user",
      entityId: u.id,
      before: { displayName: u.displayName },
      after: { displayName: req.displayName },
      metadata: { username: u.username },
    });
    return { userId: u.id };
  });
}

/** BR-37: role change closes the user's sessions; events keep the role they had. */
export async function changeUserRole(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({ ...base, userId: z.uuid(), role, reason: reasonText });
  return configAction(deps, actor, raw, schema, "CHANGE_USER_ROLE", async (tx, req, ctx, audit) => {
    notSelf(actor, req.userId, "cambiar el rol de");
    const u = await tx.user.findUnique({ where: { id: req.userId } });
    if (!u) throw new DomainError("NOT_FOUND", "Usuario no encontrado.");
    if (u.role === req.role) throw new DomainError("INVALID_INPUT", "El usuario ya tiene ese rol.");
    await tx.user.update({ where: { id: u.id }, data: { role: req.role } });
    const closed = await revokeSessions(tx, u.id, ctx.now);
    await audit({
      action: "CHANGE_USER_ROLE",
      entityType: "user",
      entityId: u.id,
      before: { role: u.role },
      after: { role: req.role },
      metadata: { username: u.username, reason: req.reason, sessionsClosed: closed },
    });
    return { userId: u.id };
  });
}

export async function setUserActive(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({ ...base, userId: z.uuid(), active: z.boolean(), reason: reasonText });
  return configAction(deps, actor, raw, schema, "SET_USER_ACTIVE", async (tx, req, ctx, audit) => {
    notSelf(actor, req.userId, "desactivar");
    const u = await tx.user.findUnique({ where: { id: req.userId } });
    if (!u) throw new DomainError("NOT_FOUND", "Usuario no encontrado.");
    if (u.active === req.active)
      throw new DomainError(
        "INVALID_STATE",
        `${u.username} ya está ${u.active ? "activo" : "inactivo"}.`,
      );
    await tx.user.update({ where: { id: u.id }, data: { active: req.active } });
    const closed = req.active ? 0 : await revokeSessions(tx, u.id, ctx.now);
    await audit({
      action: req.active ? "ACTIVATE_USER" : "DEACTIVATE_USER",
      entityType: "user",
      entityId: u.id,
      before: { active: u.active },
      after: { active: req.active },
      metadata: { username: u.username, reason: req.reason, sessionsClosed: closed },
    });
    return { userId: u.id, active: req.active };
  });
}

/** Admin sets a new password (e.g. forgotten); the user's sessions are closed. */
export async function resetUserPassword(deps: Deps, actor: Actor, raw: unknown) {
  const schema = z.object({ ...base, userId: z.uuid(), password });
  return configAction(deps, actor, raw, schema, "RESET_PASSWORD", async (tx, req, ctx, audit) => {
    const u = await tx.user.findUnique({ where: { id: req.userId } });
    if (!u) throw new DomainError("NOT_FOUND", "Usuario no encontrado.");
    await tx.user.update({
      where: { id: u.id },
      data: { passwordHash: await hashPassword(req.password) },
    });
    const closed = await revokeSessions(tx, u.id, ctx.now);
    await audit({
      action: "RESET_PASSWORD",
      entityType: "user",
      entityId: u.id,
      metadata: { username: u.username, sessionsClosed: closed },
    });
    return { userId: u.id };
  });
}
