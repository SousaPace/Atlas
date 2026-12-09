import Image from "next/image";

/**
 * ATLAS brand marks. Official artwork lives in docs/branding/source; the web copies are only
 * cropped and downscaled (never recolored or redrawn). The artwork is navy + blue (white background
 * keyed out to transparent): always place it on a light surface.
 */
export const PRODUCT_NAME = "ATLAS";
export const PRODUCT_FULL_NAME = "ATLAS — Manufacturing Traceability";

/** Intrinsic size of LOCKUP_SRC: the aspect ratio every rendered width keeps. */
const LOCKUP = { width: 1000, height: 238 };
/**
 * Dated file name: a new logo gets a new URL, so no browser or dev-server cache can keep showing
 * the previous artwork under the same path (seen 2026-12-09: a long-lived tab showed the old logo).
 */
const LOCKUP_SRC = "/brand/atlas-lockup-2026-12-09.png";

/**
 * ATLAS lockup (2026-12-09 logo): the letters with "by Orion Castings" underneath, as drawn in
 * docs/branding/source/atlas-logo-2026-12-09.png. The web file is that artwork with the white
 * background made transparent, cropped to the ink and downscaled (1000 × 238).
 *
 * `width` is the largest rendered width in px and is written to the <img> width/height attributes,
 * so even without the stylesheet (stale HMR, CSS not loaded yet) the logo cannot render at its
 * 1000 px intrinsic size over the page. `className` may only narrow it (e.g. on phones).
 * Decorative inside a link: the link carries the name.
 */
export function AtlasBrandLockup({ width, className }: { width: number; className?: string }) {
  return (
    <Image
      src={LOCKUP_SRC}
      alt=""
      aria-hidden
      width={width}
      height={Math.round((width * LOCKUP.height) / LOCKUP.width)}
      priority
      unoptimized
      className={className ? `${className} h-auto` : "h-auto"}
    />
  );
}
