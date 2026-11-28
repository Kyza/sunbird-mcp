# Client-side actions go through the view tree, not the gateway

**Status:** proposed — agreed, not yet built

Presence and voice state have no REST endpoint, and `phoenix.gateway.onSend` only intercepts frames the client has already decided to send (`SocketSink::start_send`, `crates/runtime-desktop/src/gateway_send.rs`) — a plugin cannot originate an op 3 or op 4. So these Tools drive Discord's own interface instead: `phoenix.ui.find` to locate the view, `ui.dispatch(node, "press")` to act on it, `ui.patchProps` where a prop is the input.

**Consequences:** the accessibility ids belong to one Discord build and move when it updates, so they live in `ui.json` (the UI map) rather than in code, and a missing id is reported as an unmapped action, never guessed. The view tree exists only in a plugin's context (`ctx.userdata::<Desktop>`), so these Tools cannot work before the plugin is installed and running.
