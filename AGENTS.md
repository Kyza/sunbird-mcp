# Working on sunbird-mcp

Discord control for an agent running on the same desktop, through a Sunbird
(Phoenix) plugin and a native library loaded into Discord. No bot token, no OAuth: every Discord
call runs as the signed-in user's own session.

## Core Flow

An MCP client connects to `http://127.0.0.1:8787/mcp` with `Authorization: Bearer <API key>`.
The native bridge (a Rust cdylib loaded by the JS plugin with `phoenix.native.load(url, sha256)`)
verifies the key against SHA-512 verifiers supplied by the plugin, turns the Tool call into an Op,
and queues it. The plugin polls `sunbird_mcp_next` through `phoenix.native.call`, executes the
`phoenix.<path>` call (or `eval`), and posts the answer with `sunbird_mcp_result`. That chain is the
only path to Discord; never add another.

Raw API keys exist only in the plugin's memory, for the single generation that copies and shows
one; they are never persisted. The plugin stores only each key's SHA-512 verifier (in the system
keychain through `phoenix.secrets`, falling back to `phoenix.storage`). The bridge only ever
receives `{name, verifier}`. Keys may be renamed, but a raw key can never be shown or copied again.
There is no separate bridge process, no `X-Bridge-Secret`, and no plugin-to-bridge secret file.

## Workspace Overview

A Rust workspace (`bridge`) plus a TypeScript plugin:

- `bridge/src/lib.rs`: library entry; exports the modules that make the cdylib.
- `bridge/src/native.rs`: the Sunbird native ABI exports (`sunbird_native_init`,
  `sunbird_native_unload`, `sunbird_mcp_start`, `sunbird_mcp_set_keys`, `sunbird_mcp_next`,
  `sunbird_mcp_result`, `sunbird_mcp_status`, `sunbird_mcp_stop`), the global `SERVER` handle,
  and the tokio runtime around the HTTP server.
- `bridge/src/server.rs`: the axum MCP server (`/mcp` through rmcp Streamable HTTP,
  `/health`), the Bearer-key middleware, the `Handler` and `run_tool`.
- `bridge/src/tools.rs`: the Tool registry. One MCP Tool per Sunbird namespace
  (`discord`, `ui`, `messages`, `gateway`, `commands`, `settings`, `storage`, `secrets`, `stores`,
  `themes`, `spotify`, `fonts`, `files`, `native`, `bridge`, `log`, `phoenix`, `fetch`, `eval`),
  the method enums, argument validation, JSON Schemas, Op construction, timeouts and the reserved
  `sunbird-mcp-` prefix check.
- `bridge/src/auth.rs`: SHA-512 verifiers, `KeyVerifier`, constant-time compare, `verify`.
- `bridge/src/chain.rs`: the Op queue (`call`, `poll`, `complete`), one Op in flight, timeouts.
- `bridge/tests/acceptance.rs`: HTTP tests of auth, `tools/list`, `tools/call` and errors with a
  fake plugin polling the chain.
- `plugin/src/index.ts`: entry; loads keys, sets up settings and the Op loop.
- `plugin/src/keys.ts`: named API keys, one-time raw key return, verifier-only keychain/fallback
  storage, SHA-512 verifiers, rename/revoke.
- `plugin/src/bridge.ts`: loads the native library, starts/restarts the server, polls Ops and
  delivers results; reads `phoenix.discord.me()` on start and on account switch and reports the
  user's `premium_type` to the bridge so MCP instructions state the 2,000/4,000-character message
  limit. Logs Op name/path only.
- `plugin/src/ops.ts`: executes `call` (dot-path into `phoenix`, byte-marker decoding,
  FetchResponse handling, value encoding) and `eval`.
- `plugin/src/bytes.ts`: base64/hex/UTF-8 helpers, `decodeByteMarkers`, `encodeValue`, `jsonSafe`.
- `plugin/src/settings.ts`: settings rows (Generate API Key, Show API Keys, Bridge Port,
  Restart Bridge), the plugin-page workflows (the one-time naming page and the API Keys page
  with rename/revoke controls) opened with `openPage` so they stay visible above Sunbird's
  settings view.
- `plugin/src/phoenix.d.ts`: references `reference/phoenix.d.ts` (Sunbird v0.8.9 types).
- `plugin/test/fake.mjs` and `plugin/test/plugin.test.mjs`: the bundle run as
  `Function("phoenix", source)` against a fake `phoenix` (including a fake native bridge).
- `scripts/native-smoke.py` / `scripts/smoke.sh`: loads the real cdylib through the native ABI with
  Python ctypes, acts as the JS plugin, and drives the real MCP server over HTTP.

Layering: the plugin executes Ops and holds the raw keys; the bridge owns the MCP server, the auth
check, the Tool registry and validation. Put a rule where it can be tested without the other half.

## Language and Formatting

- Rust, edition 2021, stable toolchain, default rustfmt (there is no
  `rustfmt.toml` here).
- TypeScript, `strict`, es2023, bundled by esbuild into the one IIFE Sunbird
  loads. `plugin/sunbird-mcp.js` is generated: never edit it by hand.
