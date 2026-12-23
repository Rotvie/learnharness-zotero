import { createZotero, ZoteroError } from "./zotero.js";
import { contentsPages, formatOutline, hasText, openPdf, outline, parsePages, readPages } from "./pdf.js";
import { matchIndexed, matchPages } from "./shelf.js";
import { PRACTICE, PROBER, TEACHER } from "./instructions.js";

/** Longer than this, or a book, opens as a structure instead of full text. */
const FULL_TEXT_PAGES = 60;
/** Claude Code moves larger tool results to a file the tutor cannot open: 47,000 characters
 * arrived whole, 89,000 did not. Keep the whole answer below the smaller figure. */
const TEXT_BUDGET = 38_000;
const PAPER_OUTLINE_LINES = 60;
const OUTLINE_LINES = 250;
const OUTLINE_BUDGET = 38_000;
const OPEN_TIMEOUT_MS = 180_000;
const BOOK_TYPES = new Set(["book", "thesis"]);

const SHELF_RESULTS = 8;
const PAGE_RESULTS = 8;

const MORE = "[Stopped for length. Continue with pages";

const text = (value) => ({ content: [{ type: "text", text: value }], details: undefined });

async function guarded(signal, run) {
  try {
    return text(await run());
  } catch (error) {
    signal?.throwIfAborted();
    const message = error instanceof ZoteroError ? error.message : `Could not read this source: ${error?.message ?? error}`;
    return { ...text(message), isError: true };
  }
}

const byline = (item) => [item.creators.join(", "), item.year].filter(Boolean).join(", ");
const heading = (item) => `${item.title}${byline(item) ? ` (${byline(item)})` : ""}`;

export async function search(zotero, { query = "", limit = 10 }, signal) {
  const items = await zotero.search(query.trim(), limit, signal);
  if (!items.length) return "No match. Try fewer words: a surname, one title word or the citation key.";
  return items.map((item) => `- ${item.key} · ${item.type} · ${heading(item)}${item.citekey ? ` · @${item.citekey}` : ""}`).join("\n");
}

export async function open(zotero, { key, pages }, signal) {
  const item = await zotero.open(key, signal);
  if (!item.pdfs.length) {
    return `${heading(item)}\nThis item has no PDF in Zotero.${item.abstract ? `\n\nAbstract: ${item.abstract}` : ""}\n\nAsk the learner to attach one. Don't plan from the abstract alone.`;
  }
  const [file, ...others] = item.pdfs;
  const path = await zotero.filePath(file.key, signal);
  const { doc, close } = await load(path, signal);
  try {
    const facts = [heading(item), `Zotero key: ${item.key} · ${item.type} · ${doc.numPages} PDF pages`, `File: ${path}`];
    if (others.length) facts.push(`Other PDFs on this item, open by key: ${others.map((other) => `${other.key} (${other.title})`).join(", ")}`);
    return `${facts.join("\n")}\n\n${await body(doc, item, pages, signal)}`;
  } finally {
    await close();
  }
}

/** Which books and papers explain a topic. With a key, which pages of that one do. */
export async function find(zotero, { topics, key }, signal) {
  const wanted = topics.map((topic) => topic.trim()).filter(Boolean);
  if (!wanted.length) throw new ZoteroError("Give at least one topic.");
  return key ? findInside(zotero, wanted, key, signal) : findOnShelf(zotero, wanted, signal);
}

