import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Lets e2e tests build into their own folder without clashing with `next dev`.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  poweredByHeader: false,
};

export default nextConfig;
