"use client";

import { useEffect, useRef, useState } from "react";
import { parseScannedCode } from "@/domain/ids";
import { IconCamera } from "./icons";

/**
 * Accepts load codes from:
 *  - HID scanners that type + Enter (or Tab),
 *  - HID scanners that send NO terminator: a complete code followed by a short idle gap
 *    auto-submits,
 *  - manual typing (Enter / button),
 *  - phone camera via the BarcodeDetector API when available (needs HTTPS or localhost).
 */
const IDLE_SUBMIT_MS = 150;
// Complete code, optionally a derived one (…-R1, RETURN-…). A scanner still typing "-R1" keeps
// resetting the idle timer, so a partial code is never submitted early.
const FULL_CODE = /^\s*(RETURN\W?)?LOAD\W?\d{6,}(\W?R\d+)*\s*$/i;

type Props = {
  onScan: (code: string) => void;
  label?: string;
  /** Visually hide the label when the page title already says it. */
  hideLabel?: boolean;
  autoFocus?: boolean;
  disabled?: boolean;
};

export function ScanInput({
  onScan,
  label = "Escanear carga",
  hideLabel,
  autoFocus = true,
  disabled,
}: Props) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [camera, setCamera] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cameraSupported = useCameraSupport();

  function submit(raw: string) {
    if (timer.current) clearTimeout(timer.current);
    const code = parseScannedCode(raw);
    if (!code) {
      setError(raw.trim() ? `"${raw.trim()}" no es un código de carga.` : null);
      setValue("");
      inputRef.current?.focus();
      return;
    }
    setError(null);
    setValue("");
    onScan(code);
  }

  function onChange(v: string) {
    setValue(v);
    setError(null);
    if (timer.current) clearTimeout(timer.current);
    if (FULL_CODE.test(v)) timer.current = setTimeout(() => submit(v), IDLE_SUBMIT_MS);
  }

  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor="scan" className={hideLabel ? "sr-only" : "text-sm font-semibold text-ink-2"}>
        {label}
      </label>
      <div className="flex gap-2">
        <input
          id="scan"
          ref={inputRef}
          value={value}
          disabled={disabled}
          autoFocus={autoFocus}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              submit(value);
            }
          }}
          inputMode="text"
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="LOAD-000000"
          className="h-16 min-w-0 flex-1 rounded-control border border-line-strong bg-panel px-3 font-mono text-2xl font-semibold uppercase"
        />
        <button
          type="button"
          disabled={disabled || !value.trim()}
          onClick={() => submit(value)}
          className="h-16 rounded bg-brand px-4 text-lg font-semibold text-brand-ink disabled:opacity-40"
        >
          IR
        </button>
      </div>
      {cameraSupported && (
        <button
          type="button"
          onClick={() => setCamera(true)}
          className="h-12 rounded-control border border-line-strong bg-panel font-semibold text-brand"
        >
          <IconCamera className="mr-2 align-[-0.1em]" />
          Usar cámara
        </button>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-control border border-hold/30 bg-hold-bg p-2 font-semibold text-hold"
        >
          {error}
        </p>
      )}
      {camera && (
        <CameraScanner
          onClose={() => setCamera(false)}
          onDetect={(raw) => {
            setCamera(false);
            submit(raw);
          }}
        />
      )}
    </div>
  );
}

type Detector = { detect: (src: HTMLVideoElement) => Promise<{ rawValue: string }[]> };
type DetectorCtor = new (opts: { formats: string[] }) => Detector;

function useCameraSupport() {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only capability check
    setOk(
      "BarcodeDetector" in window &&
        !!navigator.mediaDevices?.getUserMedia &&
        window.isSecureContext,
    );
  }, []);
  return ok;
}

function CameraScanner({
  onDetect,
  onClose,
}: {
  onDetect: (v: string) => void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    let handle: ReturnType<typeof setInterval> | null = null;
    const Ctor = (window as unknown as { BarcodeDetector: DetectorCtor }).BarcodeDetector;
    const detector = new Ctor({ formats: ["qr_code", "code_128"] });

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "environment" } })
      .then(async (s) => {
        stream = s;
        if (stopped || !videoRef.current) return;
        videoRef.current.srcObject = s;
        await videoRef.current.play();
        handle = setInterval(async () => {
          if (!videoRef.current) return;
          try {
            const found = await detector.detect(videoRef.current);
            const hit = found.find((f) => parseScannedCode(f.rawValue));
            if (hit) onDetect(hit.rawValue);
          } catch {
            /* frame not ready */
          }
        }, 250);
      })
      .catch(() => setError("No se pudo abrir la cámara. Revisa los permisos."));

    return () => {
      stopped = true;
      if (handle) clearInterval(handle);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onDetect]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black">
      <video ref={videoRef} playsInline muted className="min-h-0 flex-1 object-cover" />
      {error && <p className="bg-hold p-3 text-center font-semibold text-white">{error}</p>}
      <button onClick={onClose} className="h-16 bg-panel text-lg font-semibold">
        Cerrar cámara
      </button>
    </div>
  );
}
