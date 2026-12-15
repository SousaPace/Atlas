"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { TICKET_VIEW_MM } from "@/infrastructure/printing/ticket-layout";

/** 1 CSS mm = 96 / 25.4 px: the label's natural size on screen. */
const PX_PER_MM = 96 / 25.4;
const LABEL_W = TICKET_VIEW_MM.width * PX_PER_MM;
const LABEL_H = TICKET_VIEW_MM.height * PX_PER_MM;
/** The slot is a little wider than the label on each side, and the label rests this far below it. */
const SLOT_OVERHANG = 14;
const SLOT_HEIGHT = 10;
const REST_GAP = 14;
/** Room under the label so its ring and shadow are not clipped at rest. */
const BOTTOM_PAD = 12;
/** Once the label is gone the frame shrinks to this (room for `after`), so nothing below floats. */
const DONE_HEIGHT = 150;

/**
 * idle     full label under the slot (preview)
 * feeding  the label rises into the slot at a constant speed (`durationMs` for its whole length)
 * stopped  frozen where it was (error mid-print); the parent goes back to idle to restore it
 * done     the label is gone into the slot; `after` (e.g. a check) shows in its place
 */
export type SlotPhase = "idle" | "feeding" | "stopped" | "done";

/**
 * Print microinteraction: a minimal horizontal slot ABSORBS the label (it never comes out of it),
 * while the physical Zebra pushes the real one out. Linear motion only: no fade, scale, rotation
 * or bounce; the label keeps its size and the motion ends when its last edge crosses the slot.
 * The window below the slot clips (overflow hidden) whatever has passed the slot's center line.
 *
 * Purely visual: it knows nothing about printing. The parent decides each phase from the REAL
 * print state (see /demo/impresion-etiqueta). With prefers-reduced-motion the label does not move:
 * it stays visible while feeding and disappears at once when done.
 */
export function LabelPrintSlot({
  phase,
  durationMs,
  onFed,
  children,
  after,
}: {
  phase: SlotPhase;
  /** Time for the label's full length to cross the slot (length ÷ print speed). */
  durationMs: number;
  /** Called once when the last edge crosses the slot (not called when stopped). */
  onFed?: () => void;
  /** The label itself, at its natural 150 × 100 mm (landscape) size (e.g. <TicketLabel/>). */
  children: ReactNode;
  /** Shown centered under the slot once the label is gone. */
  after?: ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLDivElement>(null);
  const anim = useRef<Animation | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onFedRef = useRef(onFed);
  useEffect(() => {
    onFedRef.current = onFed;
  }, [onFed]);

  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const fit = () => setScale(Math.min(1, (el.clientWidth - 2 * SLOT_OVERHANG) / LABEL_W));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const w = LABEL_W * scale;
  const h = LABEL_H * scale;
  const travel = REST_GAP + h; // from rest until the bottom edge crosses the slot's center line
  // Read by the animation effect without restarting it: a resize mid-print must not replay it.
  const geometry = useRef({ travel, h });
  useEffect(() => {
    geometry.current = { travel, h };
  }, [travel, h]);

  useEffect(() => {
    const el = label.current;
    if (!el) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const clearTimer = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
    if (phase === "feeding") {
      const { travel, h } = geometry.current;
      clearTimer();
      anim.current?.cancel();
      // Same speed over the rest gap as over the label: total = (gap + length) ÷ speed.
      const total = (durationMs * travel) / h;
      if (reduced) {
        timer.current = setTimeout(() => onFedRef.current?.(), total);
        return;
      }
      const a = el.animate(
        [{ transform: "translateY(0)" }, { transform: `translateY(${-travel}px)` }],
        { duration: total, easing: "linear", fill: "forwards" },
      );
      a.onfinish = () => onFedRef.current?.();
      anim.current = a;
    } else if (phase === "stopped") {
      clearTimer();
      anim.current?.pause();
    } else if (phase === "idle") {
      clearTimer();
      anim.current?.cancel();
      anim.current = null;
      el.style.visibility = "";
    } else if (!anim.current) {
      // "done" without motion (reduced motion): the label just disappears. With motion, the
      // finished animation already holds it above the slot.
      el.style.visibility = "hidden";
    }
  }, [phase, durationMs]);

  useEffect(
    () => () => {
      anim.current?.cancel();
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const gone = phase === "done";
  return (
    <div ref={frame} className="w-full">
      <div
        // Printing (window.print) shows the bare label at 1:1, wherever the animation is.
        className="relative mx-auto print:!h-auto print:!w-auto"
        style={{
          width: w + 2 * SLOT_OVERHANG,
          height: gone ? DONE_HEIGHT : SLOT_HEIGHT / 2 + REST_GAP + h + BOTTOM_PAD,
        }}
      >
        {/* the slot: only a groove, no printer drawn; inner shadow gives it depth */}
        <div
          aria-hidden
          data-print-slot
          className="absolute inset-x-0 top-0 z-10 rounded-full print:hidden bg-brand-dark shadow-[inset_0_3px_4px_rgb(0_0_0/0.65),inset_0_-1px_0_rgb(255_255_255/0.08)]"
          style={{ height: SLOT_HEIGHT }}
        />
        {/* clip window: its top edge is the slot's center line */}
        <div
          className="absolute inset-x-0 bottom-0 overflow-hidden print:static print:overflow-visible"
          style={{ top: SLOT_HEIGHT / 2 }}
        >
          <div
            ref={label}
            data-print-label
            className="absolute print:!visible print:static print:!h-auto print:!w-auto print:![transform:none]"
            style={{
              left: SLOT_OVERHANG,
              top: REST_GAP,
              width: w,
              height: h,
            }}
          >
            <div
              className="print:![transform:none]"
              style={{ transform: `scale(${scale})`, transformOrigin: "top left" }}
            >
              {children}
            </div>
          </div>
          {gone && after && (
            <div
              className="absolute inset-x-0 flex justify-center print:hidden"
              style={{ top: REST_GAP + 24 }}
            >
              {after}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