async function findOnShelf(zotero, topics, signal) {
  const files = new Map();
  for (const topic of topics) for (const file of await zotero.searchInside(topic, 100, signal)) files.set(file.key, file);
  const found = [];
  const queue = [...files.values()];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let file; (file = queue.pop()); ) {
      const [indexed, item] = await Promise.all([zotero.indexedText(file.key, signal), file.parent ? zotero.item(file.parent, signal) : undefined]);
      if (!indexed || !item) continue;
      const match = matchIndexed(indexed.content, topics);
      if (match.score) found.push({ item, match, isBook: BOOK_TYPES.has(item.type), indexed });
    }
  }));
  const rank = (entry) => entry.match.score + (entry.isBook ? 8 : 0);
  const best = [...new Map(found.sort((a, b) => rank(a) - rank(b)).map((entry) => [entry.item.key, entry])).values()].reverse().slice(0, SHELF_RESULTS);
  if (!best.length) return `Nothing in the indexed text of the library covers: ${topics.join(", ")}. Try the usual textbook name of the idea, or a broader one. If that finds nothing either, say it is not on the learner's shelf.`;
  const lines = best.map(({ item, match }) => {
    const rows = [`- ${item.key} · ${item.type} · ${heading(item)}`];
    for (const entry of match.contents) rows.push(`    contents: ${[entry.number, entry.title].filter(Boolean).join(" ")} (printed page ${entry.page})`);
    for (const passage of match.passages) rows.push(`    PDF page ${passage.page}, ${passage.count}×: “${passage.snippet}”`);
    return rows.join("\n");
  });
  return `${lines.join("\n")}\n\nThese are leads, not citations. Zotero usually indexes only the first 100 pages of a PDF, so a long book shows mainly its contents page. Call zotero_find again with the \`key\` of the best one to get the exact PDF pages.`;
}

async function findInside(zotero, topics, key, signal) {
  const item = await zotero.open(key, signal);
  if (!item.pdfs.length) throw new ZoteroError(`${heading(item)} has no PDF in Zotero.`);
  const path = await zotero.filePath(item.pdfs[0].key, signal);
  const { doc, close } = await load(path, signal);
  try {
    const head = `${heading(item)}\nZotero key: ${item.key} · ${doc.numPages} PDF pages\nFile: ${path}`;
    const hits = await matchPages(doc, topics, await outline(doc, signal), signal);
    if (!hits.length) {
      return (await hasText(doc, signal))
        ? `${head}\n\nNo page names: ${topics.join(", ")}. Try the book's own wording, or open its contents with zotero_open.`
        : `${head}\n\nThis PDF is a scan without text, so it can't be searched. Open its contents with zotero_open.`;
    }
    const lines = hits.slice(0, PAGE_RESULTS).map((hit) =>
      `- PDF page ${hit.page}${hit.section ? ` · in “${hit.section}”` : ""}${hit.starts ? ` · heading “${hit.heading}”` : ""} · ${hit.count}×: “${hit.snippet}”`);
    return `${head}\n\n${lines.join("\n")}\n\nOpen the best page with zotero_open and read it before you send the learner there.`;
  } finally {
    await close();
  }
}

async function load(path, signal) {
  const limit = AbortSignal.timeout(OPEN_TIMEOUT_MS);
  try {
    return await openPdf(path, signal ? AbortSignal.any([signal, limit]) : limit);
  } catch (error) {
    signal?.throwIfAborted();
    if (error?.code === "ENOENT") throw new ZoteroError(`The PDF is not at the place Zotero has on record: ${path}`);
    if (limit.aborted || error?.syscall) {
      throw new ZoteroError(`The PDF could not be read. If it is stored only in the cloud, ask the learner to open it once and try again: ${path}`);
    }
    throw error;
  }
}

