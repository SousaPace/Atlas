"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { ScanInput } from "@/ui/scan-input";

export function ScanToLoad({
  label,
  hideLabel,
  autoFocus = true,
}: {
  label?: string;
  hideLabel?: boolean;
  autoFocus?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <div className="relative">
      <ScanInput
        label={label}
        hideLabel={hideLabel}
        autoFocus={autoFocus}
        disabled={pending}
        onScan={(code) => start(() => router.push(`/piso/carga/${code}`))}
      />
      {pending && <p className="mt-2 font-semibold text-wait">Buscando carga…</p>}
    </div>
  );
}
