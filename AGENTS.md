# Working on sunbird-mcp

Discord control for an agent running on the same desktop, through a Sunbird
(Phoenix) plugin and a local bridge. No bot token, no OAuth: every Discord
call runs as the signed-in user's own session.

## Core Flow

One Tool call: the bridge receives it over MCP, queues an Op, and the plugin -
holding `/next` open - executes the Op with `phoenix`, then posts `/result`.
The bridge projects the answer and returns it. Every Tool belongs to exactly
one Switch, and both halves refuse a switched-off Tool. That chain is the
only path to Discord; never add another.

## Workspace Overview

A Rust workspace (`bridge`) plus a TypeScript plugin:

- `bridge/src/server.rs`: the MCP server (axum + rmcp) on loopback; the plugin
  endpoints `/next`, `/result`, `/switches`, `/health`; secret auth; Switch
  gating; Tool dispatch and detail wrapping.
- `bridge/src/chain.rs`: the queue between Tool calls and the plugin - one Op
  in flight, a 15 s call timeout, and the `NO_PLUGIN` error.
- `bridge/src/tools.rs`: the Tool→Switch map (`MAP`), `SWITCHES`, the JSON
  schemas and Tool→Op construction. `MAP` order is `tools/list` order.
- `bridge/src/project.rs`: the whitelist - what a plural Row may carry, the
  small objects writes answer, and Discord error shaping.
- `bridge/src/ui.rs`: the `ui.json` lookup for client-side Tools. A missing
  entry is an error, never a guessed node id.
- `bridge/src/secret.rs`: the shared secret (0600, constant-time compare).
- `bridge/src/main.rs`: entry point; `--port`, prints the secret once.
- `plugin/src/chain.ts`: the held-request loop, the 3-failure stop, the 401
  stop, Reconnect re-arming, and the bounded log lines.
- `plugin/src/ops.ts`: the Op executors - `http` via `phoenix.discord.request`,
  the `ui.*` ops, and `eval`.
- `plugin/src/settings.ts`: the ten Switch settings, the secret setting and
  Reconnect.
- `plugin/src/index.ts`: entry.

Layering: the plugin executes Ops; the bridge owns Tool logic, the whitelist
and the Tool→switch map. Put a rule where it can be tested without the other
half - but the plugin keeps enforcing its own Switch check: authority never
moves out of the plugin.

## Language and Formatting

- Rust, edition 2021, stable toolchain, default rustfmt (there is no
  `rustfmt.toml` here).
- TypeScript, `strict`, es2023, bundled by esbuild into the one IIFE Sunbird
  loads. `plugin/sunbird-mcp.js` is generated: never edit it by hand.
- `phoenix` is a free identifier - the host runs the bundle as
  `Function("phoenix", source)`. Never import it, never shadow it.

Style authority is the [Google Rust Style
Guide](https://google.github.io/styleguide/rustguide.html), except where this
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
  justification.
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
- Every plugin-facing endpoint checks the secret in constant time. A wrong or
  missing secret is `401`, and the plugin stops retrying on it.
- Fail closed: a Switch nobody reported is off, and the newest report wins,
  including an empty one.
- One Op in flight at a time; a second call waits its turn in the queue.
- Discord's status is the only status: a non-2xx answer becomes
  `{"error": ..., "code": ...}`, never a silent success.
- Tool names, Switches and the whitelist live here and nowhere else.

## Plugin

- The chain is the only way in: the host has no timers, so a dead chain stays
  dead until someone presses Reconnect.
- Exactly one chain runs at a time, and a held `/next` stays under Sunbird's
  15 s stall limit (hold 10 s).
- Deny by default: `settings[sw] === true` is the only yes; an unknown or
  missing Switch is a no.
- Configured paths and ids reach a command as positional arguments to a fixed
  script - never interpolated into shell source.
- The log is bounded: one line per direction, args cut at 240 characters,
  answers as byte counts, and never a message body or the secret.
- Ops are implemented here; Tools are defined in the bridge. A new Tool means
  `tools.rs` (schema + Op) and, when it needs a new primitive, `ops.ts`.

## Protocol

`PROTOCOL.md` is the wire contract between the halves; `GLOSSARY.md` fixes the
words (Plugin, Bundle, Bridge, Chain, Op, Tool, Row, Switch). Neither side
invents a field the other does not send, and a protocol change lands in the
document, both implementations and their tests in the same commit.

## Security

- `eval` bypasses every other Switch by design. It stays off unless the user
  turns it on, and its description says exactly what it is.
- The secret never enters a log line, an argv list or an MCP answer.
- Never log a message body, a token or a whole Discord object.
- The bridge holds no Discord credential of its own; it only reaches Discord
  through the plugin's session.

## Publishing

Before any publish or submit step:

1. Run the Omarchy verification gates in this file (the marketplace mirrors
   the plugin loader's checks).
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
- One synchronous JS task is cut off after 1-2 s. An `await` on real IO (a
  fetch to a refused port) or `phoenix.sleep(ms)` resets the budget, so long
  work is chunked and retries are paced with sleep. `phoenix.sleep` takes
  milliseconds (max one hour) - it is the host's only timer.
- `GET /logs` is an in-memory ring that chatty plugins and the shader
  background push out fast: read it right after the action, or log to a file.

## Gates

A change is finished when these run clean, in this order:

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
./scripts/smoke.sh                       # bridge alone, curl
cd plugin && npm run typecheck && npm run build && npm test && cd ..
node scripts/e2e.mjs plugin/sunbird-mcp.js   # both halves; needs the bridge running
```

- `--all-targets` is not optional.
- A warning fails the gate. No `#[allow]` without a stated reason.
- Run the set before the first edit as well as after the last.
- The artifact is committed: after touching `plugin/src`, rebuild and commit
  `plugin/sunbird-mcp.js` with the sources.
- Quote the command and its real output in the turn report. A check that did
  not run is never reported as passing.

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
