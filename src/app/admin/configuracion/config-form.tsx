"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { uuidv4 } from "@/ui/uuid";
import { configCommandAction, type ConfigCommand } from "./actions";
import { useReadOnly } from "@/ui/read-only";
import { btnDangerSolid, btnPrimary, inputClass } from "@/ui/kit";

export type Field = {
  name: string;
  label: string;
  type?: "text" | "number" | "select" | "date" | "checkbox" | "password" | "textarea";
  options?: { value: string; label: string }[];
  /** Initial value (as text; "true"/"false" for checkboxes). */
  value?: string;
  required?: boolean;
  placeholder?: string;
  /** How an empty value is sent: null (default for optional fields) or omitted. */
  emptyAs?: "null" | "omit";
  help?: string;
};

const control = inputClass;

/**
 * Small form bound to one configuration command. Fixed values (ids) go in `fixed`; the server
 * re-validates everything. One clientActionId per attempt makes retries safe.
 */
export function ConfigForm({
  command,
  fields,
  fixed = {},
  submitLabel,
  tone = "brand",
  confirm,
  compact = false,
}: {
  command: ConfigCommand;
  fields: Field[];
  fixed?: Record<string, unknown>;
  submitLabel: string;
  tone?: "brand" | "danger";
  /** Text shown in a confirmation dialog before sending (irreversible or sensitive changes). */
  confirm?: string;
  compact?: boolean;
}) {
  const readOnly = useReadOnly();
  const router = useRouter();
  const initial = Object.fromEntries(fields.map((f) => [f.name, f.value ?? ""]));
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const actionId = useRef<string | null>(null);

  function payload() {
    const out: Record<string, unknown> = { ...fixed };
    for (const f of fields) {
      const v = values[f.name] ?? "";
      if (f.type === "checkbox") out[f.name] = v === "true";
      else if (v === "") {
        if (f.emptyAs !== "omit") out[f.name] = null;
      } else if (f.type === "number") out[f.name] = Number(v);
      else out[f.name] = v;
    }
    return out;
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    const missing = fields.find((f) => f.required && !(values[f.name] ?? "").trim());
    if (missing) return setMsg({ ok: false, text: `Falta: ${missing.label}.` });
    if (confirm && !window.confirm(confirm)) return;
    const data = { clientActionId: (actionId.current ??= uuidv4()), ...payload() };
    start(async () => {
      try {
        const res = await configCommandAction(command, data);
        actionId.current = null;
        if (!res.ok) {
          if (res.error.code === "UNAUTHENTICATED") return router.push("/login?expired=1");
          return setMsg({ ok: false, text: res.error.message });
        }
        setMsg({ ok: true, text: "Guardado." });
        setValues(initial);
        router.refresh();
      } catch {
        // Unknown outcome: keep the same id so a retry cannot apply the change twice.
        setMsg({ ok: false, text: "Sin respuesta del servidor. Reintentar es seguro." });
      }
    });
  }

  if (readOnly) return null; // ADMIN_READONLY: no actions
  return (
    <form
      onSubmit={submit}
      className={`flex flex-wrap items-end ${compact ? "gap-2" : "gap-x-3 gap-y-2"}`}
    >
      {fields.map((f) => (
        <label
          key={f.name}
          className={`flex flex-col gap-1 text-xs font-medium text-ink-3 ${f.type === "textarea" ? "w-full" : ""}`}
        >
          {f.label}
          {f.required ? " *" : ""}
          {f.type === "select" ? (
            <select
              value={values[f.name]}
              onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
              className={`${control} font-normal normal-case text-ink`}
            >
              {f.options?.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          ) : f.type === "checkbox" ? (
            <input
              type="checkbox"
              checked={values[f.name] === "true"}
              onChange={(e) => setValues({ ...values, [f.name]: String(e.target.checked) })}
              className="size-6"
            />
          ) : f.type === "textarea" ? (
            <textarea
              value={values[f.name]}
              onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
              rows={2}
              placeholder={f.placeholder}
              className="rounded-control border border-line-strong bg-panel p-2 text-sm font-normal normal-case text-ink"
            />
          ) : (
            <input
              type={f.type ?? "text"}
              value={values[f.name]}
              onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
              placeholder={f.placeholder}
              inputMode={f.type === "number" ? "decimal" : undefined}
              autoComplete={f.type === "password" ? "new-password" : "off"}
              className={`${control} font-normal normal-case text-ink`}
            />
          )}
          {f.help && <span className="font-normal normal-case text-ink-3">{f.help}</span>}
        </label>
      ))}
      <button disabled={pending} className={tone === "danger" ? btnDangerSolid : btnPrimary}>
        {pending ? "Guardando…" : submitLabel}
      </button>
      {msg && (
        <span role="status" className={`text-sm font-semibold ${msg.ok ? "text-ok" : "text-hold"}`}>
          {msg.text}
        </span>
      )}
    </form>
  );
}
