import Image from "next/image";

/**
 * ATLAS brand marks. Official artwork lives in docs/branding/source; the web copies are only
 * cropped and downscaled (never recolored or redrawn). The artwork is black + Argos-ish blue on a
 * transparent background: always place it on a light surface.
 */
export const PRODUCT_NAME = "ATLAS";
export const PRODUCT_FULL_NAME = "ATLAS — Manufacturing Traceability";

/**
 * ATLAS lockup (2026-12-08 logo): the letters with "by Orion Castings" underneath, as drawn in
 * docs/branding/source/atlas-logo-2026-12.png. public/brand/atlas-lockup.png is that file cropped
 * to the ink (830 × 250). `className` sets the width. Decorative inside a link: the link carries
 * the name.
 */
export function AtlasBrandLockup({ className = "w-[150px]" }: { className?: string }) {
  return (
    <Image
      src="/brand/atlas-lockup.png"
      alt=""
      aria-hidden
      width={830}
      height={250}
      priority
      unoptimized
      className={`${className} h-auto max-w-none`}
    />
  );
}
