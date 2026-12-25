"use client";

import { useEffect, useRef } from "react";

import { Headphones, Play } from "lucide-react";
import { formatTime } from "@/lib/audio";
import { cn } from "@/lib/utils";
import type { Entry } from "./config";
import { Sheet } from "./sheet";

export function ContentsPanel({
  toc,
  current,
  onPick,
  onClose,
  audioStart,
  narrating = -1,
  onListen,
}: {
  toc: Entry[];
  current: number;
  onPick: (i: number) => void;
  onClose: () => void;
  /** Start time in the audiobook for entries with a matching audio chapter. */
  audioStart?: (i: number) => number | null;
  /** Entry the narrator is in, or -1. */
  narrating?: number;
  /** Read this chapter and play the audiobook from it. */
  onListen?: (i: number) => void;
}) {
  // Bring the current chapter into view once, when the panel opens (not on every update while audio plays).
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    navRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "center" });
  }, []);

  return (
    <Sheet title="Contents" variant="side" onClose={onClose}>
      <nav ref={navRef} className="flex-1 overflow-y-auto overscroll-contain px-2 pb-6">
        {toc.map((t, i) => {
          const start = audioStart?.(i) ?? null;
          return (
            <div
              key={`${t.href}-${i}`}
              className={cn(
                "flex items-center gap-1 rounded-lg transition-colors",
                i === current ? "bg-secondary" : "hover:bg-muted",
              )}
            >
              <button
                type="button"
                aria-current={i === current ? "true" : undefined}
                onClick={() => onPick(i)}
                style={{ paddingLeft: `${0.75 + t.depth}rem` }}
                className={cn(
                  "flex min-h-10 min-w-0 flex-1 items-center gap-2 py-2 pr-2 text-left text-sm pointer-coarse:min-h-12",
                  i === current ? "font-medium text-primary" : "text-foreground/80",
                )}
              >
                <span className="flex-1">{t.label}</span>
                {i === narrating && <Headphones aria-label="Narrator is here" className="size-3.5 shrink-0 text-primary" />}
                {i === current && <span className="text-[10px] font-normal tracking-wide text-muted-foreground uppercase">Reading</span>}
              </button>
              {start != null && onListen && (
                <button
                  type="button"
                  onClick={() => onListen(i)}
                  title="Read and listen from here"
                  aria-label={`Read and listen from ${t.label}`}
                  className="mr-1 flex shrink-0 items-center gap-1 rounded-full px-2 py-1 font-mono text-[11px] text-muted-foreground tabular-nums transition-colors hover:bg-primary hover:text-primary-foreground pointer-coarse:py-2"
                >
                  <Play className="size-3" />
                  {formatTime(start)}
                </button>
              )}
            </div>
          );
        })}
      </nav>
    </Sheet>
  );
}
