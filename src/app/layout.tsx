import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { DataModeBanner } from "@/ui/data-mode-banner";

// Same type as Argos, served from this app (src/app/fonts): no CDN, works on the plant network
// without internet.
const inter = localFont({
  src: [
    { path: "./fonts/inter-latin-wght-normal.woff2", weight: "100 900", style: "normal" },
    { path: "./fonts/inter-latin-ext-wght-normal.woff2", weight: "100 900", style: "normal" },
  ],
  variable: "--font-inter",
  display: "swap",
});
const plexMono = localFont({
  src: [
    { path: "./fonts/ibm-plex-mono-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/ibm-plex-mono-latin-500-normal.woff2", weight: "500", style: "normal" },
    { path: "./fonts/ibm-plex-mono-latin-600-normal.woff2", weight: "600", style: "normal" },
  ],
  variable: "--font-plex-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: { default: "ATLAS — Manufacturing Traceability", template: "%s · ATLAS" },
  description: "ATLAS — Manufacturing Traceability: trazabilidad e inventario de cargas de planta",
  applicationName: "ATLAS",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#ffffff",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="es" className={`h-full ${inter.variable} ${plexMono.variable}`}>
      <body className="flex min-h-full flex-col antialiased">
        <DataModeBanner />
        {children}
      </body>
    </html>
  );
}
