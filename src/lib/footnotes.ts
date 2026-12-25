/**
 * Footnotes in EPUBs: spotting the markers in the text, and reading the note they point to.
 * Few books use the official tags, so most of this goes by what a marker and a note look like.
 */

export type NoteRun = { text: string; italic?: boolean; bold?: boolean; href?: string };
/** A note's text as paragraphs of plain runs, so nothing from the book's own markup is injected into the app. */
export type NoteText = NoteRun[][];

/** On a marker once it's recognized as a superscript-style reference; styled in the book theme. */
export const NOTE_ATTR = "data-loam-note";

/** Longer than this and it's more likely a whole notes page than one note. */
const MAX_CHARS = 6000;
const LABEL = /^[[({]?\s*(\d{1,4}|[ivxlc]{1,6}|[a-z]|[*†‡§¶]{1,4})\s*[\])}]?[.:]?$/i;
const SUPERSCRIPT_CHARS = /[⁰¹²³⁴-⁹]/;
const BLOCKS = new Set(["p", "li", "div", "dd", "dt", "td", "th", "tr", "blockquote", "section", "article", "aside", "body", "ol", "ul", "dl", "table", "tbody", "figure", "h1", "h2", "h3", "h4", "h5", "h6"]);
const RAISED = new Set(["super", "text-top", "top"]);

const tag = (e: Element) => e.localName.toLowerCase();
const isBlock = (e: Element) => BLOCKS.has(tag(e));
const textOf = (n: Node) => (n.textContent ?? "").replace(/\s+/g, " ").trim();
/** Whether an element carries one of these epub:type or role values. */
const typed = (e: Element, re: RegExp) => re.test(`${e.getAttribute("epub:type") ?? ""} ${e.getAttribute("role") ?? ""}`);
const isBacklink = (e: Element) => typed(e, /backlink/) || /^[↩↑⏎^←]\uFE0E?$/.test(textOf(e));

/** The bare label of a marker: "3" for "[3]" or "³". Null when the text isn't one. */
function labelOf(text: string): string | null {
  return LABEL.exec(text.normalize("NFKC").trim())?.[1] ?? null;
}

function blockOf(e: Element): Element | null {
  let cur: Element | null = e;
  while (cur && !isBlock(cur)) cur = cur.parentElement;
  return cur;
}

/** Nothing before it in its paragraph: that's a note's own number (or a contents line), not a marker. */
function startsBlock(e: Element): boolean {
  for (let cur: Element | null = e; cur && !isBlock(cur); cur = cur.parentElement) {
    for (let s = cur.previousSibling; s; s = s.previousSibling) if (textOf(s)) return false;
  }
  return true;
}

/** The outermost raised element around or directly inside a link, going by tags and, once drawn, by its styles. */
function raisedPart(a: Element, win?: Window): Element | null {
  const raised = (e: Element) => tag(e) === "sup" || (!!win && RAISED.has(win.getComputedStyle(e).verticalAlign));
  let found: Element | null = null;
  for (let cur: Element | null = a; cur && !isBlock(cur); cur = cur.parentElement) if (raised(cur)) found = cur;
  return found ?? (Array.from(a.querySelectorAll("*")).some(raised) ? a : null);
}

/** Tag the footnote markers so they can be styled. Pass the window once drawn, to also catch ones raised by CSS. */
export function tagMarkers(doc: Document, win?: Window) {
  for (const a of Array.from(doc.querySelectorAll("a[href*='#']"))) {
    const text = textOf(a);
    if (!labelOf(text) || SUPERSCRIPT_CHARS.test(text) || a.closest(`[${NOTE_ATTR}]`)) continue;
    const official = typed(a, /noteref/);
    if (!official && startsBlock(a)) continue;
    const el = raisedPart(a, win) ?? (official ? a : null);
    el?.setAttribute(NOTE_ATTR, "");
  }
}

/**
 * Whether a link is a footnote marker. "maybe" is a bare number in the text, which could also be
 * an index entry or a page reference; it only counts if the note it leads to starts with the same number.
 */
