import { TriangleAlert } from "lucide-react";

/** Never mix MOCK and REAL silently: simulated data is flagged on every screen. */
export function DataModeBanner() {
  const mode = process.env.DATA_MODE === "REAL" ? "REAL" : "MOCK";
  if (mode === "REAL") return null;
  return (
    <div
      role="status"
      className="flex min-h-6 items-center justify-center gap-1.5 bg-mock-bg px-3 py-0.5 text-center text-xs font-semibold tracking-wide text-mock uppercase print:hidden"
    >
      <TriangleAlert size={14} aria-hidden className="shrink-0" />
      Datos simulados (MOCK) — no usar para decisiones reales
    </div>
  );
}
