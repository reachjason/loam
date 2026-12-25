"use client";

import { useEffect, useRef } from "react";
import { ArrowRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { useBeside } from "./use-beside";
import type { Footnote } from "./use-epub-reader";

/** A footnote, read right beside its marker without leaving the page. */
export function FootnoteCard({ note, onGo, onClose }: { note: Footnote; onGo: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const style = useBeside(ref, note.rect);

  // Presses inside the book already close it; this covers everything around the book.
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("pointerdown", down);
    return () => window.removeEventListener("pointerdown", down);
  }, [onClose]);

  return (
    <div
      ref={ref}
      style={style}
      role="dialog"
      aria-label={`Note ${note.label}`}
      className="fixed z-40 w-[min(360px,calc(100vw-20px))] rounded-2xl border border-border bg-card shadow-xl max-sm:!top-auto max-sm:right-2.5 max-sm:bottom-[max(0.625rem,env(safe-area-inset-bottom))] max-sm:!left-2.5 max-sm:w-auto"
    >
      <div className="max-h-[min(40vh,320px)] space-y-2 overflow-y-auto overscroll-contain px-4 pt-3.5 pb-1 font-serif text-[15px] leading-relaxed break-words">
        {note.text.map((para, i) => (
          <p key={i}>
            {para.map((r, j) => {
              const cls = cn(r.italic && "italic", r.bold && "font-semibold");
              return r.href ? (
                <a key={j} href={r.href} target="_blank" rel="noopener noreferrer" className={cn(cls, "underline underline-offset-2")}>
                  {r.text}
                </a>
              ) : (
                <span key={j} className={cls}>
                  {r.text}
                </span>
              );
            })}
          </p>
        ))}
      </div>
      <div className="flex items-center justify-between px-4 pt-1 pb-2.5 text-xs text-muted-foreground">
        <span>Note {note.label}</span>
        <button type="button" onClick={onGo} className="flex items-center gap-1 py-1 transition-colors hover:text-primary pointer-coarse:py-2.5">
          Go to note <ArrowRight className="size-3" />
        </button>
      </div>
    </div>
  );
}
