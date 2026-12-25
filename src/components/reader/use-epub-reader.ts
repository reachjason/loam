"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { Book as EpubBook, Contents, EpubCFI, Location, Rendition } from "epubjs";
import {
  getBook,
  getBookFile,
  getLocations,
  loadPrefs,
  saveLocations,
  savePrefs,
  saveProgress,
  type Book,
  type Progress,
  type ReaderPrefs,
} from "@/lib/library";
import { readExtensionlessPages } from "@/lib/epub-fix";
import { NOTE_ATTR, markerKind, readNote, tagMarkers, type NoteText } from "@/lib/footnotes";
import { INK, flatten, type Entry } from "./config";
import type { Box } from "./use-beside";

/** Events coming from inside the book's iframe. Read through a ref so the latest handlers are used. */
export type FrameEvents = {
  key: (e: KeyboardEvent) => void;
  /** A tap, with its horizontal position as a fraction of the screen width (0 = left edge). */
  tap: (x: number) => void;
  activity: () => void;
  /** Text selected in the book (with its on-screen box), or null when the selection goes away. */
  select: (s: BookSelection | null) => void;
  /** A footnote marker was pressed, and its note found. */
  footnote: (n: Footnote) => void;
  /** Any other link to a place in this book. */
  link: (href: string) => void;
};

export type Footnote = { label: string; text: NoteText; href: string; rect: Box };

export type BookSelection = { cfi: string; quote: string; rect: Box };

const SWIPE_PX = 40;
const TAP_PX = 10;
const TAP_MS = 350;

/**
 * epub.js positions highlights once and only redraws them when the page frame resizes, so they
 * drift when text re-flows inside it (fonts loading, text settings). Redraw after layout settles.
 */
function redrawMarks(r: Rendition) {
  requestAnimationFrame(() => {
    const views = r.views() as unknown as { all?: () => { pane?: { render: () => void } }[] };
    for (const v of views.all?.() ?? []) v.pane?.render();
  });
}

/** Styles for every book page. Also written into each section before it's drawn (see `styleSection`). */
const BOOK_THEME: Record<string, Record<string, string>> = {
  body: {
    "font-family": '"Literata", Georgia, serif !important',
    background: "transparent !important",
    "text-rendering": "optimizeLegibility",
    "-webkit-font-smoothing": "antialiased",
    "hanging-punctuation": "first",
    "-webkit-tap-highlight-color": "transparent",
  },
  "p, li, blockquote, div, span": {
    "font-family": "inherit !important",
    "line-height": "inherit !important",
    color: "inherit !important",
  },
  a: { color: "inherit !important", "text-decoration-color": "rgba(120,100,70,.4) !important" },
  // Footnote markers: small and quiet, without pushing lines apart, but with room around them to press.
  [`[${NOTE_ATTR}]`]: {
    position: "relative",
    "font-family": "inherit !important",
    "font-size": "0.62em !important",
    "font-weight": "normal !important",
    "line-height": "0 !important",
    "vertical-align": "0.55em !important",
    "text-decoration": "none !important",
    opacity: "0.65",
    cursor: "pointer",
  },
  [`[${NOTE_ATTR}] *`]: {
    "font-family": "inherit !important",
    "font-size": "1em !important",
    "font-weight": "inherit !important",
    "line-height": "0 !important",
    "vertical-align": "baseline !important",
    "text-decoration": "none !important",
  },
  [`[${NOTE_ATTR}]::after`]: { content: '""', position: "absolute", top: "-0.9em", bottom: "-0.9em", left: "-0.5em", right: "-0.5em" },
  [`[${NOTE_ATTR}] a`]: { position: "relative", "z-index": "1" },
  "::selection": { background: "rgba(122,140,80,.28)" },
  img: { "max-width": "100% !important", "max-height": "90vh !important", "object-fit": "contain" },
};

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

const XHTML = "http://www.w3.org/1999/xhtml";

/**
 * epub.js shows a new section first and applies the theme and text settings after, so pages
 * visibly re-flow at every section change. Put the same styles in the document before it's drawn;
 * epub.js re-applying them afterwards then changes nothing.
 */
