// Builds the release ZIP in the layout the LearnHarness catalog accepts: <id>/dist/.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const { id, version } = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
if (version !== JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version) throw new Error("manifest.json and package.json have different versions.");
const release = path.join(root, "release");
fs.rmSync(release, { recursive: true, force: true });
fs.cpSync(path.join(root, "dist"), path.join(release, id, "dist"), { recursive: true });
execFileSync("zip", ["-r", "-X", "-q", `${id}-${version}.zip`, id], { cwd: release });
console.log(path.join(release, `${id}-${version}.zip`));
