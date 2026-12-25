"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Audiobook } from "./use-audiobook";
import type { EpubReader } from "./use-epub-reader";

/**
 * Relates audiobook time to a position in the text. Known pairs ("sync points") come from
 * chapters whose titles match, plus any the reader links by hand; between them the narrator is
 * assumed to read at an even pace.
 */

type Link = { cfi: string; time: number };
type Point = { t: number; f: number }; // audio seconds ↔ fraction of the text

const linksKey = (id: string) => `loam:sync:${id}`;
const loadLinks = (id: string): Link[] => {
  try {
    return JSON.parse(localStorage.getItem(linksKey(id)) ?? "[]");
  } catch {
    return [];
  }
};
const FOLLOW_KEY = "loam:follow-audio";
const LEAD_IN_S = 60;
/** Show in book / Follow along aim this far behind the narrator, so an estimate errs toward the page you're on. */
const BEHIND_S = 20;

const NUMBER_WORDS: Record<string, string> = {
  one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10",
  eleven: "11", twelve: "12", first: "1", second: "2", third: "3", i: "1", ii: "2", iii: "3", iv: "4", v: "5",
  vi: "6", vii: "7", viii: "8", ix: "9", x: "10",
};
const FILLER = new Set(["chapter", "part", "section", "book", "the", "a", "an", "of", "and", "track"]);

/** Words of a chapter title, normalized: case, accents, punctuation, "€"-for-"E", number words. */
function words(s: string) {
  return s
    .replace(/€(?=\p{L})/gu, "E")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map((w) => NUMBER_WORDS[w] ?? w);
}

/** How alike two chapter titles are, 0..1. */
function similarity(a: string, b: string) {
  const x = words(a);
  const y = words(b);
  if (!x.length || !y.length) return 0;
  if (x.join(" ") === y.join(" ")) return 1;
  // Same leading number ("Chapter 7" ~ "7. The Source") is a strong signal.
  const num = (w: string[]) => w.find((t) => /^\d+$/.test(t));
  if (num(x) && num(x) === num(y) && (x.length === 1 || y.length === 1)) return 0.9;
  const keep = (w: string[]) => new Set(w.filter((t) => !FILLER.has(t)));
  const A = keep(x);
  const B = keep(y);
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const t of A) if (B.has(t)) shared++;
  return (2 * shared) / (A.size + B.size); // Dice overlap of meaningful words
}

const MIN_SIMILARITY = 0.6;

/**
 * Pairs audio chapters with contents entries, keeping both in order and maximizing how well the
 * pairs' titles agree overall (so one odd title can't derail the rest).
 */
export function matchChapters(audio: { title: string }[], labels: string[]): [number, number][] {
  const n = audio.length;
  const m = labels.length;
  if (!n || !m) return [];
  const sim = audio.map((a) => labels.map((l) => similarity(a.title, l)));
  // best[j][i]: best total for audio[j..] and labels[i..]
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let j = n - 1; j >= 0; j--)
    for (let i = m - 1; i >= 0; i--) {
      const pair = sim[j][i] >= MIN_SIMILARITY ? sim[j][i] + best[j + 1][i + 1] : -1;
      best[j][i] = Math.max(pair, best[j + 1][i], best[j][i + 1]);
    }
  const pairs: [number, number][] = [];
  for (let j = 0, i = 0; j < n && i < m; ) {
    if (sim[j][i] >= MIN_SIMILARITY && best[j][i] === sim[j][i] + best[j + 1][i + 1]) pairs.push([j++, i++]);
    else if (best[j][i] === best[j + 1][i]) j++;
    else i++;
  }
  return pairs;
}

/** Keep points that move forward in both time and text; hand-made links win over guesses. */
function consistent(manual: Point[], auto: Point[], duration: number): Point[] {
  const fits = (p: Point, ref: Point[]) => ref.every((m) => (p.t - m.t) * (p.f - m.f) > 0);
  const all = [...manual, ...auto.filter((p) => fits(p, manual))].sort((a, b) => a.t - b.t);
  const out: Point[] = [{ t: 0, f: 0 }];
  for (const p of all) if (p.t > out.at(-1)!.t && p.f > out.at(-1)!.f) out.push(p);
  if (duration > out.at(-1)!.t) out.push({ t: duration, f: 1 });
  return out;
}

function interp(points: Point[], x: number, from: "t" | "f", to: "t" | "f") {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (x <= b[from] || i === points.length - 1) {
      const span = b[from] - a[from] || 1;
      return a[to] + ((x - a[from]) / span) * (b[to] - a[to]);
    }
  }
  return 0;
}

