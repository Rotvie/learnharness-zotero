// Client for the local API of Zotero Desktop. Only GET, only loopback.
import { fileURLToPath } from "node:url";

const DEFAULT_BASE = "http://localhost:23119/api/users/0";

export class ZoteroError extends Error {}

export function createZotero(base = DEFAULT_BASE) {
  async function get(route, signal) {
    let response;
    try {
      const limit = AbortSignal.timeout(15_000);
      response = await fetch(base + route, { signal: signal ? AbortSignal.any([signal, limit]) : limit });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new ZoteroError("Zotero is not answering. Ask the learner to open Zotero Desktop.");
    }
    if (response.status === 403) {
      throw new ZoteroError("Zotero's local API is off. In Zotero: Settings → Advanced → allow other applications to communicate with Zotero.");
    }
    if (response.status === 404) throw new ZoteroError("Zotero has no such item or file. Search again and use a key from the results.");
    if (!response.ok) throw new ZoteroError(`Zotero answered with HTTP ${response.status}.`);
    return response;
  }
  const json = async (route, signal) => (await get(route, signal)).json();

  return {
    /** Matches title, creators, year and citation key. An empty query lists the newest items. */
    async search(query, limit, signal) {
      const params = new URLSearchParams({ format: "json", limit: String(limit) });
      if (query) params.set("q", query);
      else {
        params.set("sort", "dateAdded");
        params.set("direction", "desc");
      }
      const items = (await json(`/items/top?${params}`, signal)).map((item) => item.data);
      return items.filter((data) => data.itemType !== "note" && !data.parentItem).map(describe);
    },
    /** PDFs whose indexed text holds every word of the query, with the item each belongs to. */
    async searchInside(query, limit, signal) {
      const params = new URLSearchParams({ format: "json", itemType: "attachment", qmode: "everything", q: query, limit: String(limit) });
      const files = (await json(`/items?${params}`, signal)).map((item) => item.data).filter((data) => data.contentType === "application/pdf");
      return files.map((data) => ({ key: data.key, parent: data.parentItem, title: data.title }));
    },
    async item(key, signal) {
      return describe((await json(`/items/${key}`, signal)).data);
    },
    /** Zotero's own text of a PDF, pages split by form feeds. Undefined when it is not indexed. */
    async indexedText(attachmentKey, signal) {
      try {
        const { content, indexedPages, totalPages } = await json(`/items/${attachmentKey}/fulltext`, signal);
        return content ? { content, indexedPages, totalPages } : undefined;
      } catch (error) {
        if (error instanceof ZoteroError) return undefined;
        throw error;
      }
    },
    async open(key, signal) {
      let item = (await json(`/items/${key}`, signal)).data;
      let files;
      if (item.itemType === "attachment") {
        files = [item];
        if (item.parentItem) item = (await json(`/items/${item.parentItem}`, signal)).data;
      } else {
        files = (await json(`/items/${key}/children?limit=100`, signal)).map((child) => child.data);
      }
      const pdfs = files.filter((file) => file.contentType === "application/pdf");
      return { ...describe(item), abstract: item.abstractNote || undefined, pdfs: pdfs.map((file) => ({ key: file.key, title: file.title })) };
    },
    /** Works for stored and linked files. Zotero answers with a file:// URL. */
    async filePath(attachmentKey, signal) {
      const url = (await (await get(`/items/${attachmentKey}/file/view/url`, signal)).text()).trim();
      if (!url.startsWith("file://")) throw new ZoteroError("Zotero did not return a local file for this PDF.");
      return fileURLToPath(url);
    },
  };
}

function describe(data) {
  return {
    key: data.key,
    type: data.itemType,
    title: data.title || "Untitled",
    creators: (data.creators ?? []).map((c) => c.lastName || c.name).filter(Boolean),
    year: /\d{4}/.exec(data.date ?? "")?.[0],
    citekey: data.citationKey || undefined,
  };
}
