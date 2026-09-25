import type { NextConfig } from "next";

const pollMs = Number(process.env.NEXT_WATCH_POLL_MS);

const nextConfig: NextConfig = {
  // Lets e2e tests build into their own folder without clashing with `next dev`.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  poweredByHeader: false,
  // Opt-in polling for file systems without change events (repo on /mnt/c under WSL).
  ...(pollMs > 0 ? { watchOptions: { pollIntervalMs: pollMs } } : {}),
};

export default nextConfig;