function styleSection(doc: Document, p: ReaderPrefs) {
  tagMarkers(doc);
  const head = doc.querySelector("head");
  if (head) {
    const link = doc.createElementNS(XHTML, "link");
    link.setAttribute("rel", "stylesheet");
    link.setAttribute("href", `${window.location.origin}/fonts/literata.css`);
    const style = doc.createElementNS(XHTML, "style");
    style.textContent = Object.entries(BOOK_THEME)
      .map(([sel, rules]) => `${sel} { ${Object.entries(rules).map(([k, v]) => `${k}: ${v};`).join(" ")} }`)
      .join("\n");
    head.append(link, style);
  }
  // Matches applyPrefs, which epub.js sets inline on <body>.
  const body = doc.querySelector("body") as HTMLElement | null;
  body?.style.setProperty("font-size", `${p.fontSize}%`);
  body?.style.setProperty("line-height", String(p.lineHeight), "important");
  body?.style.setProperty("color", INK[p.theme], "important");
}

/** The link under a press, including the space around a footnote marker. */
function linkAt(target: EventTarget | null): Element | null {
  const node = target as Node | null;
  const el = node?.nodeType === 1 ? (node as Element) : (node?.parentElement ?? null);
  return el?.closest("a[href]") ?? el?.closest(`[${NOTE_ATTR}]`)?.querySelector("a[href]") ?? null;
}

function applyPrefs(r: Rendition, p: ReaderPrefs) {
  r.themes.fontSize(`${p.fontSize}%`);
  r.themes.override("line-height", String(p.lineHeight), true);
  r.themes.override("color", INK[p.theme], true);
}

/**
 * Loads a book from the shelf into `viewRef`, and owns everything about the reading position:
 * the saved spot, the current chapter, progress, and text settings.
 */
