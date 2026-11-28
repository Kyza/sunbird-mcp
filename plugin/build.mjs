// Builds the single file Sunbird loads. The banner lines are read from manifest.ts without a TS
// runtime: esbuild compiles it to CJS in memory and we take its default export.
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

const manifestBuild = await build({
  entryPoints: [join(here, "manifest.ts")],
  bundle: true,
  format: "cjs",
  platform: "node",
  write: false,
  logLevel: "silent",
});
const mod = { exports: {} };
new Function("module", "exports", manifestBuild.outputFiles[0].text)(mod, mod.exports);
const manifest = mod.exports.default;

const banner = [
  `// @description ${manifest.description}`,
  `// @version ${manifest.version}`,
  `// @author ${manifest.author}`,
  `// @permissions ${(manifest.permissions ?? []).join(" ")}`,
].join("\n");

await build({
  entryPoints: [join(here, "src/index.ts")],
  outfile: join(here, "sunbird-mcp.js"),
  bundle: true,
  format: "iife",
  target: "es2023",
  banner: { js: banner },
  logLevel: "info",
});
