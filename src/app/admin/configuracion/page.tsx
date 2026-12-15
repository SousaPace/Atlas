import type { Metadata } from "next";
import { ExternalLink } from "lucide-react";
import { olympusUrl } from "@/infrastructure/config/olympus";
import { btnPrimary, PageHeader, Panel } from "@/ui/kit";

export const metadata: Metadata = { title: "Configuración en OLYMPUS" };
export const dynamic = "force-dynamic";

/**
 * Configuration moved to OLYMPUS (OLY-021). This page only remains so old links and bookmarks
 * (any ?tab=) land on a clear notice. OLYMPUS writes through POST /api/v1/admin/config/{command}.
 */
export default function ConfigMovedPage() {
  const url = olympusUrl();
  return (
    <>
      <PageHeader title="La configuración de ATLAS ahora se administra en OLYMPUS" />
      <Panel className="max-w-2xl" bodyClassName="flex flex-col items-start gap-3 p-4">
        <p className="text-sm text-ink">
          Números de parte, precios y rutas, procesos, metas, motivos, turnos, impresión y cuentas
          de usuario se cambian allí. ATLAS usa esos datos igual que siempre.
        </p>
        {url ? (
          <a href={url} className={btnPrimary}>
            Ir a OLYMPUS
            <ExternalLink size={14} aria-hidden />
          </a>
        ) : (
          <p className="text-xs text-ink-3">Pide a tu administrador la dirección de OLYMPUS.</p>
        )}
      </Panel>
    </>
  );
}
