"use client";

import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { btnPrimary, inputClass } from "@/ui/kit";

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
      className="flex gap-1.5"
    >
      <span className="relative">
        <Search
          size={15}
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3"
        />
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
          className={`${inputClass} w-64 pl-8 font-mono text-[13px] sm:w-80`}
        />
      </span>
      <button className={btnPrimary}>Buscar</button>
    </form>
  );
}
