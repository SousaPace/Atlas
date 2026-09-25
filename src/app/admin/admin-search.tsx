"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

/** Global search: Load ID, Shop Order, Part Number or a scanned QR/barcode (with or without Enter). */
export function AdminSearch({ initial = "" }: { initial?: string }) {
  const router = useRouter();
  const [q, setQ] = useState(initial);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const go = (value: string) => {
    if (timer.current) clearTimeout(timer.current);
    if (value.trim()) router.push(`/admin/buscar?q=${encodeURIComponent(value.trim())}`);
  };
  return (
    <form
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        go(q);
      }}
      className="flex gap-1"
    >
      <input
        aria-label="Buscar carga, Shop Order o número de parte"
        value={q}
        onChange={(e) => {
          const v = e.target.value;
          setQ(v);
          if (timer.current) clearTimeout(timer.current);
          if (/^\s*(RETURN\W?)?LOAD\W?\d{6,}(\W?R\d+)*\s*$/i.test(v))
            timer.current = setTimeout(() => go(v), 150);
        }}
        placeholder="Buscar: LOAD-000123, SO, PN o escanear…"
        className="h-9 w-80 rounded border-2 border-ink bg-white px-2 font-mono text-sm"
      />
      <button className="h-9 rounded bg-brand px-3 text-sm font-bold text-brand-ink">Buscar</button>
    </form>
  );
}
