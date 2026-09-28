import Image from "next/image";

/**
 * ATLAS brand marks. Official artwork lives in docs/branding/source; the web copies in
 * public/brand are only cropped and downscaled (never recolored or deformed); atlas-logo.png
 * also has its white background made transparent. The artwork is dark navy: always place it
 * on a light surface.
 */
export const PRODUCT_NAME = "ATLAS";
export const PRODUCT_FULL_NAME = "ATLAS — Manufacturing Traceability";

/** Full lockup (isotype + ATLAS + Manufacturing Traceability) for roomy, light surfaces. */
export function AtlasLogo({ width = 280 }: { width?: number }) {
  return (
    <Image
      src="/brand/atlas-logo.png"
      alt={PRODUCT_FULL_NAME}
      width={width}
      height={Math.round((width * 441) / 640)}
      priority
      unoptimized
    />
  );
}

/** Isotype only, for tight spots (header on phones, collapsed nav). */
export function AtlasMark({ size = 28 }: { size?: number }) {
  // Keeps the artwork's own aspect ratio (≈1.51:1) inside a small white tile.
  return (
    <span
      className="inline-flex items-center justify-center rounded bg-white"
      style={{ height: size, width: Math.round(size * 1.3), padding: 3 }}
    >
      <Image
        src="/brand/atlas-isotipo.png"
        alt={PRODUCT_NAME}
        width={Math.round((size - 6) * 1.51)}
        height={size - 6}
        unoptimized
        style={{ width: "100%", height: "auto" }}
      />
    </span>
  );
}
