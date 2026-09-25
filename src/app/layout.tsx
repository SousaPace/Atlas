import type { Metadata, Viewport } from "next";
import "./globals.css";
import { DataModeBanner } from "@/ui/data-mode-banner";

export const metadata: Metadata = {
  title: { default: "ATLAS — Manufacturing Traceability", template: "%s · ATLAS" },
  description: "ATLAS — Manufacturing Traceability: trazabilidad e inventario de cargas de planta",
  applicationName: "ATLAS",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#12324f",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="es" className="h-full">
      <body className="flex min-h-full flex-col antialiased">
        <DataModeBanner />
        {children}
      </body>
    </html>
  );
}
