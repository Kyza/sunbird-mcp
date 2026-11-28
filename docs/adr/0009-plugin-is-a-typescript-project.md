# The plugin is a TypeScript project; the artifact is one bundled file

**Status:** proposed — agreed, not yet built

The plugin began as one hand-written `sunbird-mcp.js` (~250 lines) holding the chain, the settings schema
and five Op executors. With nineteen Tools behind ten switches it stops being readable as one file, so the
source moves to `plugin/src/*.ts` with `manifest.ts` beside it, and `plugin/build.mjs` (esbuild, IIFE,
es2023) emits the single `plugin/sunbird-mcp.js` that Sunbird loads — banner lines generated from the
manifest, artifact committed so the load path never changes.

**Considered options:** keep one hand-written file (rejected — no typecheck against `reference/phoenix.d.ts`,
and every tool added widens an already long file); `tsc` emit instead of a bundler (rejected — a single
loadable IIFE needs bundling anyway, and esbuild also produces the banner); ship TypeScript (impossible —
the host runs the file as JavaScript).

**Consequences:** two devDependencies (`esbuild`, `typescript`) and an `npm install` before a build, in a
repo that otherwise needs nothing but cargo. Tests run against the built artifact rather than the sources,
so they cover what actually ships; `tsc --noEmit` covers the types. The artifact must keep `phoenix` as a
free identifier — the host evaluates the file as `Function("phoenix", source)` — so importing it, or
shadowing it, silently breaks every Op.
