# sunbird-mcp

Discord control for an agent running on the same desktop, through a Sunbird (Phoenix) plugin and a local bridge.

## Language

**Plugin**:
The Discord-side half of the system: the TypeScript sources under `plugin/` that build into the Bundle, which holds the chain to the Bridge and executes Ops with the user's own session.
_Avoid_: addon, extension, mod

**Bundle**:
The one file Sunbird actually loads, built from the Plugin's TypeScript sources by esbuild. Never edited by hand; the banner it opens with is generated from `manifest.ts`.
_Avoid_: build, dist, output

**Bridge**:
The Rust daemon on loopback that is the MCP server, owns every Tool's logic, and queues Ops for the Plugin.
_Avoid_: server, proxy, gateway

**Chain**:
The sequence next → exec → result → next that the Plugin keeps going by holding each request open until the Bridge answers. It is the only thing that lets the Bridge reach the Plugin.
_Avoid_: polling, heartbeat, socket

**Op**:
One execution primitive the Plugin implements — an HTTP call as the user, a read or dispatch of the client's view tree, an eval. Ops are what the Plugin can do; Tools are what the model can ask for.
_Avoid_: action, command, verb

**Tool**:
One MCP tool, as the model sees it. Each Tool belongs to exactly one Switch and maps to one Op.
_Avoid_: endpoint, function, capability

**Row**:
One object in a plural Tool's answer: the entity's id and only the fields needed to choose the next call.
_Avoid_: record, item

**Plural tool**:
A `get_<things>` Tool that answers an array of whitelisted Rows — ids and names only — capped, with the remainder offered as `after=<last id>`.
_Avoid_: list tool, index, browse

**Detail tool**:
A `get_<thing>` Tool that answers one entity whole, unprojected, looked up by the id a plural answer gave.
_Avoid_: info, profile, lookup

**Whitelist**:
The exact set of fields a Tool may emit, held in the bridge. Anything outside it never reaches the model.
_Avoid_: filter, projection, mask

**Switch**:
One on/off setting in the Plugin's own settings, kept in the Policy, off by default, covering every Tool of one data type or one kind of change (see the map in `PROTOCOL.md`). The Plugin refuses an Op whose switch is off, whoever asked.
_Avoid_: permission, flag, scope, tool switch

**Policy**:
The AEAD-encrypted blob in the Plugin's storage that holds every Switch and the Bridge secret. Only the settings Password opens it; while it is locked nothing is enabled and the Chain does not run.
_Avoid_: config, settings file, vault

**Eval**:
The Op that runs arbitrary JavaScript inside the Plugin, with full `phoenix` access and the user's session. While its switch is on it bypasses every other Switch.
_Avoid_: shell, console, exec

**Session call**:
One Discord REST request the Plugin makes as the signed-in user, through the client's own HTTP stack.
_Avoid_: API call, request

**UI map**:
The table of the current Discord build's accessibility ids that the Bridge needs to reach a client-side action, kept in `ui.json` and rebuilt when a build moves things.
_Avoid_: selectors, locators

**UI automation**:
Driving Discord's own interface — finding a view, dispatching a press — to reach actions the API cannot originate, such as presence and voice state.
_Avoid_: scraping, hacking
