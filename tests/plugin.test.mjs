import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { find, open, search } from "../src/backend.js";
import { formatOutline, looksLikeContents, parsePages } from "../src/pdf.js";
import { contentsEntries, matchIndexed, normalize } from "../src/shelf.js";
import { createZotero } from "../src/zotero.js";

/** Smallest valid PDF with one text block per page and optional flat bookmarks. */
function pdf(pages, bookmarks = []) {
  const objects = [];
  const add = (body) => objects.push(body);
  const firstPage = 4;
  const firstMark = firstPage + pages.length * 2;
  add(`<< /Type /Catalog /Pages 2 0 R ${bookmarks.length ? `/Outlines ${firstMark} 0 R` : ""} >>`);
  add(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${firstPage + i * 2} 0 R`).join(" ")}] >>`);
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  pages.forEach((text, i) => {
    const stream = `BT /F1 10 Tf 12 TL 40 760 Td ${text.split("\n").filter(Boolean).map((line) => `(${line.replace(/[()\\]/g, "\\$&")}) Tj T*`).join(" ")} ET`;
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${firstPage + i * 2 + 1} 0 R >>`);
    add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  if (bookmarks.length) {
    add(`<< /Type /Outlines /Count ${bookmarks.length} /First ${firstMark + 1} 0 R /Last ${firstMark + bookmarks.length} 0 R >>`);
    bookmarks.forEach(([title, page], i) => add(
      `<< /Title (${title}) /Parent ${firstMark} 0 R /Dest [${firstPage + (page - 1) * 2} 0 R /Fit] ${i + 1 < bookmarks.length ? `/Next ${firstMark + i + 2} 0 R` : ""} >>`));
  }
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
  return `${out}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
}

const prose = (n) => `Page ${n} explains one idea at length.\n${"A sentence that fills the page with ordinary words.\n".repeat(5)}`;
const many = (n) => Array.from({ length: n }, (_, i) => prose(i + 1));
const contents = `Contents\n${Array.from({ length: 10 }, (_, i) => `${i + 1} Chapter title ${i * 9 + 1}`).join("\n")}`;
const library = {
  PAPER001: { type: "preprint", pdf: pdf(many(5)) },
  MARKED01: { type: "book", pdf: pdf(many(70), [["One", 3], ["Two", 20], ["Three", 41]]) },
  PLAIN001: { type: "book", pdf: pdf([prose(1), contents, ...many(68)]) },
  SCANNED1: { type: "book", pdf: pdf(Array(70).fill("")) },
  LONG0001: { type: "journalArticle", pdf: pdf([...many(30), ...Array(30).fill("long words here ".repeat(5).concat("\n").repeat(60))]) },
  SHELF001: { type: "book", pdf: pdf([prose(1), "4 Maxima\n4.1 Taylor\n4.2 Extrema\n4.3 Lagrange Multipliers\n4.4 Applications", prose(3), "4.3 Lagrange Multipliers 278\nThe method of Lagrange multipliers finds constrained extrema.", "4.3 Lagrange Multipliers 279\nMore on Lagrange multipliers, Lagrange multipliers and Lagrange multipliers.", ...many(60)]), index: `Front\fContents\n4.1 Taylor 244 4.2 Extrema 263 4.3 Lagrange Multipliers 278 4.4 Applications 299` },
  USES0001: { type: "preprint", pdf: pdf(many(5)), index: "We use Lagrange multipliers here." },
  NOPDF001: { type: "book" },
  MISSING1: { type: "book", gone: true },
};
const methods = new Set();
let dir, server, zotero;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh zotero ñ "));
  for (const [key, item] of Object.entries(library)) if (item.pdf) fs.writeFileSync(path.join(dir, `${key}.pdf`), item.pdf, "latin1");
  server = http.createServer((req, res) => {
    methods.add(req.method);
    const url = new URL(req.url, "http://x");
    const data = (key) => ({ data: { key, itemType: library[key].type, title: `Title ${key}`, date: "2020-01", creators: [{ lastName: "Ng" }] } });
    const child = /^\/items\/(\w+)\/children$/.exec(url.pathname)?.[1];
    const file = /^\/items\/F(\w+)\/file\/view\/url$/.exec(url.pathname)?.[1];
    const key = /^\/items\/(\w+)$/.exec(url.pathname)?.[1];
    const full = /^\/items\/F(\w+)\/fulltext$/.exec(url.pathname)?.[1];
    if (url.pathname === "/items") {
      const q = url.searchParams.get("q").toLowerCase();
      res.end(JSON.stringify(Object.entries(library).filter(([, item]) => item.index?.toLowerCase().includes(q)).map(([id]) => ({ data: { key: `F${id}`, parentItem: id, itemType: "attachment", contentType: "application/pdf", title: "PDF" } }))));
    } else if (full && library[full]?.index) res.end(JSON.stringify({ content: library[full].index, indexedPages: 2, totalPages: 65 }));
    else if (url.pathname === "/items/top") {
      const q = url.searchParams.get("q");
      res.end(JSON.stringify(q === "none" ? [] : [data("PAPER001"), { data: { key: "NOTE0001", itemType: "note" } }, { data: { key: "CHILD001", itemType: "attachment", parentItem: "PAPER001" } }]));
    } else if (child) {
      const item = library[child];
      res.end(JSON.stringify(item.pdf || item.gone ? [{ data: { key: `F${child}`, itemType: "attachment", contentType: "application/pdf", title: "PDF" } }] : []));
    } else if (file) res.end(pathToFileURL(path.join(dir, `${file}.pdf`)).href);
    else if (key && library[key]) res.end(JSON.stringify(data(key)));
    else { res.statusCode = 404; res.end(); }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  zotero = createZotero(`http://127.0.0.1:${server.address().port}`);
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test("search lists items, not notes or child files", async () => {
  assert.equal(await search(zotero, { query: "x" }), "- PAPER001 · preprint · Title PAPER001 (Ng, 2020)");
  assert.match(await search(zotero, { query: "none" }), /^No match/);
});

test("a paper opens as full text with page markers and its path", async () => {
  const result = await open(zotero, { key: "PAPER001" });
  assert.match(result, /5 PDF pages\nFile: .*lh zotero ñ .*PAPER001\.pdf/);
  assert.match(result, /--- PDF page 5 ---\nPage 5 explains/);
});

test("a book opens as its bookmarks with page ranges, never as text", async () => {
  const result = await open(zotero, { key: "MARKED01" });
  assert.match(result, /- One \(PDF pages 3-19\)\n- Two \(PDF pages 20-40\)\n- Three \(PDF pages 41-70\)/);
  assert.doesNotMatch(result, /explains one idea/);
});

test("a chapter opens by page range", async () => {
  const result = await open(zotero, { key: "MARKED01", pages: "20-21" });
  assert.match(result, /PDF page 20 ---[\s\S]*PDF page 21 ---/);
  assert.doesNotMatch(result, /PDF page 22/);
  await assert.rejects(open(zotero, { key: "MARKED01", pages: "71" }), /No such pages/);
  await assert.rejects(open(zotero, { key: "MARKED01", pages: "chapter 2" }), /No such pages/);
});

test("without bookmarks, the printed contents pages are used", async () => {
  const result = await open(zotero, { key: "PLAIN001" });
  assert.match(result, /printed page numbers[\s\S]*PDF page 2 ---\nContents/);
  assert.doesNotMatch(result, /PDF page 3 ---/);
});

test("a scan is sent to the tool that sees pages", async () => {
  assert.match(await open(zotero, { key: "SCANNED1" }), /scan without text or bookmarks[\s\S]*`pdf` tool/);
  assert.match(await open(zotero, { key: "SCANNED1", pages: "4-6" }), /probably scanned/);
});

test("long text stops with the pages that remain", async () => {
  const result = await open(zotero, { key: "LONG0001" });
  assert.ok(result.length < 45_000, "Claude Code does not deliver much larger results");
  assert.match(result, /longer than one answer/);
  const rest = /Continue with pages "(\d+)-60"\.\]$/.exec(result);
  assert.ok(rest);
  assert.match(await open(zotero, { key: "LONG0001", pages: `${rest[1]}-60` }), new RegExp(`--- PDF page ${rest[1]} ---`));
});

test("missing files and items say what to do", async () => {
  assert.match(await open(zotero, { key: "NOPDF001" }), /no PDF in Zotero/);
  await assert.rejects(open(zotero, { key: "MISSING1" }), /not at the place Zotero has on record/);
  await assert.rejects(open(zotero, { key: "UNKNOWN1" }), /no such item/);
  await assert.rejects(createZotero("http://127.0.0.1:9").search("x", 1), /open Zotero Desktop/);
});

test("a cancelled call rejects and Zotero only ever receives GET", async () => {
  await assert.rejects(open(zotero, { key: "PAPER001" }, AbortSignal.abort()));
  assert.deepEqual([...methods], ["GET"]);
});

test("pure helpers", () => {
  assert.deepEqual(parsePages("3, 5-7,6", 6), [3, 5, 6]);
  assert.equal(looksLikeContents(prose(1)), false);
  const unnumbered = "Chapter 3\nGraphing\n3.1 Continuity\n3.2 Increasing functions\n3.3 Concavity";
  assert.equal(looksLikeContents(unnumbered), false);
  assert.equal(looksLikeContents(unnumbered, true), true);
  assert.equal(looksLikeContents(`Contents\n${unnumbered}`), true);
  const deep = [{ level: 0, title: "A" }, { level: 1, title: "A1" }, { level: 1, title: "A2" }, { level: 0, title: "B" }];
  assert.equal(formatOutline(deep, 2), "- A\n- B\n[2 deeper or later entries not shown]");
});

test("the built plugin registers its tools and instructions", () => {
  const plugin = createRequire(import.meta.url)("../dist/backend.cjs");
  const instructions = [], registered = [];
  plugin.activate({ registerInstructions: (x) => instructions.push(x), registerTools: (x) => registered.push(x) });
  assert.deepEqual(instructions.map((x) => x.agents[0]), ["prober", "teacher", "practice"]);
  assert.deepEqual(registered[0].create({}).map((tool) => tool.name), ["zotero_search", "zotero_find", "zotero_open"]);
});

test("the build leaves the app's own pdf.js worker alone", () => {
  const script = 'require("./dist/backend.cjs"); console.log(Object.keys(globalThis).filter((k) => /worker/i.test(k)).join())';
  const out = execFileSync(process.execPath, ["-e", script], { cwd: new URL("..", import.meta.url), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  assert.equal(out.trim().split("\n").at(-1), "__learnharnessZoteroPdfWorker");
});

test("contents entries survive when the index joins them on one line", () => {
  const entries = contentsEntries("4.2 Extrema of Functions 263 4.3 Lagrange Multipliers . . . . 278 True/False Exercises 299");
  assert.deepEqual(entries[1], { number: "4.3", title: "Lagrange Multipliers", page: 278 });
  assert.equal(entries.length, 3);
});

test("topics match across plurals, accents, hyphens and ligatures", () => {
  assert.equal(normalize("Lagrange’s Multipliers"), normalize("lagrange multiplier"));
  assert.equal(normalize("Kullback-Leibler"), "kullback leibler");
  assert.equal(normalize("Transformación de coeﬁcientes"), "transformacion de coeficiente");
  assert.equal(matchIndexed("nothing here", ["entropy"]).score, 0);
});

test("the shelf ranks the book that teaches an idea above the paper that uses it", async () => {
  const result = await find(zotero, { topics: ["Lagrange multipliers"] });
  assert.match(result, /4\.3 Lagrange Multipliers \(printed page 278\)/);
  assert.ok(result.indexOf("SHELF001") < result.indexOf("USES0001"));
  assert.match(await find(zotero, { topics: ["Sinkhorn"] }), /^Nothing in the indexed text/);
});

test("inside a book the section start beats the chapter opening and later pages", async () => {
  const result = await find(zotero, { topics: ["Lagrange multipliers"], key: "SHELF001" });
  assert.equal(/PDF page (\d+)/.exec(result)[1], "4");
  assert.match(await find(zotero, { topics: ["Sinkhorn"], key: "SHELF001" }), /No page names/);
  assert.match(await find(zotero, { topics: ["Sinkhorn"], key: "SCANNED1" }), /scan without text/);
});
