# Zotero for LearnHarness

A community plugin for [LearnHarness](https://github.com/amosblomqvist/learnharness) that turns a paper or book from your Zotero library into a lesson plan.

- **Paper:** the tutor reads it, works back from its central claim to what each step assumes, probes that, and plans only what you lack.
- **Book:** the tutor reads the contents (bookmarks, printed contents pages, or page images for a scan), maps the chapters by dependency, and opens one Teach session per chapter.

It only reads. Nothing in your Zotero library changes.

## Use

Keep Zotero open and start a Teach session:

> I want to follow the full derivation in the Layer Normalization paper. It's in my Zotero.

> I want to cover the book Understanding Analysis by Abbott. It's in my Zotero.

For a book, the tutor ends the map with the request that opens the first chapter in a new session.

## Requirements

- LearnHarness 0.9.3 or newer.
- Zotero 7 or newer on the same computer, with Settings → Advanced → "Allow other applications on this computer to communicate with Zotero" on.

Tested on macOS with Zotero 10. Windows and Linux have not been tried in the app yet.

## Install

Find your plugins folder in LearnHarness: Settings → Community plugins.

**From a release.** Download `learnharness-zotero-<version>.zip` and extract it into the plugins folder, so that `<plugins folder>/learnharness-zotero/dist/manifest.json` exists.

**From source.** Needs Node.js 24 or newer.

```sh
npm ci
npm run install:local -- "<plugins folder>"
```

Then restart LearnHarness and enable **Zotero** in Settings → Community plugins. To update, install again and restart.

## How it works

Two tools for the prober, teacher and practice agents, plus short instructions for each:

- `zotero_search` finds items by title, author, year or citation key.
- `zotero_open` returns a paper's text, or a book's contents with PDF page ranges. With `pages` it reads a chapter.

Equations and scans are read by LearnHarness's own `pdf` tool.

## Privacy

- The plugin sends only GET requests, to Zotero's local API on this computer. It has no account, key, telemetry or server of its own.
- What it reads (search results, file paths and text from the PDF) goes to the model you use in LearnHarness and is saved in that session.
- It opens a PDF wherever Zotero says it is, even if you restrict folders in LearnHarness's File access.

## Limits

- PDF only, no EPUB or web snapshots. Personal library only, no group libraries.
- A PDF stored only in the cloud downloads when opened.
- The chapter map lives in the session that made it. There is no progress tracker for a whole book.

## Develop

`npm test` builds and tests against a fake Zotero. `npm run package` also makes the release ZIP.

## License

[MIT](LICENSE). The build includes [pdf.js](https://github.com/mozilla/pdf.js) (Apache-2.0).
