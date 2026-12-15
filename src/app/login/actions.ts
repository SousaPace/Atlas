"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { SESSION_COOKIE, login, logout } from "@/infrastructure/auth/sessions";
import { prisma } from "@/infrastructure/db/prisma";
import { homeFor } from "@/app/lib/session";

export type LoginState = { error?: string; username?: string };

const schema = z.object({
  username: z.string().trim().min(1).max(60),
  password: z.string().min(1).max(200),
});

export async function loginAction(_prev: LoginState, form: FormData): Promise<LoginState> {
  const parsed = schema.safeParse({
    username: form.get("username"),
    password: form.get("password"),
  });
  if (!parsed.success) return { error: "Captura usuario y contraseña." };
  const h = await headers();
  const result = await login(prisma, {
    ...parsed.data,
    userAgent: h.get("user-agent"),
    ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
  });
  if (!result.ok) {
    return {
      username: parsed.data.username,
      error:
        result.reason === "LOCKED"
          ? "Demasiados intentos fallidos. Espera 5 minutos o avisa a tu supervisor."
          : "Usuario o contraseña incorrectos.",
    };
  }
  (await cookies()).set(SESSION_COOKIE, result.token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" && process.env.INSECURE_COOKIES !== "1",
    path: "/",
    expires: result.user.expiresAt, // dies with the shift
  });
  // Straight to the role home: going through "/" renders Home inside the action
  // response, which trips React's dev perf tracks (negative timestamp).
  redirect(homeFor(result.user));
}

export async function logoutAction() {
  const store = await cookies();
  await logout(prisma, store.get(SESSION_COOKIE)?.value);
  store.delete(SESSION_COOKIE);
  redirect("/login");
}