async function body(doc, item, pages, signal) {
  if (pages) {
    const list = parsePages(pages, doc.numPages);
    if (!list?.length) throw new ZoteroError(`No such pages: "${pages}". Use a form like "12-30" within 1-${doc.numPages}.`);
    return fullText(doc, list, signal);
  }
  if (!BOOK_TYPES.has(item.type) && doc.numPages <= FULL_TEXT_PAGES) {
    const all = Array.from({ length: doc.numPages }, (_, i) => i + 1);
    const result = await fullText(doc, all, signal);
    if (!result.includes(MORE)) return result;
    const sections = await outline(doc, signal);
    const map = sections.length >= 3 ? `Sections:\n${formatOutline(sections, PAPER_OUTLINE_LINES).slice(0, 5_000)}\n\n` : "";
    return `This paper is longer than one answer. Only its first pages are here; the last line says how to continue.\n\n${map}${result}`;
  }
  const readable = await hasText(doc, signal);
  const scan = readable ? "" : "\n\nThis PDF is a scan without text. Read any chapter with the `pdf` tool, which sees the pages as images.";
  const entries = await outline(doc, signal);
  if (entries.length >= 3) return `Contents, from the PDF's bookmarks:\n${formatOutline(entries, OUTLINE_LINES).slice(0, OUTLINE_BUDGET)}${scan}`;
  if (!readable) {
    return `This PDF is a scan without text or bookmarks. Dispatch the \`pdf\` tool with the file path and ask: "Render PDF pages 3-20, find the table of contents and transcribe every chapter and section with its printed page number. Also report which PDF page chapter 1 starts on." Wait for that brief before planning.`;
  }
  const found = await contentsPages(doc, signal);
  if (found.length) {
    const { text: contents } = await readPages(doc, found, TEXT_BUDGET, signal);
    return `This PDF has no bookmarks. These look like its contents pages. The numbers in them are printed page numbers: find the offset to PDF pages by opening the start of a chapter.\n\n${contents}`;
  }
  return "This PDF has no bookmarks and no contents page was found in its first 40 pages. Open a few page ranges to find how it is divided, and tell the learner the structure is your reading of it.";
}

async function fullText(doc, list, signal) {
  const result = await readPages(doc, list, TEXT_BUDGET, signal);
  if (result.characters < 40 * list.length && !result.next) {
    return `These pages have almost no text, so they are probably scanned. Read them with the \`pdf\` tool, which sees them as images.\n\n${result.text}`;
  }
  return result.next ? `${result.text}\n\n${MORE} "${result.next}-${list.at(-1)}".]` : result.text;
}

const tools = (zotero) => [
  {
    name: "zotero_search",
    label: "Search Zotero",
    description: "Search the learner's own Zotero library by title words, author, year or citation key. Returns item keys for zotero_open. An empty query lists the newest items.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "A few words, a surname or a citation key" },
        limit: { type: "integer", minimum: 1, maximum: 25, description: "Default 10" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    execute: (_id, input, signal) => guarded(signal, () => search(zotero, input, signal)),
  },
  {
    name: "zotero_find",
    label: "Find in Zotero books",
    description:
      "Find where the learner's own books and papers explain an idea. Without `key` it searches inside the whole library and lists the best sources. With `key` it searches every page of that one and returns the exact PDF pages. Use it when the learner lacks a prerequisite.",
    parameters: {
      type: "object",
      properties: {
        topics: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 5, description: 'The idea under the names a textbook would use, such as ["KL divergence", "Kullback-Leibler", "relative entropy"]. Short names, not sentences. Add the Spanish name if the library has Spanish books.' },
        key: { type: "string", pattern: "^[A-Z0-9]{8}$", description: "Item key, to search the pages of one source" },
      },
      required: ["topics"],
      additionalProperties: false,
    },
    execute: (_id, input, signal) => guarded(signal, () => find(zotero, input, signal)),
  },
  {
    name: "zotero_open",
    label: "Open from Zotero",
    description:
      "Open a paper or book from the learner's Zotero library. A paper returns its text by page. A book or long document returns only its contents with PDF page ranges; pass `pages` to read a chapter. Also returns the file path for the pdf tool.",
    parameters: {
      type: "object",
      properties: {
        key: { type: "string", pattern: "^[A-Z0-9]{8}$", description: "Item key from zotero_search" },
        pages: { type: "string", description: 'PDF pages to read, such as "47-80" or "3,5-9". Omit it on the first call.' },
      },
      required: ["key"],
      additionalProperties: false,
    },
    execute: (_id, input, signal) => guarded(signal, () => open(zotero, input, signal)),
  },
];

export function activate(ctx) {
  const zotero = createZotero();
  ctx.registerInstructions({ agents: ["prober"], text: PROBER });
  ctx.registerInstructions({ agents: ["teacher"], text: TEACHER });
  ctx.registerInstructions({ agents: ["practice"], text: PRACTICE });
  ctx.registerTools({ agents: ["prober", "teacher", "practice"], create: () => tools(zotero) });
}
