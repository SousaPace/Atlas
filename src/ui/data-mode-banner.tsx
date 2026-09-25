/** Never mix MOCK and REAL silently: simulated data is flagged on every screen. */
export function DataModeBanner() {
  const mode = process.env.DATA_MODE === "REAL" ? "REAL" : "MOCK";
  if (mode === "REAL") return null;
  return (
    <div
      role="status"
      className="bg-mock-bg px-3 py-1 text-center text-xs font-bold tracking-wide text-mock uppercase print:hidden"
    >
      Datos simulados (MOCK) — no usar para decisiones reales
    </div>
  );
}
