import "server-only";

/**
 * The warehouse screens are on only where the warehouse tables exist and the cut-over from Argos
 * happened (ALMACEN_CAPTURA=1). Until then Argos keeps capturing and Atlas shows nothing of it.
 */
export function warehouseEnabled(): boolean {
  return process.env.ALMACEN_CAPTURA === "1";
}
