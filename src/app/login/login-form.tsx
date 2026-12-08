"use client";

import { ArrowRight, CircleAlert, LoaderCircle, Lock, User } from "lucide-react";
import { useActionState } from "react";
import { btnPrimary } from "@/ui/kit";
import { loginAction, type LoginState } from "./actions";

/** 48 px fields with a leading icon (thumb-sized on floor phones); red border after a failure. */
const field = (invalid: boolean) =>
  `h-12 w-full rounded-control border bg-panel pr-3 pl-10 text-base text-ink transition-colors duration-150 placeholder:text-ink-disabled focus:border-accent focus:ring-2 focus:ring-accent/25 focus:outline-none ${
    invalid ? "border-edge-critical" : "border-line-strong"
  }`;
const icon = "pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-3";

export function LoginForm() {
  const [state, action, pending] = useActionState<LoginState, FormData>(loginAction, {});
  const invalid = !!state.error;
  return (
    <form action={action} aria-busy={pending} className="flex flex-col gap-4">
      {state.error && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-control border border-hold/30 bg-hold-bg p-3 text-sm font-medium text-hold"
        >
          <CircleAlert size={16} aria-hidden className="mt-0.5 shrink-0" />
          {state.error}
        </p>
      )}
      <label className="flex flex-col gap-1.5 text-[13px] font-medium text-ink">
        Usuario
        <span className="relative">
          <User size={17} aria-hidden className={icon} />
          <input
            name="username"
            defaultValue={state.username}
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            aria-invalid={invalid || undefined}
            className={field(invalid)}
          />
        </span>
      </label>
      <label className="flex flex-col gap-1.5 text-[13px] font-medium text-ink">
        Contraseña
        <span className="relative">
          <Lock size={17} aria-hidden className={icon} />
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            required
            aria-invalid={invalid || undefined}
            className={field(invalid)}
          />
        </span>
      </label>
      <button disabled={pending} className={`${btnPrimary} mt-1 h-12 w-full text-base`}>
        {pending ? (
          <>
            <LoaderCircle size={17} aria-hidden className="motion-safe:animate-spin" />
            Entrando…
          </>
        ) : (
          <>
            Entrar
            <ArrowRight size={17} aria-hidden />
          </>
        )}
      </button>
    </form>
  );
}
