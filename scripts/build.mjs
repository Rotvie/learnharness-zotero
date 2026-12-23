import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const out = path.join(root, "dist");
if (fs.existsSync(path.join(out, "data"))) throw new Error("Refusing to build over plugin data.");
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out);
/** LearnHarness runs pdf.js in the same process and both would share one global worker.
 * Give this copy its own name, so different versions can never meet. */
const ownWorker = {
  name: "own-pdf-worker",
  setup(build) {
    build.onLoad({ filter: /(pdfjs-dist[\\/]legacy[\\/]build[\\/]pdf(\.worker)?\.mjs|src[\\/]pdf\.js)$/ }, (args) => {
      const source = fs.readFileSync(args.path, "utf8");
      if (!source.includes("globalThis.pdfjsWorker")) throw new Error(`pdf.js changed: check its worker global in ${args.path}`);
      return { contents: source.replaceAll("globalThis.pdfjsWorker", "globalThis.__learnharnessZoteroPdfWorker"), loader: "js" };
    });
  },
};

await build({
  absWorkingDir: root,
  entryPoints: ["src/backend.js"],
  outfile: path.join(out, "backend.cjs"),
  bundle: true,
  minify: true,
  format: "cjs",
  platform: "node",
  target: "node24",
  legalComments: "eof",
  plugins: [ownWorker],
  // pdf.js is ESM and resolves optional Node helpers from its own URL.
  banner: { js: "const __pluginUrl = require('node:url').pathToFileURL(__filename).href;" },
  define: { "import.meta.url": "__pluginUrl" },
});
fs.copyFileSync(path.join(root, "manifest.json"), path.join(out, "manifest.json"));
fs.copyFileSync(path.join(root, "node_modules/pdfjs-dist/LICENSE"), path.join(out, "PDFJS-LICENSE.txt"));
fs.copyFileSync(path.join(root, "LICENSE"), path.join(out, "LICENSE.txt"));
console.log(`backend.cjs: ${fs.statSync(path.join(out, "backend.cjs")).size} bytes`);