export function markerKind(a: Element): { label: string; sure: boolean } | null {
  const text = textOf(a);
  const label = labelOf(text);
  if (typed(a, /noteref/)) return { label: label ?? text, sure: true };
  if (!label || isBacklink(a) || startsBlock(a)) return null;
  const sure = !!a.closest(`[${NOTE_ATTR}]`) || SUPERSCRIPT_CHARS.test(text) || /^[[({*†‡§¶]/.test(text);
  return { label, sure };
}

/** The element(s) holding the note that `id` points to. */
function noteBlocks(doc: Document, id: string): Element[] {
  const target = doc.getElementById(id) ?? Array.from(doc.getElementsByTagName("a")).find((a) => a.getAttribute("name") === id);
  if (!target) return [];
  for (let e: Element | null = target; e; e = e.parentElement) {
    if (typed(e, /\b(footnote|endnote|rearnote|doc-footnote|doc-endnote)\b/)) return [e];
  }
  let block = blockOf(target);
  if (!block) return [];
  // An empty anchor sitting between the notes: the note is what follows it.
  if (block !== target && /^(body|section|article|ol|ul|dl)$/.test(tag(block))) block = target.nextElementSibling;
  if (block && tag(block) === "dt") block = block.nextElementSibling;
  if (block && /^t[dh]$/.test(tag(block))) block = block.parentElement;
  if (!block || /^(body|section|article|ol|ul|dl|table|tbody|h[1-6])$/.test(tag(block))) return [];
  if (tag(block) !== "p") return [block];

  // A note can run over several paragraphs. Only trust that when another note follows them.
  const out = [block];
  for (let s = block.nextElementSibling; s && out.length < 10; s = s.nextElementSibling) {
    if (s.id || s.querySelector("[id], a[name]") || /^[[(]?(\d{1,4}[\]).:\s]|[*†‡§¶])/.test(textOf(s))) return out;
    if (tag(s) !== "p" && tag(s) !== "blockquote") break;
    out.push(s);
  }
  return [block];
}

/** The text of the note `id` points to, without its own number and back-links. Null if it doesn't look like a note. */
export function readNote(doc: Document, id: string, marker: { label: string; sure: boolean }, from?: Element): NoteText | null {
  const blocks = noteBlocks(doc, id);
  if (!blocks.length || (from && blocks.some((b) => b.contains(from)))) return null;
  const all = blocks.map(textOf).join(" ");
  if (!all || all.length > MAX_CHARS) return null;
  // Many numbered links in one block: a run of notes, not one.
  if (blocks.some((b) => Array.from(b.querySelectorAll("a[href]")).filter((a) => labelOf(textOf(a))).length > 3)) return null;

  const paras: NoteText = [[]];
  const newPara = () => {
    if (paras[paras.length - 1].length) paras.push([]);
  };
  const walk = (n: Node, style: Omit<NoteRun, "text">) => {
    if (n.nodeType === 3 || n.nodeType === 4) {
      const cur = paras[paras.length - 1];
      let text = (n.textContent ?? "").replace(/\s+/g, " ");
      if (!cur.length || cur[cur.length - 1].text.endsWith(" ")) text = text.trimStart();
      if (text) cur.push({ ...style, text });
      return;
    }
    if (n.nodeType !== 1) return;
    const e = n as Element;
    const t = tag(e);
    if (t === "script" || t === "style" || (t === "a" && isBacklink(e))) return;
    if (t === "br") return newPara();
    const cls = e.getAttribute("class") ?? "";
    const href = t === "a" ? e.getAttribute("href") : null;
    const next = {
      ...style,
      ...((/^(i|em|cite)$/.test(t) || /ital/i.test(cls)) && { italic: true }),
      ...((/^(b|strong)$/.test(t) || /bold/i.test(cls)) && { bold: true }),
      ...(href && /^https?:\/\//i.test(href) && { href }),
    };
    // Table cells stay on one line: the first usually holds just the number.
    const breaks = isBlock(e) && !/^t[dh]$/.test(t);
    if (breaks) newPara();
    if (/^t[dh]$/.test(t)) walk(doc.createTextNode(" "), style);
    e.childNodes.forEach((c) => walk(c, next));
    if (breaks) newPara();
  };
  for (const b of blocks) walk(b, {});

  const numbered = dropLabel(paras, marker.label);
  if (!marker.sure && !numbered) return null;
  const out = paras.filter((p) => p.some((r) => r.text.trim()));
  return out.length ? out : null;
}

/** Remove the note's own number from its start ("3. ", "[3] "), which may be split over several runs. */
function dropLabel(paras: NoteText, label: string): boolean {
  const lead = paras.slice(0, 2).flat();
  const start = lead.map((r) => r.text).join("").normalize("NFC");
  const esc = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`^\\s*[\\[({]?\\s*${esc}(?![\\p{L}\\p{N}])\\s*[\\])}]?\\s*[.:]?\\s*`, "iu").exec(start);
  if (!m) return false;
  let cut = m[0].length;
  for (const r of lead) {
    const n = Math.min(cut, r.text.length);
    r.text = r.text.slice(n);
    cut -= n;
    if (!cut) break;
  }
  return true;
}