export function useEpubReader(id: string, viewRef: RefObject<HTMLDivElement | null>, events: RefObject<FrameEvents>) {
  const bookRef = useRef<EpubBook | null>(null);
  const rendRef = useRef<Rendition | null>(null);
  const entriesRef = useRef<Entry[]>([]);
  const lastProgress = useRef<Progress | null>(null);
  /** The reading spot. Changes only when the reader moves, never because of re-layout. */
  const anchorRef = useRef<string | null>(null);
  const movedRef = useRef(false);
  /** The last move was a page turn: the new section already shows the right page, so don't re-display it. */
  const turnedRef = useRef(false);
  const pendingChapter = useRef<number | null>(null);
  const stickyChapter = useRef<{ idx: number; anchor: string | null } | null>(null);
  const cfiRef = useRef<EpubCFI | null>(null);

  const [meta, setMeta] = useState<Book | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "missing" | "error">("loading");
  const [toc, setToc] = useState<Entry[]>([]);
  const [chapterIdx, setChapterIdx] = useState(-1);
  const [pagesLeft, setPagesLeft] = useState<number | null>(null);
  const [percent, setPercent] = useState<number | null>(null);
  const [prefs, setPrefs] = useState<ReaderPrefs>(loadPrefs);
  /** The location index is built; positions can be turned into fractions of the book and back. */
  const [located, setLocated] = useState(false);

  const prefsRef = useRef(prefs);
  const chapterRef = useRef(chapterIdx);
  useEffect(() => {
    prefsRef.current = prefs;
    chapterRef.current = chapterIdx;
  }, [prefs, chapterIdx]);

  const flush = useCallback(() => {
    if (lastProgress.current) void saveProgress(id, lastProgress.current);
  }, [id]);

  const updatePrefs = useCallback((patch: Partial<ReaderPrefs>) => {
    const p = { ...prefsRef.current, ...patch };
    prefsRef.current = p;
    setPrefs(p);
    savePrefs(p);
    const r = rendRef.current;
    if (!r) return;
    const cfi = anchorRef.current ?? r.location?.start?.cfi;
    applyPrefs(r, p);
    if (cfi && (patch.fontSize || patch.lineHeight)) {
      turnedRef.current = false;
      void r.display(cfi).then(() => redrawMarks(r));
    }
    else redrawMarks(r);
  }, []);

  const next = useCallback(() => {
    movedRef.current = true;
    turnedRef.current = true;
    void rendRef.current?.next();
  }, []);
  const prev = useCallback(() => {
    movedRef.current = true;
    turnedRef.current = true;
    void rendRef.current?.prev();
  }, []);
  const jumpTo = useCallback((i: number) => {
    const target = entriesRef.current[i];
    if (!target) return;
    movedRef.current = true;
    turnedRef.current = false;
    pendingChapter.current = i;
    void rendRef.current?.display(target.href);
  }, []);
  const goChapter = useCallback((dir: 1 | -1) => jumpTo(chapterRef.current + dir), [jumpTo]);
  const goTo = useCallback((cfi: string) => {
    movedRef.current = true;
    turnedRef.current = false;
    stickyChapter.current = null;
    void rendRef.current?.display(cfi);
  }, []);

  /** Return to an exact earlier reading spot (kept as-is, not re-derived from the new layout). */
  const restore = useCallback((cfi: string) => {
    anchorRef.current = cfi;
    movedRef.current = false;
    turnedRef.current = false;
    stickyChapter.current = null;
    void rendRef.current?.display(cfi);
  }, []);

  /** Where a note written now belongs: the selected passage if there is one, otherwise the current page. */
  const capture = useCallback((): { cfi: string; quote: string | null; chapter: string | null } | null => {
    const r = rendRef.current;
    const cfi = anchorRef.current ?? r?.location?.start?.cfi;
    if (!r || !cfi) return null;
    const chapter = entriesRef.current[chapterRef.current]?.label ?? null;
    for (const c of r.getContents() as unknown as Contents[]) {
      const sel = c.window.getSelection();
      const text = sel?.toString().replace(/\s+/g, " ").trim();
      if (sel && text && sel.rangeCount) {
        const range = c.cfiFromRange(sel.getRangeAt(0));
        sel.removeAllRanges();
        return { cfi: range, quote: text, chapter };
      }
    }
    return { cfi, quote: null, chapter };
  }, []);

  const highlight = useCallback((cfi: string, onClick: () => void, className = "loam-hl") => {
    // Colors live in globals.css so they follow the reader's theme.
    rendRef.current?.annotations.highlight(cfi, {}, onClick, className, {});
  }, []);
  const unhighlight = useCallback((cfi: string) => rendRef.current?.annotations.remove(cfi, "highlight"), []);
  /** Position as a fraction of the whole text (0..1), or null until locations are ready. */
  const fractionOf = useCallback((cfi: string) => {
    const b = bookRef.current;
    return b?.locations.length() ? b.locations.percentageFromCfi(cfi) : null;
  }, []);
  /**
   * Position at a fraction of the text. Rounds down to the location at or before it
   * (epub.js's cfiFromPercentage rounds up, landing up to half a page ahead).
   */
  const cfiAt = useCallback((f: number) => {
    const loc = bookRef.current?.locations as unknown as { length: () => number; total: number; cfiFromLocation: (n: number) => string | -1 } | undefined;
    if (!loc?.length()) return null;
    const cfi = loc.cfiFromLocation(Math.floor(loc.total * Math.max(0, Math.min(1, f))));
    return cfi === -1 ? null : cfi;
  }, []);
  /** First and last position on the page(s) on screen. */
  const pageRange = useCallback(() => {
    const loc = rendRef.current?.location;
    return loc ? { start: anchorRef.current ?? loc.start.cfi, end: loc.end.cfi } : null;
  }, []);
  /** Every section of the book in reading order, without loading any of them. */
  const sectionList = useCallback(() => {
    const out: { index: number; cfiBase: string }[] = [];
    bookRef.current?.spine.each((sec: { index: number; cfiBase: string }) => out.push({ index: sec.index, cfiBase: sec.cfiBase }));
    return out;
  }, []);

  /**
   * Load one section, use it, and let it go again, so only what's needed right now stays in memory
   * (epub.js otherwise keeps every loaded section's document around).
   */
  const readSection = useCallback(
    async <T,>(index: number, fn: (doc: Document, toCfi: (r: Range) => string, el: (e: Element) => string) => T): Promise<T | null> => {
      const b = bookRef.current;
      const sec = b?.spine.get(index);
      if (!b || !sec) return null;
      try {
        const root = (await sec.load(b.load.bind(b))) as unknown as Element; // resolves to the root element
        return fn(
          root.ownerDocument,
          (r) => sec.cfiFromRange(r),
          (e) => sec.cfiFromElement(e),
        );
      } catch {
        return null;
      } finally {
        sec.unload();
      }
    },
    [],
  );

  /** A link inside the book was pressed: show its footnote if it's a marker, otherwise follow it. */
  const openLink = useCallback(
    async (a: Element, contents: Contents) => {
      const b = bookRef.current;
      const here = b?.spine.get(contents.sectionIndex);
      const frame = contents.window.frameElement?.getBoundingClientRect();
      if (!b || !here || !frame) return;
      const url = new URL(a.getAttribute("href")!, new URL(here.href, "http://book/"));
      const sec = b.spine.get(url.pathname.slice(1)) ?? b.spine.get(decode(url.pathname.slice(1)));
      if (!sec) return;
      const href = sec.href + url.hash;
      const marker = url.hash.length > 1 ? markerKind(a) : null;
      if (marker) {
        const r = a.getBoundingClientRect();
        const rect = { top: r.top + frame.top, bottom: r.bottom + frame.top, left: r.left + frame.left, right: r.right + frame.left };
        const id = decode(url.hash.slice(1));
        const spot = rendRef.current?.location?.start?.cfi;
        const text =
          sec.index === contents.sectionIndex
            ? readNote(contents.document, id, marker, a)
            : await readSection(sec.index, (doc) => readNote(doc, id, marker));
        if (rendRef.current?.location?.start?.cfi !== spot) return; // the page was turned meanwhile
        if (text) return events.current.footnote({ label: marker.label, text, href, rect });
      }
      events.current.link(href);
    },
    [readSection, events],
  );

  /** Where each contents entry starts, as a CFI. Only sections with #anchor entries are read, one at a time. */
  const entryStarts = useCallback(async (): Promise<(string | null)[]> => {
    const b = bookRef.current;
    if (!b) return [];
    const entries = entriesRef.current;
    const out: (string | null)[] = entries.map((e) => {
      const sec = b.spine.get(e.spine);
      return sec ? `epubcfi(${sec.cfiBase}!/4)` : null;
    });
    const bySpine = new Map<number, number[]>();
    entries.forEach((e, i) => e.hash && bySpine.set(e.spine, [...(bySpine.get(e.spine) ?? []), i]));
    for (const [spine, idxs] of bySpine) {
      await readSection(spine, (doc, _r, fromEl) => {
        for (const i of idxs) {
          const el = doc.getElementById(entries[i].hash!);
          if (el) out[i] = fromEl(el);
        }
      });
    }
    return out;
  }, [readSection]);

  /** The selection in the book right now (epub.js reports selections only after a short delay). */
  const currentSelection = useCallback((): BookSelection | null => {
    for (const c of (rendRef.current?.getContents() ?? []) as unknown as Contents[]) {
      const sel = c.window.getSelection();
      if (!sel?.rangeCount || sel.isCollapsed) continue;
      const range = sel.getRangeAt(0);
      const quote = range.toString().replace(/\s+/g, " ").trim();
      const frame = c.window.frameElement?.getBoundingClientRect();
      if (!quote || !frame) continue;
      const r = range.getBoundingClientRect();
      return {
        cfi: c.cfiFromRange(range),
        quote,
        rect: { top: r.top + frame.top, bottom: r.bottom + frame.top, left: r.left + frame.left, right: r.right + frame.left },
      };
    }
    return null;
  }, []);

  const clearSelection = useCallback(() => {
    for (const c of (rendRef.current?.getContents() ?? []) as unknown as Contents[]) c.window.getSelection()?.removeAllRanges();
  }, []);

  /** Reading order of two CFIs (negative when `a` comes first). */
  const compareCfi = useCallback((a: string, b: string) => cfiRef.current?.compare(a, b) ?? 0, []);

  useEffect(() => {
    let cancelled = false;
    let locating: Promise<unknown> | null = null;

    (async () => {
      const [record, file] = await Promise.all([getBook(id), getBookFile(id)]);
      if (cancelled) return;
      if (!record || !file) return setStatus("missing");
      setMeta(record);

      const mod = await import("epubjs");
      const cfiTool: EpubCFI = new mod.EpubCFI();
      cfiRef.current = cfiTool;
      const book = mod.default(await file.arrayBuffer());
      readExtensionlessPages(book);
      book.spine.hooks.content.register((doc: Document) => styleSection(doc, prefsRef.current));
      bookRef.current = book;

      const rendition = book.renderTo(viewRef.current!, {
        width: "100%",
        height: "100%",
        flow: "paginated",
        spread: "auto",
        minSpreadWidth: 1100,
        allowScriptedContent: false,
      });
      rendRef.current = rendition;

      // Once a page's fonts finish loading the text re-flows; put the reader back on their spot.
      rendition.hooks.content.register(async (contents: Contents) => {
        const doc = contents.document;
        tagMarkers(doc, contents.window);
        // Runs before epub.js's own link handler, which would jump away and lose the reader's place.
        doc.addEventListener(
          "click",
          (e) => {
            const a = linkAt(e.target);
            if (!a || /^[a-z][a-z\d+.-]*:/i.test(a.getAttribute("href")!)) return; // web and mail links open as usual
            e.preventDefault();
            e.stopPropagation();
            if (!contents.window.getSelection()?.toString()) void openLink(a, contents);
          },
          true,
        );
        // epub.js listens passively, so it can't stop the browser's own find; Loam's search opens instead.
        doc.addEventListener("keydown", (e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") e.preventDefault();
        });
        await Promise.all([doc.fonts.load('1em "Literata"'), doc.fonts.load('italic 1em "Literata"')]).catch(() => {});
        // Images load after the text and push it around; redraw highlights once each settles.
        for (const img of doc.images) if (!img.complete) img.addEventListener("load", () => redrawMarks(rendition), { once: true });
        await doc.fonts.ready;
        redrawMarks(rendition);
        const anchor = anchorRef.current;
        if (cancelled || !anchor || movedRef.current || turnedRef.current) return;
        if (new mod.EpubCFI(anchor).spinePos === contents.sectionIndex) void rendition.display(anchor);
      });
      rendition.themes.default(BOOK_THEME);
      applyPrefs(rendition, prefsRef.current);

      const nav = await book.loaded.navigation;
      await book.ready;
      if (cancelled) return;
      const entries: Entry[] = flatten(nav.toc).flatMap((t) => {
        const [path, hash] = t.href.split("#");
        const s = book.spine.get(path);
        return s ? [{ ...t, spine: s.index, hash: hash || null }] : [];
      });
      entriesRef.current = entries;
      setToc(entries);

      /**
       * Current chapter = last TOC entry that starts at or before the end of the visible page.
       * Handles EPUBs where several chapters share one file (entries with #anchors).
       */
      const findChapter = (loc: Location): number => {
        const section = loc.start.index;
        const contents = (rendition.getContents() as unknown as Contents[]).find((c) => c.sectionIndex === section);
        let best = -1;
        for (let i = 0; i < entries.length; i++) {
          const e = entries[i];
          if (e.spine < section) best = i;
          else if (e.spine === section) {
            if (!e.hash) best = i;
            else {
              const el = contents?.document.getElementById(e.hash);
              if (!el) continue;
              if (cfiTool.compare(contents!.cfiFromNode(el), loc.end.cfi) <= 0) best = i;
            }
          } else break;
        }
        return best;
      };

      rendition.on("relocated", (loc: Location) => {
        events.current.select(null);
        redrawMarks(rendition);
        if (movedRef.current || !anchorRef.current) {
          anchorRef.current = loc.start.cfi;
          movedRef.current = false;
        }
        const cfi = anchorRef.current;
        if (pendingChapter.current !== null) {
          stickyChapter.current = { idx: pendingChapter.current, anchor: cfi };
          pendingChapter.current = null;
        }
        const sticky = stickyChapter.current;
        const pct = book.locations.length() ? book.locations.percentageFromCfi(cfi) : null;
        const ci = sticky && sticky.anchor === cfi ? sticky.idx : findChapter(loc);
        const nextEntry = entries[ci + 1];
        // "pages left" is only meaningful when the next chapter starts in a different file
        const left =
          !nextEntry || nextEntry.spine !== loc.end.index || !nextEntry.hash
            ? Math.max(0, loc.end.displayed.total - loc.end.displayed.page)
            : null;
        setChapterIdx(ci);
        setPercent(pct);
        setPagesLeft(left);
        lastProgress.current = { cfi, percent: pct, chapter: entries[ci]?.label ?? null };
        void saveProgress(id, lastProgress.current);
      });

      // Input from inside the iframe: keys, mouse activity, swipes and taps.
      rendition.on("keydown", (e: KeyboardEvent) => events.current.key(e));
      rendition.on("selected", (cfi: string, contents: Contents) => {
        const range = contents.range(cfi);
        const quote = range.toString().replace(/\s+/g, " ").trim();
        const frame = contents.window.frameElement?.getBoundingClientRect();
        const r = range.getBoundingClientRect();
        if (!quote || !frame) return;
        events.current.select({
          cfi,
          quote,
          rect: { top: r.top + frame.top, bottom: r.bottom + frame.top, left: r.left + frame.left, right: r.right + frame.left },
        });
      });
      // A new press inside the book drops the old selection; "selected" fires again if a new one is made.
      rendition.on("mousedown", () => events.current.select(null));
      rendition.on("mousemove", () => events.current.activity());
      let touch: { x: number; y: number; t: number } | null = null;
      rendition.on("touchstart", (e: TouchEvent) => {
        const p = e.changedTouches[0];
        touch = p ? { x: p.screenX, y: p.screenY, t: Date.now() } : null;
        events.current.select(null);
      });
      rendition.on("touchend", (e: TouchEvent) => {
        const p = e.changedTouches[0];
        if (!touch || !p) return;
        const dx = p.screenX - touch.x;
        const dy = p.screenY - touch.y;
        const quick = Date.now() - touch.t < TAP_MS;
        touch = null;
        if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy)) return (dx < 0 ? next : prev)();
        const selecting = !!e.view?.getSelection()?.toString();
        if (quick && Math.abs(dx) < TAP_PX && Math.abs(dy) < TAP_PX && !selecting && !linkAt(e.target)) {
          events.current.tap(p.screenX / window.screen.width);
        }
      });

      anchorRef.current = record.progress?.cfi || null;
      await rendition.display(anchorRef.current || undefined);
      if (cancelled) return;
      setStatus("ready");

      // Percentages need a location index; cache it so it's computed once per book.
      const cached = await getLocations(id);
      if (cached) book.locations.load(cached);
      else {
        locating = book.locations.generate(1600);
        await locating;
        if (cancelled) return;
        void saveLocations(id, book.locations.save());
      }
      if (cancelled) return;
      setLocated(true);
      const cur = anchorRef.current;
      if (cur) {
        const pct = book.locations.percentageFromCfi(cur);
        setPercent(pct);
        if (lastProgress.current) {
          lastProgress.current = { ...lastProgress.current, percent: pct };
          void saveProgress(id, lastProgress.current);
        }
      }
    })().catch((err) => {
      console.error("[reader]", err);
      if (!cancelled) setStatus("error");
    });

    return () => {
      cancelled = true;
      flush();
      const book = bookRef.current;
      const rendition = rendRef.current;
      // epub.js keeps working after open (rendering start, location scan); tear down once it settles.
      void Promise.allSettled([book?.opened, locating]).then(() =>
        setTimeout(() => {
          rendition?.destroy();
          book?.destroy();
        }, 0),
      );
      rendRef.current = null;
      bookRef.current = null;
      anchorRef.current = null;
    };
  }, [id, viewRef, events, next, prev, flush, openLink]);

  // Save the spot when the tab is hidden or closed (mobile browsers often skip unload).
  useEffect(() => {
    const hidden = () => document.visibilityState === "hidden" && flush();
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [flush]);

  return {
    meta,
    status,
    toc,
    chapterIdx,
    pagesLeft,
    percent,
    prefs,
    updatePrefs,
    next,
    prev,
    jumpTo,
    goChapter,
    goTo,
    restore,
    capture,
    located,
    fractionOf,
    cfiAt,
    pageRange,
    entryStarts,
    sectionList,
    readSection,
    clearSelection,
    currentSelection,
    highlight,
    unhighlight,
    compareCfi,
    flush,
  };
}

export type EpubReader = ReturnType<typeof useEpubReader>;