export function useSync(bookId: string, reader: EpubReader, audio: Audiobook) {
  const { located, toc, fractionOf, cfiAt, pageRange, entryStarts, goTo, jumpTo, compareCfi } = reader;
  const { chapters, chapterIdx: audioChapter, duration, file, playing, time, seek, play } = audio;
  const [links, setLinks] = useState<Link[]>(() => loadLinks(bookId));
  const [entryCfis, setEntryCfis] = useState<(string | null)[]>([]);
  const [follow, setFollowState] = useState(() => typeof window !== "undefined" && localStorage.getItem(FOLLOW_KEY) === "1");

  useEffect(() => {
    if (!located || !file) return;
    let live = true;
    entryStarts().then((c) => live && setEntryCfis(c));
    return () => {
      live = false;
    };
  }, [located, file, toc, entryStarts]);

  const points = useMemo(() => {
    if (!located || !duration) return null;
    const manual = links.flatMap((l) => {
      const f = fractionOf(l.cfi);
      return f == null ? [] : [{ t: l.time, f }];
    });
    const auto = matchChapters(
      chapters,
      toc.map((e) => e.label),
    ).flatMap(([j, i]) => {
      const f = entryCfis[i] ? fractionOf(entryCfis[i]!) : null;
      return f == null ? [] : [{ t: chapters[j].start, f }];
    });
    return { list: consistent(manual, auto, duration), matched: auto.length };
  }, [located, duration, links, chapters, toc, entryCfis, fractionOf]);

  const ready = !!points && !!file;

  /** Audio chapter ↔ contents entry with the same (or nearly the same) name. */
  const { sameChapter, entryAudio } = useMemo(() => {
    const pairs = matchChapters(
      chapters,
      toc.map((e) => e.label),
    );
    return { sameChapter: new Map(pairs), entryAudio: new Map(pairs.map(([j, i]) => [i, j])) };
  }, [chapters, toc]);

  /** Where a contents entry starts in the audiobook, if it has a matching audio chapter. */
  const audioStart = useCallback((entry: number) => {
    const j = entryAudio.get(entry);
    return j === undefined ? null : chapters[j].start;
  }, [entryAudio, chapters]);
  /** Open a chapter in the book and play the audiobook from that chapter's start. */
  const readAndListen = useCallback(
    (entry: number) => {
      const start = audioStart(entry);
      jumpTo(entry);
      if (start == null) return;
      seek(start);
      play();
    },
    [audioStart, jumpTo, seek, play],
  );

  /**
   * Turn to where the narrator is: the book chapter with the same name as the audio chapter
   * when there is one (reliable), otherwise an estimated page.
   */
  const showInBook = useCallback(() => {
    const entry = sameChapter.get(audioChapter);
    if (entry !== undefined) return jumpTo(entry);
    if (!points) return;
    const cfi = cfiAt(interp(points.list, Math.max(0, time - BEHIND_S), "t", "f"));
    if (cfi) goTo(cfi);
  }, [sameChapter, audioChapter, jumpTo, points, time, cfiAt, goTo]);

  /** Start a little before the top of the page on screen, so the narrator catches up rather than skips ahead. */
  const listenFromPage = useCallback(() => {
    const range = pageRange();
    const f = range && fractionOf(range.start);
    if (!points || f == null) return;
    seek(Math.max(0, interp(points.list, f, "f", "t") - LEAD_IN_S));
  }, [points, pageRange, fractionOf, seek]);

  /** "The narrator is at the top of this page right now." */
  const link = useCallback(() => {
    const range = pageRange();
    if (!range) return;
    setLinks((cur) => {
      const next = [...cur.filter((l) => Math.abs(l.time - time) > 5), { cfi: range.start, time }];
      localStorage.setItem(linksKey(bookId), JSON.stringify(next));
      return next;
    });
  }, [pageRange, time, bookId]);
  const clearLinks = useCallback(() => {
    localStorage.removeItem(linksKey(bookId));
    setLinks([]);
  }, [bookId]);

  const setFollow = useCallback(
    (on: boolean) => {
      localStorage.setItem(FOLLOW_KEY, on ? "1" : "0");
      setFollowState(on);
      if (on) showInBook(); // go to the narrator right away, even while paused
    },
    [showInBook],
  );

  // Follow along: when the narrator moves past the page on screen, turn to theirs.
  const lastCheck = useRef(0);
  useEffect(() => {
    if (!follow || !playing || !points || Math.abs(time - lastCheck.current) < 2) return;
    lastCheck.current = time;
    const target = cfiAt(interp(points.list, Math.max(0, time - BEHIND_S), "t", "f"));
    const range = pageRange();
    if (!target || !range) return;
    if (compareCfi(target, range.start) < 0 || compareCfi(target, range.end) > 0) goTo(target);
  }, [follow, playing, points, time, cfiAt, pageRange, compareCfi, goTo]);

  return {
    audioStart,
    readAndListen,
    /** The contents entry the narrator is in (matched by name), or -1. */
    narratingEntry: file ? (sameChapter.get(audioChapter) ?? -1) : -1,
    ready,
    matched: points?.matched ?? 0,
    links: links.length,
    follow,
    setFollow,
    showInBook,
    listenFromPage,
    link,
    clearLinks,
  };
}

export type Sync = ReturnType<typeof useSync>;
