"use client";

import { useLayoutEffect, useState, type RefObject } from "react";

const GAP = 10;

export type Box = { top: number; bottom: number; left: number; right: number };

/** Places a fixed card next to a passage: below it if there's room, otherwise above; never covering it. */
export function useBeside(ref: RefObject<HTMLElement | null>, rect: Box, mode?: string) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  // Re-place the card when its content grows (a lookup arriving).
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, mode]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const h = el.offsetHeight;
    const w = el.offsetWidth;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const below = rect.bottom + GAP;
    const top = below + h <= vh - GAP ? below : Math.max(GAP, rect.top - GAP - h);
    const center = (rect.left + rect.right) / 2;
    const left = Math.min(Math.max(GAP, center - w / 2), vw - w - GAP);
    setPos({ top, left });
  }, [ref, rect, mode, height]);

  return pos ?? { top: -9999, left: -9999 };
}
