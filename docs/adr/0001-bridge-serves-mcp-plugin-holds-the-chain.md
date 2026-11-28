# The Bridge is the MCP server; the Plugin holds the connection open

**Status:** proposed — agreed, not yet built

A Sunbird plugin runs in a locked-down QuickJS host: no socket API, no `setTimeout`/`setInterval`, and nothing can dial into it (`crates/runtime/phoenix.d.ts`, `crates/runtime/src/js/mod.rs`). It cannot host an MCP server and cannot poll. So the MCP server is a separate loopback daemon, and the plugin keeps the wire open from its side by holding a request until the bridge answers.

The alternative — driving Phoenix's own `POST /eval` debug shell from the bridge — needs no plugin at all, but the shell only listens after DevTools is opened (once per Discord launch) and every tool call becomes a hand-built JS string. Rejected: it trades a plugin for a per-launch ritual and string templating.

**Consequences:** the chain can die (the bridge was down when it re-armed) and nothing can restart it, because there is no timer — hence a bounded retry and a `Reconnect` button in the plugin's settings. A held request must stay under Sunbird's 15 s stall limit (`TIMEOUT_MS`, `LOW_SPEED_LIMIT = 1` B/s), so the hold is 10 s.
