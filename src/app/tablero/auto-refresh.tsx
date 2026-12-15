"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { formatTime } from "@/ui/format";

/**
 * Keeps a TV board current: re-renders the server page every `seconds` (keeps the URL, so a
 * board opened with its token keeps it) and shows the wall clock plus when data was read.
 */
export function AutoRefresh({ seconds, generatedAt }: { seconds: number; generatedAt: string }) {
  const router = useRouter();
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const clock = setInterval(tick, 10_000);
    const refresh = setInterval(() => router.refresh(), seconds * 1000);
    return () => {
      clearInterval(clock);
      clearInterval(refresh);
    };
  }, [router, seconds]);
  const stale = now && now.getTime() - new Date(generatedAt).getTime() > seconds * 3 * 1000;
  return (
    <span className="tabular text-right leading-tight">
      <span className="block text-3xl font-semibold text-ink">{now ? formatTime(now) : "—"}</span>
      <span
        className={stale ? "block text-sm font-semibold text-hold" : "block text-sm text-ink-3"}
      >
        {stale ? "Sin conexión · datos de las " : "Datos de las "}
        {formatTime(generatedAt)}
      </span>
    </span>
  );
}
