// Builds the single file Sunbird loads. The banner lines are read from manifest.ts without a TS
// runtime: esbuild compiles it to CJS in memory and we take its default export.
// The native bridge's SHA-256 is computed from the built cdylib and baked into the bundle.
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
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

const libName =
  process.platform === "darwin"
    ? "libsunbird_mcp.dylib"
    : process.platform === "win32"
      ? "sunbird_mcp.dll"
      : "libsunbird_mcp.so";
const nativeLib =
  process.env.SUNBIRD_MCP_NATIVE_LIB ?? join(here, "..", "target", "release", libName);
if (!existsSync(nativeLib)) {
  console.error(
    `native bridge not found at ${nativeLib}; build it first with: cargo build --release -p sunbird-mcp`,
  );
  process.exit(1);
}
const nativeSha256 = createHash("sha256").update(readFileSync(nativeLib)).digest("hex");
const nativeUrl =
  process.env.SUNBIRD_MCP_NATIVE_URL ?? `https://sunbird-mcp.invalid/${libName}`;
if (!nativeUrl.startsWith("https://")) {
  console.error(`SUNBIRD_MCP_NATIVE_URL must start with https:// (got ${nativeUrl})`);
  process.exit(1);
}
if (!process.env.SUNBIRD_MCP_NATIVE_URL) {
  console.warn(
    `SUNBIRD_MCP_NATIVE_URL is not set; using placeholder ${nativeUrl}. ` +
      "This is fine when the library is already in Sunbird's native cache, not for distribution.",
  );
}

const bannerLines = [
  `// @description ${manifest.description}`,
  `// @version ${manifest.version}`,
  `// @author ${manifest.author}`,
];
if (manifest.minSunbird) bannerLines.push(`// @min-sunbird ${manifest.minSunbird}`);
if (manifest.minDiscord) bannerLines.push(`// @min-discord ${manifest.minDiscord}`);
if (manifest.platform) {
  const platform = Array.isArray(manifest.platform)
    ? manifest.platform.join(",")
    : manifest.platform;
  bannerLines.push(`// @platform ${platform}`);
}
if (manifest.permissions) bannerLines.push(`// @permissions ${manifest.permissions.join(" ")}`);

await build({
  entryPoints: [join(here, "src", "index.ts")],
  outfile: join(here, "sunbird-mcp.js"),
  bundle: true,
  format: "iife",
  target: "es2023",
  banner: { js: bannerLines.join("\n") },
  define: {
    __SUNBIRD_MCP_NATIVE_URL__: JSON.stringify(nativeUrl),
    __SUNBIRD_MCP_NATIVE_SHA256__: JSON.stringify(nativeSha256),
  },
  logLevel: "info",
});
