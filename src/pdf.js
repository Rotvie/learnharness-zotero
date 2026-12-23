import fs from "node:fs/promises";
import * as worker from "pdfjs-dist/legacy/build/pdf.worker.mjs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

// pdf.js runs its parser on this thread in Node. Bundled, it cannot import the worker by path.
globalThis.pdfjsWorker = worker;

const CONTENTS_SCAN_PAGES = 40;
const MAX_CONTENTS_PAGES = 14;
const CONTENTS_HEADING = /^\s*(table of contents|(brief |detailed )?contents|contenidos?|índice( general)?|目次)\s*$/im;

export async function openPdf(path, signal) {
  // Reading a cloud placeholder downloads it, so allow time for a large book.
  const data = new Uint8Array(await fs.readFile(path, { signal }));
  signal?.throwIfAborted();
  const task = getDocument({ data, verbosity: 0, isEvalSupported: false });
  const doc = await task.promise;
  return { doc, close: () => task.destroy() };
}

/** Text of one page, keeping its line breaks. */
export async function pageText(doc, number) {
  const page = await doc.getPage(number);
  const { items } = await page.getTextContent();
  page.cleanup();
  let text = "";
  for (const item of items) if (typeof item.str === "string") text += item.str + (item.hasEOL ? "\n" : "");
  return text.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

/** Joined text of a list of pages, up to a character budget. `next` is the first page left out. */
export async function readPages(doc, pages, budget, signal) {
  const parts = [];
  let used = 0;
  let characters = 0;
  for (const number of pages) {
    signal?.throwIfAborted();
    const text = await pageText(doc, number);
    if (parts.length && used + text.length > budget) return { text: parts.join("\n\n"), characters, next: number };
    const kept = text.slice(0, budget);
    parts.push(`--- PDF page ${number} ---\n${kept}${kept.length < text.length ? "\n[page cut]" : ""}`);
    used += kept.length;
    characters += text.length;
  }
  return { text: parts.join("\n\n"), characters };
}

/** Bookmarks as a flat list. `end` is the page before the next entry at the same or a higher level. */
export async function outline(doc, signal) {
  const entries = [];
  async function walk(nodes, level) {
    for (const node of nodes ?? []) {
      signal?.throwIfAborted();
      entries.push({ level, title: node.title.replace(/\s+/g, " ").trim(), start: await destinationPage(doc, node.dest) });
      await walk(node.items, level + 1);
    }
  }
  await walk(await doc.getOutline(), 0);
  entries.forEach((entry, i) => {
    if (!entry.start) return;
    const next = entries.slice(i + 1).find((other) => other.level <= entry.level && other.start);
    entry.end = Math.max(entry.start, next ? next.start - 1 : doc.numPages);
  });
  return entries;
}

async function destinationPage(doc, dest) {
  try {
    const target = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    const ref = target?.[0];
    if (typeof ref === "number") return ref + 1;
    return ref ? (await doc.getPageIndex(ref)) + 1 : undefined;
  } catch {
    return undefined; // A broken bookmark still has a useful title.
  }
}

/** Shows the whole tree when it fits, else drops the deepest levels first. */
export function formatOutline(entries, maxLines) {
  let depth = Math.max(0, ...entries.map((entry) => entry.level));
  const at = (level) => entries.filter((entry) => entry.level <= level);
  while (depth > 0 && at(depth).length > maxLines) depth--;
  const shown = at(depth).slice(0, maxLines);
  const lines = shown.map((entry) => {
    const pages = !entry.start ? "" : entry.end > entry.start ? ` (PDF pages ${entry.start}-${entry.end})` : ` (PDF page ${entry.start})`;
    return `${"  ".repeat(entry.level)}- ${entry.title}${pages}`;
  });
  if (shown.length < entries.length) lines.push(`[${entries.length - shown.length} deeper or later entries not shown]`);
  return lines.join("\n");
}

/** A contents page names itself, or most of its lines end in a page number. Right after
 * one, a page of numbered headings counts too: some scans lose the page numbers. */
export function looksLikeContents(text, continues = false) {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  if (lines.length < 4) return false;
  const share = (pattern) => lines.filter((line) => pattern.test(line)).length / lines.length;
  if (CONTENTS_HEADING.test(lines.slice(0, 4).join("\n"))) return true;
  if (lines.length >= 8 && share(/\D[\s.]\s*(\d{1,4}|[ivxl]{1,6})$/i) >= 0.5) return true;
  return continues && share(/^(chapter|part|cap[íi]tulo|parte)\b|^[\dA-Z]{1,2}(\.\s?\d+)+\s/i) >= 0.3;
}

/** The first run of contents pages near the front of the book. */
export async function contentsPages(doc, signal) {
  const found = [];
  for (let number = 1; number <= Math.min(CONTENTS_SCAN_PAGES, doc.numPages); number++) {
    signal?.throwIfAborted();
    if (looksLikeContents(await pageText(doc, number), found.at(-1) === number - 1)) found.push(number);
    else if (found.length && number - found.at(-1) > 1) break;
    if (found.length === MAX_CONTENTS_PAGES) break;
  }
  return found;
}

/** Samples pages across the document: a scan has almost no text on any of them. */
export async function hasText(doc, signal) {
  const count = Math.min(8, doc.numPages);
  let characters = 0;
  for (let i = 0; i < count; i++) {
    signal?.throwIfAborted();
    characters += (await pageText(doc, 1 + Math.floor((i * doc.numPages) / count))).length;
  }
  return characters / count >= 100;
}

export function parsePages(spec, total) {
  const pages = new Set();
  for (const part of spec.split(",")) {
    const match = /^\s*(\d+)\s*(?:[-–]\s*(\d+)\s*)?$/.exec(part);
    if (!match) return undefined;
    const last = Math.min(total, Number(match[2] ?? match[1]));
    for (let page = Math.max(1, Number(match[1])); page <= last; page++) pages.add(page);
  }
  return [...pages].sort((a, b) => a - b);
}
