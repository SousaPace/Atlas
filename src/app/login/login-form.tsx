"use client";

import { useActionState } from "react";
import { loginAction, type LoginState } from "./actions";

export function LoginForm() {
  const [state, action, pending] = useActionState<LoginState, FormData>(loginAction, {});
  return (
    <form action={action} className="flex flex-col gap-4">
      <label className="flex flex-col gap-1 text-sm font-semibold">
        Usuario
        <input
          name="username"
          defaultValue={state.username}
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          required
          className="h-14 rounded border-2 border-line bg-white px-3 text-lg"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm font-semibold">
        Contraseña
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          required
          className="h-14 rounded border-2 border-line bg-white px-3 text-lg"
        />
      </label>
      {state.error && (
        <p
          role="alert"
          className="rounded border-2 border-hold bg-hold-bg p-3 font-semibold text-hold"
        >
          {state.error}
        </p>
      )}
      <button
        disabled={pending}
        className="h-14 rounded bg-brand text-lg font-bold text-brand-ink disabled:opacity-60"
      >
        {pending ? "Entrando…" : "Entrar"}
      </button>
    </form>
  );
}