- `phoenix` is a free identifier - the host runs the bundle as
  `Function("phoenix", source)`. Never import it, never shadow it.

Style authority is the [Google Rust Style
Guide](https://github.com/google/rustguide), except where this
file says otherwise. The rules that matter most here:

- No glob imports of our own crates, and define no preludes.
- One module per `use` statement: no `::` inside the `{..}` block.
- Qualify calls to top-level functions with the module name
  (`mem::transmute(y)`), and import types unqualified (`use regex::Regex`).
- Prefer borrows over `clone()`; avoid `Rc`/`Arc` unless the alternative
  ownership structure is unreasonably complex.
- Accept `&T`, `&[T]`, `&str`, `Option<&T>` rather than `&Box<T>`, `&Vec<T>`,
  `&String`, `&Option<T>`.
- Prefer enums over `bool` parameters whose purpose is not obvious.
- `Option` for obvious failures, `Result` for recoverable failures where the
  caller needs context, `panic!` only for bugs and violated invariants.
- Newtypes over type aliases when the semantics differ; named fields over
  tuples; `#[derive]` over hand-written impls; generics over `dyn Trait` in
  parameters.
- Implement standard traits rather than inventing methods that mirror them.
- `expect` over `unwrap`, with a message that states the invariant.
- No `unsafe` unless there is no safe way, with a `SAFETY:` comment and a
  justification. (`bridge/src/native.rs`'s FFI boundary is the justified case.)
- Avoid abbreviations.

## Code Guidelines

Write code for the engineer who has to change it next.

- **Read before writing.** Search for an existing helper, type or constant
  before adding one; read the whole module and its callers before changing it.
- **Change the design instead of patching around it.** Delete code a change
  makes redundant. Do not add a flag to bend a function. Do not widen
  visibility to make code compile. No compatibility shims: this project is
  prerelease.
- **Build only what the task needs.** No trait with one implementation, no
  config option nothing sets.
- **Handle only states that can occur.** Find out instead of guarding. Do not
  hide failures behind defaults.
- **Keep files and functions readable.** Past roughly 800 lines in a file or
  80 in a function, look for a part with its own purpose and move it out. Unit
  tests stay inline in a `#[cfg(test)] mod tests` block.
- **No session history in the repository.** Comments describe the code as it
  is. Scratch notes go in `.scratch/` (gitignored).
- **Review your own diff** as a reviewer who has not seen the conversation.

## Documentation and Comments

- `///` summaries of public items open with a third-person present-tense verb
  (`Returns`, `Computes`, `Parses`); booleans use "If true, ...". Private
  helpers may keep a plain noun phrase.
- `//!` says what the module owns in 1-3 sentences. `//` explains why, not
  what: invariants, platform quirks, performance constraints.
- Plain technical English, one sentence per idea, no tautologies, no stale
  history.

## Bridge

- Loopback only: bind `127.0.0.1`, never a wider address.
- Every `/mcp` and `/health` request needs `Authorization: Bearer <key>`; the
  key is hashed with SHA-512 and compared in constant time against every
  registered verifier. Missing/unknown key is `401` with
  `WWW-Authenticate: Bearer`. No keys means fail closed.
- The bridge must never receive or store raw API keys; only verifiers.
- One Op in flight at a time; a second call waits its turn in the queue.
- The bridge is the Tool registry: names, method enums, argument validation,
  timeouts and the reserved `sunbird-mcp-` prefix live here and nowhere else.
- Errors from the plugin become MCP Tool errors (never a silent success);
  invalid Tool arguments become Tool errors naming the argument; an unknown
  Tool is a JSON-RPC invalid-params error.
- The native ABI in `PROTOCOL.md` is the contract; all exports reply once with
  JSON and never unwind across the FFI boundary.

## Plugin

- Generate keys with `phoenix.randomBytes` (require it; never fall back to
  `Math.random`). A raw key is copied and shown exactly once in the naming
  dialog, then discarded; only its SHA-512 verifier is stored (in
  `phoenix.secrets` when it works, otherwise `phoenix.storage` with a
  warning). Renaming a key changes only its label.
- Only send SHA-512 verifiers to the native bridge (`sunbird_mcp_start`,
  `sunbird_mcp_set_keys`). Never pass raw keys to native code or store them.
- UI titles, section headings, field titles and button labels use standard
  title case. Descriptions, notices, status text and other prose use normal
  sentence case with complete punctuation — never Title Case whole sentences.
- Workflow pages use `openPage` (not `showFloatingPanel`, which can render
  behind Sunbird's settings view): closing the naming page returns to the API
  Keys page, and closing that returns to Settings. Do not put workflow text
  fields or rename controls in the main settings rows.
- The Op loop is the only way in: poll `sunbird_mcp_next`, execute, post
  `sunbird_mcp_result`. Use `phoenix.sleep(20)` between empty polls; there are
  no JS timers.
- Logs are comprehensive for MCP calls: the bridge logs every HTTP request to
  `/mcp` and `/health`, every `tools/list`, and every `tools/call` with its full
  arguments and full result or error, through Sunbird's native `Api.log`
  callback so they show in DevTools as `sunbird-mcp`. Tool args/results are
  logged in full by design; never log the `Authorization` header or raw API
  keys. The plugin also logs each Op it receives and its outcome.
- Bytes cross JSON as `{"$bytes_base64": "..."}`; decode markers before calling
  `phoenix`, and encode `Uint8Array` results back the same way. Functions
  (Removers/handles) become `true`; `undefined` becomes `null`.
- `FetchResponse` answers `{status, ok, body}` by default, or `text`/`base64`
  when the Op asks for it. Sunbird does not add `Content-Type` for
  `Uint8Array` bodies, so multipart callers set it in `init.headers`.
- Sunbird manifest permissions are `hooks files native`; `hooks` implies
  discord/http/messages/gateway, while `files` and `native` are separate.

## Protocol

`PROTOCOL.md` is the wire contract between the halves; `GLOSSARY.md` fixes the
words (Plugin, Bundle, Bridge, Native call, Op, Tool, API key, Verifier,
Keychain, Reserved prefix, Response mode, Eval). Neither side invents a field
the other does not send, and a protocol change lands in the document, both
implementations and their tests in the same commit.

## Security

- `eval` runs arbitrary JS with the plugin's permissions; its description says
  exactly what it is. It is the escape hatch for callbacks/hooks/UI chrome.
- API keys never enter a log line, an Op's log line, or the native ABI (only
  their SHA-512 verifiers cross into native). The `Authorization` header and
  its token are never logged.
- Unauthorized callers get `401` before `tools/list` or any Tool runs.
- Tool arguments and results are logged in full to Sunbird's DevTools log ring
  on purpose; do not log tokens, API keys or the Authorization header.
- The bridge holds no Discord credential of its own; it only reaches Discord
  through the plugin's session.

## Publishing

Before any publish or submit step:

1. Run the verification gates in this file.
2. Read and apply the marketplace's Automated Security Baseline
   ([`SECURITY.md`](https://github.com/omacom/omarchy-plugin-marketplace/blob/main/SECURITY.md))
   and its finding catalogue
   ([`scripts/security-baseline-policy.mjs`](https://github.com/omacom/omarchy-plugin-marketplace/blob/main/scripts/security-baseline-policy.mjs)).

Submission mechanics live in the marketplace
[`SUBMISSION.md`](https://github.com/omacom/omarchy-plugin-marketplace/blob/main/SUBMISSION.md).

## Reloading and the Sunbird host

- The debug shell (`127.0.0.1:4242`, `X-Sunbird-Token` from
  `~/.local/share/discord-phoenix/sunbird/debug-shell-token`, open DevTools
  first) is the only dev loop: `GET|PUT|DELETE /plugins/<name>` (a PUT
  replaces the source and starts it - the same route Edit Code's Save &
  Reload uses), `POST /plugins/<name>/{reload,enable,disable,setting,press}`,
  `POST /eval` (raw JS body, synchronous value, promises are not awaited),
  `GET /logs`.
- Copy the bundle into `~/.local/share/discord-phoenix/sunbird/plugins/`
  **and** PUT it. A bare `reload`, `enable` or `disable` re-executes the
  stored source, never the file on disk; only a PUT (or re-picking the file)
  replaces it.
- The native library is cached by SHA-256 at
  `~/.local/share/discord-phoenix/sunbird/native/<sha256>.so`; put the built
  `target/release/libsunbird_mcp.so` there (mode 0600) with the same SHA-256
  that `plugin/build.mjs` baked into the bundle, or host it at the
  `SUNBIRD_MCP_NATIVE_URL` HTTPS address.
- Stop any old standalone `sunbird-mcp` process before loading the plugin:
  the native server binds `127.0.0.1:8787`.
- One synchronous JS task is cut off after 1-2 s. `await` on real IO or
  `phoenix.sleep(ms)` resets the budget, so long work is chunked and retries
  are paced with sleep. `phoenix.sleep` takes milliseconds (max one hour) -
  it is the host's only timer.
- `GET /logs` is an in-memory ring that chatty plugins and the shader
  background push out fast: read it right after the action, or log to a file.

## Gates

A change is finished when these run clean, in this order:

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo build --release -p sunbird-mcp
cd plugin && npm run typecheck && npm run build && npm test && cd ..
./scripts/smoke.sh
```

- `--all-targets` is not optional.
- A warning fails the gate. No `#[allow]` without a stated reason.
- Run the set before the first edit as well as after the last.
- The artifact is committed: after touching `plugin/src`, rebuild and commit
  `plugin/sunbird-mcp.js` with the sources (its hash depends on the built
  cdylib, so build the release library before `npm run build`).

## Bugs

Reproduce first as a test in the layer that owns the behavior, read the
failure, narrow it, fix the cause, and ship the fix with the test that would
have caught it. A matcher or projection bug gets its fixture from the real
Discord shape, minimal but honest.

## Git

1. Do not push to a remote or create commits without explicit approval. In an
   agent worktree, commits are pre-approved on the agent branch.
2. Never open a Pull Request or write a PR description.
3. Never attach yourself as a co-author.
4. One logical change per commit: code, tests and docs together.
5. Commit finished work before you stop.
