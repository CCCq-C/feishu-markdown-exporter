import { build } from "esbuild";
import { mkdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(root, "build");

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await build({
  entryPoints: ["background", "popup", "offscreen", "extractor"].map((name) => resolve(root, "src", name + ".js")),
  bundle: true,
  format: "iife",
  target: "chrome120",
  outdir: output,
  legalComments: "none",
});
