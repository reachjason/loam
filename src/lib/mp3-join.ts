/**
 * Joins an audiobook delivered as several MP3 parts (00.mp3, 01.mp3, …) into one MP3.
 * Tags and per-file VBR headers are dropped, the audio frames are concatenated, and a fresh
 * Xing header (frame count, byte count, seek table) is written so the browser shows the
 * real length and seeks accurately. Each part becomes a chapter.
 */
import type { AudioChapter } from "./m4b-chapters";

const BITRATES = {
  v1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  v2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const SAMPLE_RATES = [44100, 48000, 32000];

type Frame = { len: number; sampleRate: number; samples: number; mpeg1: boolean; mono: boolean };

/** Parses a Layer III frame header at p, or null if there isn't one. */
function frameAt(b: Uint8Array, p: number): Frame | null {
  if (p + 4 > b.length || b[p] !== 0xff || (b[p + 1] & 0xe0) !== 0xe0) return null;
  const version = (b[p + 1] >> 3) & 3; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
  const layer = (b[p + 1] >> 1) & 3; // 1 = Layer III
  const brIdx = b[p + 2] >> 4;
  const srIdx = (b[p + 2] >> 2) & 3;
  if (version === 1 || layer !== 1 || brIdx === 0 || brIdx === 15 || srIdx === 3) return null;
  const mpeg1 = version === 3;
  const sampleRate = SAMPLE_RATES[srIdx] / (mpeg1 ? 1 : version === 2 ? 2 : 4);
  const bitrate = (mpeg1 ? BITRATES.v1 : BITRATES.v2)[brIdx] * 1000;
  const padding = (b[p + 2] >> 1) & 1;
  const len = Math.floor(((mpeg1 ? 144 : 72) * bitrate) / sampleRate) + padding;
  return { len, sampleRate, samples: mpeg1 ? 1152 : 576, mpeg1, mono: b[p + 3] >> 6 === 3 };
}

const sideInfo = (f: Pick<Frame, "mpeg1" | "mono">) => (f.mpeg1 ? (f.mono ? 17 : 32) : f.mono ? 9 : 17);
const ascii = (b: Uint8Array, p: number, n: number) => String.fromCharCode(...b.subarray(p, p + n));

/** A Xing/Info/VBRI header frame carries no audio of its own: skip it. */
function isVbrHeader(b: Uint8Array, p: number, f: Frame) {
  const tag = ascii(b, p + 4 + sideInfo(f), 4);
  return tag === "Xing" || tag === "Info" || ascii(b, p + 36, 4) === "VBRI";
}

const syncsafe = (b: Uint8Array, p: number) => (b[p] << 21) | (b[p + 1] << 14) | (b[p + 2] << 7) | b[p + 3];

/** Where the audio sits once tags at either end are set aside, and the ID3v2 title if any. */
function audioBounds(b: Uint8Array) {
  let start = 0;
  let title: string | null = null;
  while (ascii(b, start, 3) === "ID3") {
    const size = syncsafe(b, start + 6) + 10 + (b[start + 5] & 0x10 ? 10 : 0);
    title ??= id3Title(b.subarray(start, start + size));
    start += size;
  }
  let end = b.length;
  if (end >= 128 && ascii(b, end - 128, 3) === "TAG") end -= 128;
  if (end >= 32 && ascii(b, end - 32, 8) === "APETAGEX") {
    const v = new DataView(b.buffer, b.byteOffset);
    const size = v.getUint32(end - 20, true);
    const hasHeader = v.getUint32(end - 12, true) & 0x80000000;
    end -= size + (hasHeader ? 32 : 0);
  }
  return { start, end: Math.max(start, end), title };
}

/** The TIT2 (title) frame of an ID3v2.3/2.4 tag. */
function id3Title(tag: Uint8Array): string | null {
  const major = tag[3];
  if (major < 3) return null;
  let p = 10;
  if (tag[5] & 0x40) p += major === 4 ? syncsafe(tag, 10) : new DataView(tag.buffer, tag.byteOffset).getUint32(10) + 4;
  while (p + 10 <= tag.length && tag[p]) {
    const id = ascii(tag, p, 4);
    const size = major === 4 ? syncsafe(tag, p + 4) : new DataView(tag.buffer, tag.byteOffset).getUint32(p + 4);
    if (id === "TIT2") {
      const body = tag.subarray(p + 11, p + 10 + size);
      const enc = tag[p + 10];
      const label = enc === 0 ? "latin1" : enc === 3 ? "utf-8" : enc === 2 ? "utf-16be" : "utf-16";
      return new TextDecoder(label).decode(body).replace(/\0+$/, "").trim() || null;
    }
    p += 10 + size;
  }
  return null;
}

/** A silent frame holding a Xing header for the joined stream. */
function xingFrame(first: Uint8Array, frames: number, offsets: number[], audioBytes: number) {
  const proto = frameAt(first, 0)!;
  const tagAt = 4 + sideInfo(proto);
  const need = tagAt + 4 + 4 + 4 + 4 + 100;
  // Same version, sample rate and channel mode as the audio; smallest bitrate that fits the header.
  const head = first.slice(0, 4);
  head[1] |= 1; // no CRC
  head[2] &= 0x0c; // keep the sample rate, clear bitrate and padding
  let len = 0;
  for (let i = 1; i < 15 && len < need; i++) {
    head[2] = (head[2] & 0x0f) | (i << 4);
    len = frameAt(head, 0)!.len;
  }
  if (len < need) throw new Error("Couldn't write a header for these MP3s.");
  const out = new Uint8Array(len);
  out.set(head);
  const v = new DataView(out.buffer);
  out.set([0x58, 0x69, 0x6e, 0x67], tagAt); // "Xing"
  const total = len + audioBytes;
  v.setUint32(tagAt + 4, 0x7); // frames, bytes, TOC
  v.setUint32(tagAt + 8, frames);
  v.setUint32(tagAt + 12, total);
  for (let i = 0; i < 100; i++) {
    const at = len + offsets[Math.min(frames - 1, Math.floor((i / 100) * frames))];
    out[tagAt + 16 + i] = Math.min(255, Math.floor((at / total) * 256));
  }
  return out;
}

const stem = (name: string) => name.replace(/\.[^.]+$/, "");

export async function joinMp3(files: File[]): Promise<{ file: File; chapters: AudioChapter[] }> {
  const parts: Blob[] = [];
  const offsets: number[] = []; // byte offset of every frame in the joined audio
  const parsed: { tagTitle: string | null; name: string; start: number }[] = [];
  let audioBytes = 0;
  let frames = 0;
  let firstHeader: Uint8Array | null = null;
  let rate = 0;
  let spf = 0;

  for (const f of files) {
    const b = new Uint8Array(await f.arrayBuffer());
    const { start, end, title } = audioBounds(b);
    let p = start;
    let first = -1;
    let last = start;
    const startFrames = frames;
    let synced = false;
    while (p + 4 <= end) {
      const fr = frameAt(b, p);
      // After junk, only trust a header that is followed by another one (or the end).
      const ok = fr && p + fr.len <= end && (synced || p + fr.len === end || frameAt(b, p + fr.len));
      if (!ok) {
        synced = false;
        p++;
        continue;
      }
      synced = true;
      if (first < 0) {
        if (isVbrHeader(b, p, fr)) {
          p += fr.len;
          continue;
        }
        first = p;
        if (!rate) {
          rate = fr.sampleRate;
          spf = fr.samples;
          firstHeader = b.slice(p, p + 4);
        } else if (fr.sampleRate !== rate || fr.samples !== spf) {
          throw new Error(`${f.name} uses a different sample rate from the other parts.`);
        }
      }
      offsets.push(audioBytes + (p - first));
      frames++;
      p += fr.len;
      last = p;
    }
    if (first < 0) throw new Error(`${f.name} doesn't look like an MP3.`);
    parsed.push({ tagTitle: title, name: f.name, start: (startFrames * spf) / rate });
    parts.push(f.slice(first, last));
    audioBytes += last - first;
  }

  // Tag titles only help when each part has its own; often they all repeat the book's title.
  const tags = parsed.map((p) => p.tagTitle);
  const useTags = tags.every(Boolean) && new Set(tags).size === tags.length;
  const chapters = parsed.map((p, i) => ({
    start: p.start,
    title: useTags ? p.tagTitle! : /^[\d\s._-]*$/.test(stem(p.name)) ? `Part ${i + 1}` : stem(p.name),
  }));

  const header = xingFrame(firstHeader!, frames, offsets, audioBytes);
  const name = `${stem(files[0].name)} – ${stem(files[files.length - 1].name)}.mp3`;
  return { file: new File([header, ...parts], name, { type: "audio/mpeg" }), chapters };
}
