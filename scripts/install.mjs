// Copies the built dist/ into a LearnHarness plugins folder. Leaves the plugin's data/ alone.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const { id } = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const plugins = process.argv[2];
if (!plugins || !fs.existsSync(plugins)) {
  console.error('Usage: npm run install:local -- "<plugins folder>"\nFind the folder in LearnHarness: Settings → Community plugins.');
  process.exit(1);
}
const target = path.join(plugins, id, "dist");
if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`Refusing to replace a linked folder: ${target}`);
fs.rmSync(target, { recursive: true, force: true });
fs.cpSync(path.join(root, "dist"), target, { recursive: true });
console.log(`Installed in ${target}\nRestart LearnHarness, then enable Zotero in Settings → Community plugins.`);
