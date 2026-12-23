// Finds which of the learner's own books explains a topic, and on which page.
//
// Zotero indexes the first 100 pages of a PDF by default. For a long book that is mostly the
// table of contents, so topics are matched against contents entries first and running text second.
import { looksLikeContents, pageText } from "./pdf.js";

const CONTENTS_SCAN_PAGES = 40;
const SNIPPET = 160;

/** Lower case, no accents, no ligatures, hyphens as spaces, and no plural s. */
export function normalize(value) {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/['’]s?\b/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()
    .split(" ").map((word) => (word.length > 3 && /[^s]s$/.test(word) ? word.slice(0, -1) : word)).join(" ");
}

const SMALL = new Set("a an and by for from in of on or the to with de del el la las los y en".split(" "));
const words = (value) => normalize(value).split(" ").filter((word) => word && !SMALL.has(word));

const undotted = (text) => text.replace(/\s+/g, " ").replace(/(?:\s?\.){3,}/g, " ");

/** Contents entries of one page: "4.3 Lagrange Multipliers 278". Zotero often joins them on one line. */
export function contentsEntries(text) {
  const flat = undotted(text);
  const entries = [];
  const pattern = /(?:^|\s)((?:[A-Z]|\d{1,2})(?:\.\d{1,2}){0,3}\.?\s)?([^\d\s][^\d]*?(?:\d{1,2}(?:[-–]?D|st|nd|rd|th)\b[^\d]*?)?)\s(\d{1,4})(?=\s|$)/gu;
  for (const [, number, title, page] of flat.matchAll(pattern)) {
    if (title.length <= 160) entries.push({ number: number?.trim(), title: title.trim(), page: Number(page) });
  }
  return entries;
}

/** Scores indexed text for a topic. Contents entries weigh most, and shorter titles more. */
export function matchIndexed(content, topics) {
  const pages = content.split("\f");
  const wanted = topics.map((topic) => ({ topic, words: words(topic), phrase: normalize(topic) })).filter((topic) => topic.words.length);
  const contents = [];
  const passages = [];
  let last = -9;
  pages.forEach((text, i) => {
    if (i < CONTENTS_SCAN_PAGES && looksLikeListing(text, last === i - 1)) {
      last = i;
      for (const entry of contentsEntries(text)) {
        const title = words(entry.title);
        const hit = wanted.find((topic) => topic.words.every((word) => title.includes(word)));
        if (hit) contents.push({ ...entry, score: 10 + (10 * hit.words.length) / title.length });
      }
      return;
    }
    const flat = ` ${normalize(text)} `;
    const count = wanted.reduce((sum, topic) => sum + flat.split(` ${topic.phrase} `).length - 1, 0);
    if (count) passages.push({ page: i + 1, count, snippet: snippet(text, wanted) });
  });
  contents.sort((a, b) => b.score - a.score);
  passages.sort((a, b) => b.count - a.count);
  const score = (contents[0]?.score ?? 0) + Math.min(6, passages[0]?.count ?? 0);
  return { score, contents: contents.slice(0, 4), passages: passages.slice(0, 3) };
}

function looksLikeListing(text, continues) {
  if (looksLikeContents(text, continues) || /^\s*((brief|detailed|table of) )?(contents|contenidos?|índice)\b/i.test(text)) return true;
  const entries = contentsEntries(text);
  const numbered = entries.filter((entry) => entry.number).length;
  return numbered >= 8 && entries.reduce((sum, entry) => sum + entry.title.length + 6, 0) > undotted(text).length * 0.6;
}

function snippet(text, wanted) {
  const flat = text.replace(/\s+/g, " ");
  const lower = flat.toLowerCase();
  const at = Math.max(0, ...wanted.map((topic) => lower.indexOf(topic.topic.toLowerCase())));
  return flat.slice(Math.max(0, at - 50), at + SNIPPET - 50).trim();
}

/** Every page of an open PDF that treats a topic, best first. A heading beats repeated mentions. */
export async function matchPages(doc, topics, sections, signal) {
  const wanted = topics.map((topic) => ({ topic, phrase: normalize(topic) })).filter((topic) => topic.phrase);
  const found = [];
  for (let number = 1; number <= doc.numPages; number++) {
    signal?.throwIfAborted();
    const text = await pageText(doc, number);
    const flat = ` ${normalize(text)} `;
    const count = wanted.reduce((sum, topic) => sum + flat.split(` ${topic.phrase} `).length - 1, 0);
    if (!count || looksLikeListing(text, false) || isIndexPage(text)) continue;
    const lines = text.split("\n");
    // A chapter often opens with a list of its sections. Those are not where they start.
    const opensChapter = lines.filter((line) => /^\d{1,2}\.\d{1,2}\s+\S/.test(line.trim())).length >= 4;
    const heading = opensChapter ? undefined : lines.map((line) => headingFor(line, wanted)).find(Boolean);
    found.push({ page: number, count, heading, snippet: snippet(text, wanted), section: sectionAt(sections, number) });
  }
  // A running header repeats the section title on every page: only its first page is the start.
  const seen = new Set();
  for (const hit of found) {
    if (!hit.heading) continue;
    const name = normalize(hit.heading);
    hit.starts = !seen.has(name);
    seen.add(name);
  }
  const score = (hit) => Math.min(hit.count, 8) + (hit.starts ? (/^\d/.test(hit.heading) ? 12 : 4) : 0);
  return found.sort((a, b) => score(b) - score(a) || a.page - b.page);
}

/** The line as a section heading that names a topic, without "Section" or the page number. */
function headingFor(line, wanted) {
  const clean = line.trim().replace(/^Section\s+|^(?:\d+\s+)?Chapter\s+\d+\.?\s+/i, "").replace(/(\D)\s+\d{1,4}$/, "$1").trim();
  if (!clean || clean.length > 90 || /[.,;:=]$|[=[\]|∑∫]/.test(clean) || !/^[\d\p{Lu}]/u.test(clean)) return undefined;
  const title = normalize(clean.replace(/^(?:[A-Z]|\d+)(?:\.\d+)*\.?\s+/, ""));
  const named = wanted.some(({ phrase }) => ` ${title} `.includes(` ${phrase} `) && title.split(" ").length <= phrase.split(" ").length + 4);
  return named ? clean : undefined;
}

/** Back-of-book index: most lines are a term followed by page numbers. */
function isIndexPage(text) {
  const lines = text.split("\n").filter((line) => line.trim());
  return lines.length >= 15 && lines.filter((line) => /[,\s]\d{1,4}(?:[-–]\d{1,4})?\s*$/.test(line)).length / lines.length > 0.5;
}

function sectionAt(sections, page) {
  let best;
  for (const entry of sections) if (entry.start && entry.start <= page && page <= entry.end && (!best || entry.level >= best.level)) best = entry;
  return best?.title;
}
