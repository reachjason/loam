"use client";

import { db } from "./library";
import type { AudioChapter } from "./m4b-chapters";

const key = (bookId: string) => `${bookId}:audio`;
/** Chapters for audio joined from parts; an .m4b carries its own inside the file. */
const chaptersKey = (bookId: string) => `${bookId}:audio-chapters`;

/** The audiobook attached to a book, stored next to its EPUB. */
export async function getAudio(bookId: string): Promise<File | null> {
  const blob = await (await db()).get("files", key(bookId));
  return blob instanceof File ? blob : null;
}

export async function getAudioChapters(bookId: string): Promise<AudioChapter[] | null> {
  const blob = await (await db()).get("files", chaptersKey(bookId));
  return blob ? JSON.parse(await blob.text()) : null;
}

export async function saveAudio(bookId: string, file: File, chapters?: AudioChapter[]): Promise<File> {
  // Pickers often report .m4b as "" or "audio/x-m4b", which Safari won't play; it is plain MP4 audio.
  const typed = /\.(m4b|m4a)$/i.test(file.name) || !file.type ? new File([file], file.name, { type: "audio/mp4" }) : file;
  const d = await db();
  await d.put("files", typed, key(bookId));
  if (chapters) await d.put("files", new Blob([JSON.stringify(chapters)], { type: "application/json" }), chaptersKey(bookId));
  else await d.delete("files", chaptersKey(bookId));
  return typed;
}

export async function removeAudio(bookId: string) {
  const d = await db();
  await d.delete("files", key(bookId));
  await d.delete("files", chaptersKey(bookId));
  localStorage.removeItem(posKey(bookId));
}

const posKey = (bookId: string) => `loam:audio-pos:${bookId}`;
export const loadPosition = (bookId: string) => Number(localStorage.getItem(posKey(bookId))) || 0;
export const savePosition = (bookId: string, t: number) => localStorage.setItem(posKey(bookId), String(Math.floor(t)));

export const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5];
const RATE_KEY = "loam:audio-rate";
export const loadRate = () => Number(localStorage.getItem(RATE_KEY)) || 1;
export const saveRate = (r: number) => localStorage.setItem(RATE_KEY, String(r));

export function formatTime(s: number) {
  if (!Number.isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const mm = h ? String(m).padStart(2, "0") : String(m);
  return `${h ? `${h}:` : ""}${mm}:${String(sec).padStart(2, "0")}`;
}
