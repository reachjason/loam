import type { NavItem } from "epubjs";

export const INK = { light: "#3a2e24", dark: "#e6dccb" } as const;
export const FONT_STEPS = [85, 95, 105, 115, 125, 140, 160];
export const LINE_STEPS = [1.4, 1.55, 1.65, 1.8, 2];
export const IDLE_MS = 2200;

export const AUDIO_SHORTCUTS: [string, string][] = [
  ["K", "Play / pause"],
  ["⇧←  ⇧→", "Back 15s / forward 30s"],
  ["⇧[  ⇧]", "Previous / next audio chapter"],
  [",  .", "Slower / faster"],
  ["L", "Listen tab"],
];

export const SHORTCUTS: [string, string][] = [
  ["← →  or  Space ⇧Space", "Previous / next page"],
  ["[  ]", "Previous / next chapter"],
  ["/  or  ⌘F", "Search this book"],
  ["C", "Contents"],
  ["W", "Notes (select text first to quote it)"],
  ["D", "Look up selected text"],
  ["W  G", "In a lookup: open Wikipedia / Google"],
  ["P", "Show / hide progress"],
  ["−  =", "Smaller / larger text"],
  ["N", "Parchment / night"],
  ["Esc", "Close panel · back to where you were after search or a link"],
  ["?", "Shortcuts"],
];

export type Panel = "toc" | "search" | "notes" | "listen" | "type" | "keys";

/** A table-of-contents entry, resolved to its spine section and optional #anchor. */
export type Entry = { label: string; href: string; depth: number; spine: number; hash: string | null };

/** Contents labels as shown; some EPUBs have "€" where a capital E belongs ("Second €dition"). */
const cleanLabel = (s: string) => s.trim().replace(/€(?=\p{L})/gu, "E");

export function flatten(items: NavItem[], depth = 0): { label: string; href: string; depth: number }[] {
  return items.flatMap((i) => [{ label: cleanLabel(i.label), href: i.href, depth }, ...flatten(i.subitems ?? [], depth + 1)]);
}

/** Next value up/down a fixed scale, tolerating a current value that isn't on it. */
export function step<T>(arr: readonly T[], cur: T, dir: 1 | -1): T {
  const i = arr.indexOf(cur);
  const base = i === -1 ? arr.findIndex((v) => v > cur) : i;
  return arr[Math.max(0, Math.min(arr.length - 1, (base === -1 ? arr.length - 1 : base) + dir))];
}
