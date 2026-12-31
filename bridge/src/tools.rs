//! The MCP Tool registry.
//!
//! One Tool per Sunbird `phoenix` namespace. Each Tool takes a `method` field (except the
//! single-function `fetch` and `eval` Tools) plus the named arguments of that JS API method.
//! Callback/hook registration and UI chrome are deliberately absent; `eval` is the escape hatch.

use std::{sync::Arc, time::Duration};

use rmcp::model::{JsonObject, Tool, ToolAnnotations};
use serde_json::{json, Map, Value};

use crate::chain::CALL_TIMEOUT;

/// Prefix reserved for the plugin's own API-key store, hidden from the `storage` and `secrets`
/// Tools so a key cannot be read back through the mirrored API. `eval` still reaches everything.
pub const RESERVED_PREFIX: &str = "sunbird-mcp-";

const DISCORD_TIMEOUT: Duration = Duration::from_secs(60);
const AUTHORIZE_TIMEOUT: Duration = Duration::from_secs(600);
const FILES_TIMEOUT: Duration = Duration::from_secs(600);
const NATIVE_LOAD_TIMEOUT: Duration = Duration::from_secs(120);

const DISCORD_METHODS: [&str; 9] = [
    "authorize",
    "me",
    "voice",
    "request",
    "get",
    "delete",
    "post",
    "put",
    "patch",
];
const UI_METHODS: [&str; 8] = [
    "root",
    "node",
    "find",
    "findDown",
    "dispatch",
    "patchProps",
    "update",
    "tree",
];
const MESSAGES_METHODS: [&str; 3] = ["addLocal", "updateLocal", "deleteLocal"];
const GATEWAY_METHODS: [&str; 3] = ["dispatch", "enqueue", "list"];
const COMMANDS_METHODS: [&str; 1] = ["list"];
const SETTINGS_METHODS: [&str; 2] = ["requestRestart", "cancelRestart"];
const STORAGE_METHODS: [&str; 4] = ["get", "set", "delete", "keys"];
const SECRETS_METHODS: [&str; 3] = ["get", "set", "delete"];
const STORES_METHODS: [&str; 1] = ["sql"];
const THEMES_METHODS: [&str; 10] = [
    "supported",
    "list",
    "apply",
    "setCss",
    "reload",
    "quickCss",
    "clear",
    "openThemesDir",
    "params",
    "setParam",
];
const SPOTIFY_METHODS: [&str; 3] = [
    "keepPlayingInVoice",
    "keepActivityWhenIdle",
    "freeListenAlong",
];
const FONTS_METHODS: [&str; 4] = ["supported", "list", "set", "clear"];
const FILES_METHODS: [&str; 1] = ["saveAs"];
const NATIVE_METHODS: [&str; 2] = ["load", "call"];
const BRIDGE_METHODS: [&str; 1] = ["invoke"];
const LOG_METHODS: [&str; 4] = ["debug", "info", "warn", "error"];
const PHOENIX_METHODS: [&str; 4] = ["platform", "here", "randomBytes", "sleep"];

/// Tool names, in `tools/list` order.
pub const TOOL_NAMES: [&str; 19] = [
    "discord", "ui", "messages", "gateway", "commands", "settings", "storage", "secrets", "stores",
    "themes", "spotify", "fonts", "files", "native", "bridge", "log", "phoenix", "fetch", "eval",
];

#[derive(Debug)]
pub struct OpSpec {
    pub op: &'static str,
    pub args: Value,
    pub timeout: Duration,
}

pub fn count() -> usize {
    TOOL_NAMES.len()
}

pub fn exists(name: &str) -> bool {
    TOOL_NAMES.contains(&name)
}

fn string_prop(description: &str) -> Value {
    json!({"type": "string", "description": description})
}

fn number_prop(description: &str) -> Value {
    json!({"type": "number", "description": description})
}

fn any_prop(description: &str) -> Value {
    json!({"description": description})
}

fn method_prop(methods: &[&str]) -> Value {
    json!({"type": "string", "enum": methods, "description": "Method to call on the phoenix namespace"})
}

fn eval_schema_prop() -> Value {
    json!({
        "type": "string",
        "description": "JavaScript to evaluate in the plugin, with `phoenix` in scope. Evaluated with direct eval inside a function: expressions and statement lists work and the completion value is returned (promises are awaited; undefined -> null, function -> true, Uint8Array -> {$bytes_base64}). A top-level `return` is a SyntaxError; use an IIFE for `return`, e.g. `(() => { const keys = Object.keys(phoenix.discord); return keys; })()`."
    })
}

fn schema(properties: Value, required: &[&str]) -> Arc<JsonObject> {
    let mut schema = json!({"type": "object", "properties": properties});
    if !required.is_empty() {
        schema["required"] = json!(required);
    }
    Arc::new(schema.as_object().cloned().unwrap_or_default())
}

fn response_prop() -> Value {
    json!({
        "type": "string",
        "enum": ["json", "text", "base64"],
        "description": "How to answer a FetchResponse: json (default: parsed JSON or text), text, or base64 of res.bytes()"
    })
}

fn init_prop() -> Value {
    any_prop(
        "Sunbird FetchInit object {method?, headers?, body?}, plus MCP-only body_base64? (base64 decoded to bytes and used as body). A string or {$bytes_base64: string} body is sent as-is; a byte body needs headers for its Content-Type.",
    )
}

/// Every Tool, in `TOOL_NAMES` order.
pub fn all() -> Vec<Tool> {
    vec![
        Tool::new(
            "discord",
            "Calls Discord's HTTP API through the app's session as the signed-in user. Methods: authorize(options); me(); voice(action); request(path, init?); get(path, init?); delete(path, init?); post(path, body?, init?); put(path, body?, init?); patch(path, body?, init?). `path` is API-relative and must start with `/` (include any query string; never include a host or `/api/vN`). Every Discord API v10 endpoint that accepts a user session is callable; bot-only or client-internal routes may return 403/404. Discord API docs: https://docs.discord.com/developers/intro ; official OpenAPI preview (bot-oriented): https://raw.githubusercontent.com/discord/discord-api-spec/main/specs/openapi.json . `init` is Sunbird's FetchInit {method?, headers?, body?}; this Tool also accepts `body_base64` or `init.body_base64` as an MCP convenience (base64 decoded to bytes). Bodies: a JSON object/array/string, or {\"$bytes_base64\": \"...\"} for bytes. Object bodies are JSON-encoded automatically; string and byte bodies are sent as-is, so set Content-Type in init.headers (e.g. application/json for a JSON string, multipart/form-data with boundary for an upload). For post/put/patch the top-level body argument takes precedence over init.body. For post/put/patch the top-level body argument takes precedence over init.body. HTTP methods answer a FetchResponse as {status, ok, body} (body is parsed JSON or text, or null when empty; there is no headers accessor) unless `response` is text ({status, ok, text}) or base64 ({status, ok, bytes_base64} from res.bytes()). Discord non-2xx answers are still successful Tool results with ok:false, status and Discord's body; validation, transport and plugin failures are thrown Tool errors. `me()` returns a bare CurrentUser object, not {status, ok, body}; HTTP methods return {status, ok, body}, with body:null on 204. `GET /guilds/{guild_id}/members/@me` is rejected by Discord — call `me()` for your id and use `/guilds/{guild_id}/members/{user_id}`. Permission overwrites use {id, type, allow, deny} where allow/deny are decimal permission bitfield strings; role color is an integer, not hex. Common endpoints: me() = cached GET /users/@me (cached 'me' row; may be null or stale; use get /users/@me for live data; returns the whole CurrentUser object including sensitive fields such as email and phone, so avoid logging or sharing it); GET /users/@me/guilds; GET /guilds/{guild_id}/channels; GET /channels/{channel_id}; GET /channels/{channel_id}/messages?limit=50; POST /channels/{channel_id}/messages {content, message_reference?, ...}; PATCH/DELETE /channels/{channel_id}/messages/{message_id}; PUT/DELETE /channels/{channel_id}/messages/{message_id}/reactions/{emoji}/@me; GET /channels/{channel_id}/messages/{message_id}/reactions/{emoji} (list reactors); POST /channels/{channel_id}/messages/{message_id}/ack (client read-state endpoint; the OpenAPI preview omits some client endpoints); PUT/DELETE /channels/{channel_id}/pins/{message_id} and GET /channels/{channel_id}/pins; POST /channels/{channel_id}/typing; POST /users/@me/channels {recipient_id}; POST /channels/{channel_id}/threads; POST /channels/{channel_id}/messages/{message_id}/threads; GET /guilds/{guild_id}/members/{user_id}; POST /guilds/{guild_id}/channels and PATCH/DELETE /channels/{channel_id} for channel settings/topics/slowmode/nsfw/permission_overwrites; PUT/DELETE /channels/{channel_id}/permissions/{overwrite_id} for one permission overwrite; GET/POST /guilds/{guild_id}/roles, PATCH/DELETE /guilds/{guild_id}/roles/{role_id}, PATCH /guilds/{guild_id}/roles to reorder; PUT/DELETE /guilds/{guild_id}/members/{user_id}/roles/{role_id} to assign/remove a role; GET /guilds/{guild_id}/audit-logs?limit=50. Reading messages must use GET /channels/{id}/messages; GET /channels/{id}/messages/{id} is bots-only and returns 403 {\"code\":20002,\"message\":\"Only bots can use this endpoint\"} for a user session, as does POST /channels/{id}/messages/bulk-delete. Emoji in reaction paths must be URL-encoded (e.g. %F0%9F%91%8D for 👍). Creating a thread from a message returns a thread whose id equals the source message id; deleting the thread does not delete the type-6 'thread created' system message left in the parent channel. Discord status conventions vary (POST channel 201, POST role 200, DELETE channel 200 with the deleted object, DELETE role 204); message creation is not in the guild audit log. Discord message limit: 2,000 characters without Nitro, 4,000 with Nitro (discord.me() returns premium_type; 0 = no Nitro; the server instructions also state this account's limit). authorize(options) opens Discord's OAuth2 authorize screen and returns the redirect URL (waits up to 10 minutes). voice only supports toggleMute, toggleDeafen and leave, on desktop x86-64 and macOS only (rejects elsewhere); joining voice channels is not supported through this Tool (joining is host/UI-only, Sunbird's desktop raw ui tree is stubbed, and Discord REST PATCH /guilds/{guild_id}/voice-states/@me only edits an existing stage-channel state). GET /guilds/{guild_id}/voice-states/@me is documented for reading voice state, but this user session got 403 'Only bots can use this endpoint' in testing; GET /guilds/{guild_id}/voice-states/{user_id} is also documented. These actions affect the current voice session: toggleMute/toggleDeafen can change global voice preferences and leave disconnects, so only use them while connected to the intended guild's voice channel.",            schema(
                json!({
                    "method": method_prop(&DISCORD_METHODS),
                    "path": {
                        "type": "string",
                        "pattern": "^/",
                        "description": "Discord API-relative path beginning with /, including any query string, e.g. /channels/1/messages?limit=50. Never include a scheme, host or /api/vN prefix."
                    },
                    "body": any_prop("JSON value, string, or {\"$bytes_base64\": \"...\"} for post/put/patch; takes precedence over init.body"),
                    "body_base64": string_prop("Base64-encoded byte body (MCP convenience; mutually exclusive with body)"),
                    "init": init_prop(),
                    "options": any_prop("authorize options: {clientId, redirectUri, scopes? (default [\"identify\"]), responseType? (default \"code\")}; waits up to 10 minutes for the user"),
                    "action": json!({"type": "string", "enum": ["toggleMute", "toggleDeafen", "leave"], "description": "voice action: controls the current voice session only; does not join"}),
                    "response": response_prop(),
                }),
                &["method"],
            ),
        ),
        Tool::new(
            "ui",
            "Calls the raw phoenix.ui methods that read or drive the view tree: root(); node(id); find(match); findDown(root, match, maxDepth?); dispatch(node, event, payload?); patchProps(match, patch, options?); update(node, props); tree(from?, depth?) (MCP helper built from root/node, depth defaults to 4 and is capped at 10). On Desktop Phoenix v0.8.9 the raw tree methods are stubs: root/node return null, find/findDown return [], and dispatch/patchProps/update are no-ops; the view tree is implemented on mobile. Desktop ui.onEvent only reports rowClick and rowDoubleTap on message rows and cannot synthesize a click. UI chrome methods (buttons, menus, pages, panels, notifications, clipboard/toasts, and all registration/event hooks) are not mirrored; use eval for them.",            schema(
                json!({
                    "method": method_prop(&UI_METHODS),
                    "id": number_prop("Node id (node)"),
                    "match": any_prop("NodeMatch (find, findDown, patchProps)"),
                    "root": number_prop("Root node id (findDown)"),
                    "maxDepth": number_prop("Maximum depth (findDown)"),
                    "node": number_prop("Node id (dispatch, update)"),
                    "event": string_prop("Event name (dispatch)"),
                    "payload": any_prop("Event payload object (dispatch)"),
                    "patch": any_prop("Props patch object, including addOn (patchProps)"),
                    "props": any_prop("Props object to hold on the node (update)"),
                    "options": any_prop("PropPatchOptions (patchProps)"),
                    "from": number_prop("Start node id (tree)"),
                    "depth": number_prop("Maximum depth (tree)"),
                }),
                &["method"],
            ),
        ),
        Tool::new(
            "messages",
            "Calls phoenix.messages.* local-message methods: addLocal(channelId, content, options?); updateLocal(message); deleteLocal(channelId, id). These show messages only on this device. Callback registration (onSend, onEmojiPick, onStickerPick) is eval-only.",
            schema(
                json!({
                    "method": method_prop(&MESSAGES_METHODS),
                    "channelId": string_prop("Channel id"),
                    "content": string_prop("Message content (addLocal)"),
                    "options": any_prop("LocalOptions (addLocal)"),
                    "message": any_prop("Partial message with id and channel_id (updateLocal)"),
                    "id": string_prop("Local message id (deleteLocal)"),
                }),
                &["method"],
            ),
        ),
        Tool::new(
            "gateway",
            "Feeds synthetic events into Discord's own gateway handler (nothing is sent to Discord over the network). Methods: list() -> sorted names from Object.keys(phoenix.gateway) for this Discord build (MCP helper); dispatch(sig, payload) -> phoenix.dispatch(sig, payload), which only works from inside a gateway hook and throws elsewhere; enqueue(sig, payload) -> phoenix.enqueue(sig, payload), which works outside a hook (use this from an MCP call; delivery may wait for the next gateway event). payload must be an object (a partial event). The client handler runs as if the event arrived, skipping every plugin. Typed events in reference/phoenix.d.ts GatewayPayloads: ready, userUpdate, messageCreate, messageUpdate, messageDelete, messageDeleteBulk, guildCreate, guildEmojisUpdate; every other name is Sig<unknown> and may be missing on a given Discord build. Call method list first to see all names on this build. This Tool does not send outgoing gateway frames: phoenix.gateway.onSend(op, handler) only intercepts frames Discord itself sends (op 3 and op 4 are typed in GatewaySendPayloads; Identify 2 and Resume 6 cannot be hooked) and is eval-only. phoenix.on/hook are callbacks and are also eval-only. Use the discord Tool for real Discord REST actions.",
            schema(
                json!({
                    "method": method_prop(&GATEWAY_METHODS),
                    "sig": string_prop("Gateway event name or signal for dispatch/enqueue, e.g. messageCreate; call method list for every name"),
                    "payload": any_prop("Partial gateway payload object for dispatch/enqueue"),
                }),
                &["method"],
            ),
        ),
        Tool::new(
            "commands",
            "Calls phoenix.commands.list(). Registering a command takes a JS callback, so it is eval-only.",
            schema(json!({"method": method_prop(&COMMANDS_METHODS)}), &["method"]),
        ),
        Tool::new(
            "settings",
            "Calls phoenix.settings.requestRestart() and phoenix.settings.cancelRestart(). Schema definition is eval-only.",
            schema(json!({"method": method_prop(&SETTINGS_METHODS)}), &["method"]),
        ),
        Tool::new(
            "storage",
            "Calls phoenix.storage: get(key); set(key, value); delete(key); keys(). Keys starting with sunbird-mcp- are reserved for the plugin's own API-key store and are refused; keys() lists only non-reserved keys.",
            schema(
                json!({
                    "method": method_prop(&STORAGE_METHODS),
                    "key": string_prop("Storage key"),
                    "value": any_prop("JSON value (set)"),
                }),
                &["method"],
            ),
        ),
        Tool::new(
            "secrets",
            "Calls the system-keyring phoenix.secrets: get(name); set(name, value); delete(name). Names starting with sunbird-mcp- are reserved and refused.",
            schema(
                json!({
                    "method": method_prop(&SECRETS_METHODS),
                    "name": string_prop("Secret name"),
                    "value": string_prop("Secret text (set)"),
                }),
                &["method"],
            ),
        ),
        Tool::new(
            "stores",
            "Calls phoenix.stores.sql(query, ...args): read-only SQL over the front account's cache (store/<account>/cache.sqlite, immutable snapshot). One statement per call; returns up to 10,000 rows as objects keyed by column name. Arguments bind to ? as text (non-strings are JSON-stringified). Tables have (k TEXT PRIMARY KEY, v BLOB): meta (k='me'), guilds, channels, users, members, messages, read_states, user_guild_settings, relationships, user_settings_proto, plus others. Values are JSON in BLOB columns: use json_extract(CAST(v AS TEXT), '$.field'). Keys are 20-digit zero-padded ids: guild rows use the guild id, in-guild channels use '<guild_id>:<channel_id>', DMs use '00000000000000000000:<channel_id>', and message_channels uses just the zero-padded channel id. Channel type 2 is a voice-channel definition only; current voice state is not in the cache. Examples: SELECT name FROM sqlite_master WHERE type='table'; SELECT CAST(v AS TEXT) FROM meta WHERE k='me'; SELECT json_extract(CAST(v AS TEXT),'$.name') AS name FROM channels WHERE json_extract(CAST(v AS TEXT),'$.type')=2 LIMIT 50; SELECT CAST(v AS TEXT) FROM messages WHERE k LIKE '<20-digit channel id>:%' LIMIT 20.",            schema(
                json!({
                    "method": method_prop(&STORES_METHODS),
                    "query": string_prop("SQL query with ? placeholders"),
                    "args": json!({"type": "array", "description": "Query arguments bound to ?"}),
                }),
                &["method"],
            ),
        ),
        Tool::new(
            "themes",
            "Calls phoenix.themes.*: supported(); list(); apply(id); setCss(css); reload(); quickCss(); clear(); openThemesDir(); params(id); setParam(id, name, value).",
            schema(
                json!({
                    "method": method_prop(&THEMES_METHODS),
                    "id": string_prop("Theme id (apply, params, setParam)"),
                    "css": string_prop("Stylesheet text (setCss)"),
                    "name": string_prop("Theme @param name (setParam)"),
                    "value": any_prop("Number, string or boolean value (setParam)"),
                }),
                &["method"],
            ),
        ),
        Tool::new(
            "spotify",
            "Calls phoenix.spotify.*: keepPlayingInVoice(); keepActivityWhenIdle(); freeListenAlong(). The returned Remover is not exposed; use eval if you need to undo one.",
            schema(json!({"method": method_prop(&SPOTIFY_METHODS)}), &["method"]),
        ),
        Tool::new(
            "fonts",
            "Calls phoenix.fonts.*: supported(); list(); set(fonts); clear().",
            schema(
                json!({
                    "method": method_prop(&FONTS_METHODS),
                    "fonts": any_prop("Fonts object {main?, mono?} (set)"),
                }),
                &["method"],
            ),
        ),
        Tool::new(
            "files",
            "Calls phoenix.files.saveAs(suggested, data): shows Save As and writes a new file. data is a string or {\"$bytes_base64\": \"...\"}. Desktop only; waits for the user to pick a file.",
            schema(
                json!({
                    "method": method_prop(&FILES_METHODS),
                    "suggested": string_prop("Suggested file name"),
                    "data": any_prop("String or {\"$bytes_base64\": \"...\"}"),
                }),
                &["method"],
            ),
        ),
        Tool::new(
            "native",
            "Calls phoenix.native.*: load(url, sha256); call(library, name, arg?). The bridge itself uses the native permission; these methods reach other native libraries the same way.",
            schema(
                json!({
                    "method": method_prop(&NATIVE_METHODS),
                    "url": string_prop("HTTPS URL of a native library (load)"),
                    "sha256": string_prop("Expected SHA-256 of the library, 64 hex digits (load)"),
                    "library": number_prop("Library id returned by load (call)"),
                    "name": string_prop("Exported function name (call)"),
                    "arg": string_prop("String argument passed to the native function (call)"),
                }),
                &["method"],
            ),
        ),
        Tool::new(
            "bridge",
            "Calls phoenix.bridge.invoke(moduleId, methodId, args?, body?): Android host modules; desktop may refuse it.",
            schema(
                json!({
                    "method": method_prop(&BRIDGE_METHODS),
                    "moduleId": number_prop("Host module id"),
                    "methodId": number_prop("Host method id"),
                    "args": any_prop("Named arguments object"),
                    "body": string_prop("Raw request body string"),
                }),
                &["method"],
            ),
        ),
        Tool::new(
            "log",
            "Calls phoenix.log.debug/info/warn/error(...args). args is the positional argument array.",
            schema(
                json!({
                    "method": method_prop(&LOG_METHODS),
                    "args": json!({"type": "array", "description": "Arguments passed to the log method"}),
                }),
                &["method"],
            ),
        ),
        Tool::new(
            "phoenix",
            "Calls top-level phoenix members: platform (value, not a function); here(); randomBytes(length); sleep(ms).",
            schema(
                json!({
                    "method": method_prop(&PHOENIX_METHODS),
                    "length": number_prop("Number of random bytes, 1..65536 (randomBytes)"),
                    "ms": number_prop("Milliseconds to wait, at most 3600000 (sleep)"),
                }),
                &["method"],
            ),
        ),
        Tool::new(
            "fetch",
            "Calls phoenix.fetch(url, init?): HTTP to an external host. init is Sunbird's FetchInit {method?, headers?, body?, body_base64?}. Answers {status, ok, body} unless response is text or base64.",
            schema(
                json!({
                    "url": string_prop("HTTP or HTTPS URL"),
                    "init": init_prop(),
                    "response": response_prop(),
                }),
                &["url"],
            ),
        ),
        Tool::new(
            "eval",
            "SECURITY: runs arbitrary JavaScript inside the Sunbird plugin with full phoenix access and the user's signed-in Discord session. This is the escape hatch for anything the other Tools do not expose. `code` is evaluated with direct eval inside a function, with `phoenix` in scope: expressions and statement lists both work and the completion value of the last statement is returned; a top-level `return` is a SyntaxError, so wrap code that uses `return` in an IIFE, e.g. `(() => { return 1; })()`. Promises are awaited. Results are JSON-encoded: undefined -> null, a function (Remover/handle) -> true, Uint8Array -> {\"$bytes_base64\": \"...\"}, non-finite numbers -> null; thrown errors become MCP Tool errors. Each call has a 30s timeout (phoenix.sleep(ms) is the only timer, max 3,600,000 ms). Hooks and removers registered here persist until the plugin reloads; keep removers on globalThis if you need them later. Useful probes: phoenix.here(); Object.keys(phoenix.discord); Object.keys(phoenix.gateway).sort() (or the gateway Tool's list method). Gateway signal arguments must be handles: phoenix.enqueue(phoenix.gateway.messageCreate, {...}), never a string. Sunbird plugin API types (phoenix.d.ts): https://github.com/sunbird-tools/sunbird/blob/main/crates/runtime/phoenix.d.ts . Destructive and unrestricted.",            schema(json!({"code": eval_schema_prop()}), &["code"]),
        )
        .with_annotations(ToolAnnotations::new().destructive(true)),
    ]
}

fn method(args: &Map<String, Value>) -> Result<&str, String> {
    args.get("method")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing required argument: method".to_string())
}

fn required<'a>(args: &'a Map<String, Value>, key: &str) -> Result<&'a Value, String> {
    args.get(key)
        .ok_or_else(|| format!("missing required argument: {key}"))
}

fn required_string(args: &Map<String, Value>, key: &str) -> Result<String, String> {
    match required(args, key)? {
        Value::String(value) => Ok(value.clone()),
        _ => Err(format!("argument {key} must be a string")),
    }
}

fn number_value(value: &Value, key: &str) -> Result<Value, String> {
    match value {
        Value::Number(number) => Ok(Value::Number(number.clone())),
        Value::String(text) => text
            .parse::<f64>()
            .ok()
            .filter(|number| number.is_finite())
            .and_then(serde_json::Number::from_f64)
            .map(Value::Number)
            .ok_or_else(|| format!("argument {key} must be a number")),
        _ => Err(format!("argument {key} must be a number")),
    }
}

fn required_number(args: &Map<String, Value>, key: &str) -> Result<Value, String> {
    number_value(required(args, key)?, key)
}

fn optional_number(args: &Map<String, Value>, key: &str) -> Result<Option<Value>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => Ok(Some(number_value(value, key)?)),
    }
}

fn non_negative_integer(args: &Map<String, Value>, key: &str) -> Result<u64, String> {
    let value = required(args, key)?;
    let invalid = || format!("argument {key} must be a non-negative integer");
    match value {
        Value::Number(number) => number
            .as_u64()
            .or_else(|| {
                number
                    .as_f64()
                    .filter(|float| float.is_finite() && float.fract() == 0.0 && *float >= 0.0)
                    .map(|float| float as u64)
            })
            .ok_or_else(invalid),
        Value::String(text) => text.parse::<u64>().map_err(|_| invalid()),
        _ => Err(invalid()),
    }
}

fn unknown_method(namespace: &str, method: &str, methods: &[&str]) -> String {
    format!(
        "unknown {namespace} method: {method}; expected one of: {}",
        methods.join(", ")
    )
}

fn bytes_value(base64: &str) -> Value {
    json!({"$bytes_base64": base64})
}

fn is_bytes_marker(value: &Value) -> bool {
    value.as_object().is_some_and(|object| {
        object.len() == 1 && object.get("$bytes_base64").is_some_and(Value::is_string)
    })
}

fn body_arg(args: &Map<String, Value>) -> Result<Option<Value>, String> {
    match (args.get("body"), args.get("body_base64")) {
        (Some(_), Some(_)) => Err("pass body or body_base64, not both".into()),
        (_, Some(Value::String(base64))) => Ok(Some(bytes_value(base64))),
        (_, Some(_)) => Err("argument body_base64 must be a string".into()),
        (Some(body), None) => Ok(Some(body.clone())),
        (None, None) => Ok(None),
    }
}

fn init_arg(args: &Map<String, Value>) -> Result<Option<Value>, String> {
    let Some(value) = args.get("init") else {
        return Ok(None);
    };
    if value.is_null() {
        return Ok(None);
    }
    let object = value
        .as_object()
        .ok_or_else(|| "argument init must be an object".to_string())?;
    let mut copy = object.clone();
    let body_base64 = match copy.get("body_base64") {
        Some(Value::String(base64)) => Some(base64.clone()),
        Some(_) => return Err("init.body_base64 must be a string".into()),
        None => None,
    };
    match (copy.get("body"), &body_base64) {
        (Some(_), Some(_)) => return Err("init takes body or body_base64, not both".into()),
        (_, Some(base64)) => {
            copy.remove("body_base64");
            copy.insert("body".into(), bytes_value(base64));
        }
        _ => {}
    }
    Ok(Some(Value::Object(copy)))
}

fn response_mode(args: &Map<String, Value>) -> Result<Option<String>, String> {
    match args.get("response") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(mode)) if mode == "json" => Ok(None),
        Some(Value::String(mode)) if mode == "text" || mode == "base64" => Ok(Some(mode.clone())),
        Some(other) => Err(format!(
            "argument response must be json, text or base64; got {other}"
        )),
    }
}

fn call_op(
    path: &str,
    positional: Vec<Value>,
    timeout: Duration,
    response: Option<String>,
) -> OpSpec {
    let mut op_args = json!({"path": path, "args": positional});
    if let Some(mode) = response {
        op_args["response"] = Value::String(mode);
    }
    OpSpec {
        op: "call",
        args: op_args,
        timeout,
    }
}

fn discord_path(args: &Map<String, Value>) -> Result<String, String> {
    let path = required_string(args, "path")?;
    if !path.starts_with('/') {
        return Err(format!("path must start with /: {path}"));
    }
    Ok(path)
}

fn discord_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    let name = method(args)?;
    match name {
        "authorize" => {
            let options = required(args, "options")?;
            let Some(object) = options.as_object() else {
                return Err("argument options must be an object".into());
            };
            for key in ["clientId", "redirectUri"] {
                if !object.get(key).is_some_and(Value::is_string) {
                    return Err(format!("argument options.{key} must be a string"));
                }
            }
            if let Some(scopes) = object.get("scopes") {
                if !scopes.is_array()
                    || !scopes
                        .as_array()
                        .is_some_and(|values| values.iter().all(Value::is_string))
                {
                    return Err("argument options.scopes must be an array of strings".into());
                }
            }
            if let Some(response_type) = object.get("responseType") {
                if !response_type.is_string() {
                    return Err("argument options.responseType must be a string".into());
                }
            }
            Ok(call_op(
                "discord.authorize",
                vec![options.clone()],
                AUTHORIZE_TIMEOUT,
                None,
            ))
        }
        "me" => Ok(call_op("discord.me", vec![], DISCORD_TIMEOUT, None)),
        "voice" => {
            let action = required_string(args, "action")?;
            if !["toggleMute", "toggleDeafen", "leave"].contains(&action.as_str()) {
                return Err(format!(
                    "action must be toggleMute, toggleDeafen or leave; got {action}"
                ));
            }
            Ok(call_op(
                "discord.voice",
                vec![json!(action)],
                DISCORD_TIMEOUT,
                None,
            ))
        }
        "request" | "get" | "delete" => {
            let path = discord_path(args)?;
            let mut positional = vec![json!(path)];
            if let Some(init) = init_arg(args)? {
                positional.push(init);
            }
            let response = response_mode(args)?;
            Ok(call_op(
                &format!("discord.{name}"),
                positional,
                DISCORD_TIMEOUT,
                response,
            ))
        }
        "post" | "put" | "patch" => {
            let path = discord_path(args)?;
            let body = body_arg(args)?;
            let init = init_arg(args)?;
            let mut positional = vec![json!(path)];
            match (body, init) {
                (Some(body), Some(init)) => {
                    positional.push(body);
                    positional.push(init);
                }
                (Some(body), None) => positional.push(body),
                (None, Some(init)) => {
                    positional.push(Value::Null);
                    positional.push(init);
                }
                (None, None) => {}
            }
            let response = response_mode(args)?;
            Ok(call_op(
                &format!("discord.{name}"),
                positional,
                DISCORD_TIMEOUT,
                response,
            ))
        }
        other => Err(unknown_method("discord", other, &DISCORD_METHODS)),
    }
}

fn ui_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    let name = method(args)?;
    match name {
        "root" => Ok(call_op("ui.root", vec![], CALL_TIMEOUT, None)),
        "node" => {
            let id = required_number(args, "id")?;
            Ok(call_op("ui.node", vec![id], CALL_TIMEOUT, None))
        }
        "find" => {
            let matcher = required(args, "match")?.clone();
            Ok(call_op("ui.find", vec![matcher], CALL_TIMEOUT, None))
        }
        "findDown" => {
            let root = required_number(args, "root")?;
            let matcher = required(args, "match")?.clone();
            let mut positional = vec![root, matcher];
            if let Some(depth) = optional_number(args, "maxDepth")? {
                positional.push(depth);
            }
            Ok(call_op("ui.findDown", positional, CALL_TIMEOUT, None))
        }
        "dispatch" => {
            let node = required_number(args, "node")?;
            let event = required_string(args, "event")?;
            let mut positional = vec![node, json!(event)];
            if let Some(payload) = args.get("payload") {
                if !payload.is_null() {
                    if !payload.is_object() {
                        return Err("argument payload must be an object".into());
                    }
                    positional.push(payload.clone());
                }
            }
            Ok(call_op("ui.dispatch", positional, CALL_TIMEOUT, None))
        }
        "patchProps" => {
            let matcher = required(args, "match")?.clone();
            let patch = required(args, "patch")?.clone();
            if !patch.is_object() {
                return Err("argument patch must be an object".into());
            }
            let mut positional = vec![matcher, patch];
            if let Some(options) = args.get("options") {
                if !options.is_null() {
                    if !options.is_object() {
                        return Err("argument options must be an object".into());
                    }
                    positional.push(options.clone());
                }
            }
            Ok(call_op("ui.patchProps", positional, CALL_TIMEOUT, None))
        }
        "update" => {
            let node = required_number(args, "node")?;
            let props = required(args, "props")?.clone();
            if !props.is_object() {
                return Err("argument props must be an object".into());
            }
            Ok(call_op("ui.update", vec![node, props], CALL_TIMEOUT, None))
        }
        "tree" => {
            let from = match args.get("from") {
                None | Some(Value::Null) => Value::Null,
                Some(value) => number_value(value, "from")?,
            };
            let depth = optional_number(args, "depth")?.unwrap_or(Value::Null);
            Ok(call_op("ui.tree", vec![from, depth], CALL_TIMEOUT, None))
        }
        other => Err(unknown_method("ui", other, &UI_METHODS)),
    }
}

fn messages_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    let name = method(args)?;
    match name {
        "addLocal" => {
            let channel_id = required_string(args, "channelId")?;
            let content = required_string(args, "content")?;
            let mut positional = vec![json!(channel_id), json!(content)];
            if let Some(options) = args.get("options") {
                if !options.is_null() {
                    positional.push(options.clone());
                }
            }
            Ok(call_op("messages.addLocal", positional, CALL_TIMEOUT, None))
        }
        "updateLocal" => {
            let message = required(args, "message")?.clone();
            if !message.is_object() {
                return Err("argument message must be an object".into());
            }
            Ok(call_op(
                "messages.updateLocal",
                vec![message],
                CALL_TIMEOUT,
                None,
            ))
        }
        "deleteLocal" => {
            let channel_id = required_string(args, "channelId")?;
            let id = required_string(args, "id")?;
            Ok(call_op(
                "messages.deleteLocal",
                vec![json!(channel_id), json!(id)],
                CALL_TIMEOUT,
                None,
            ))
        }
        other => Err(unknown_method("messages", other, &MESSAGES_METHODS)),
    }
}

fn gateway_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    let name = method(args)?;
    if !GATEWAY_METHODS.contains(&name) {
        return Err(unknown_method("gateway", name, &GATEWAY_METHODS));
    }
    if name == "list" {
        return Ok(call_op("gateway.list", vec![], CALL_TIMEOUT, None));
    }
    let sig = required_string(args, "sig")?;
    let payload = required(args, "payload")?.clone();
    if !payload.is_object() {
        return Err("argument payload must be an object".into());
    }
    Ok(call_op(name, vec![json!(sig), payload], CALL_TIMEOUT, None))
}

fn commands_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    match method(args)? {
        "list" => Ok(call_op("commands.list", vec![], CALL_TIMEOUT, None)),
        other => Err(unknown_method("commands", other, &COMMANDS_METHODS)),
    }
}

fn settings_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    let name = method(args)?;
    if !SETTINGS_METHODS.contains(&name) {
        return Err(unknown_method("settings", name, &SETTINGS_METHODS));
    }
    Ok(call_op(
        &format!("settings.{name}"),
        vec![],
        CALL_TIMEOUT,
        None,
    ))
}

fn reserved_check(key: &str, what: &str) -> Result<(), String> {
    if key.starts_with(RESERVED_PREFIX) {
        return Err(format!(
            "{what} {key:?} uses the reserved prefix {RESERVED_PREFIX}"
        ));
    }
    Ok(())
}

fn storage_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    let name = method(args)?;
    match name {
        "get" | "delete" => {
            let key = required_string(args, "key")?;
            reserved_check(&key, "storage key")?;
            Ok(call_op(
                &format!("storage.{name}"),
                vec![json!(key)],
                CALL_TIMEOUT,
                None,
            ))
        }
        "set" => {
            let key = required_string(args, "key")?;
            reserved_check(&key, "storage key")?;
            let value = required(args, "value")?.clone();
            Ok(call_op(
                "storage.set",
                vec![json!(key), value],
                CALL_TIMEOUT,
                None,
            ))
        }
        "keys" => Ok(call_op("storage.keys", vec![], CALL_TIMEOUT, None)),
        other => Err(unknown_method("storage", other, &STORAGE_METHODS)),
    }
}

fn secrets_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    let name = method(args)?;
    match name {
        "get" | "delete" => {
            let key = required_string(args, "name")?;
            reserved_check(&key, "secret name")?;
            Ok(call_op(
                &format!("secrets.{name}"),
                vec![json!(key)],
                CALL_TIMEOUT,
                None,
            ))
        }
        "set" => {
            let key = required_string(args, "name")?;
            reserved_check(&key, "secret name")?;
            let value = required_string(args, "value")?;
            Ok(call_op(
                "secrets.set",
                vec![json!(key), json!(value)],
                CALL_TIMEOUT,
                None,
            ))
        }
        other => Err(unknown_method("secrets", other, &SECRETS_METHODS)),
    }
}

fn stores_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    match method(args)? {
        "sql" => {
            let query = required_string(args, "query")?;
            let mut positional = vec![json!(query)];
            match args.get("args") {
                None | Some(Value::Null) => {}
                Some(Value::Array(values)) => positional.extend(values.iter().cloned()),
                Some(_) => return Err("argument args must be an array".into()),
            }
            Ok(call_op("stores.sql", positional, CALL_TIMEOUT, None))
        }
        other => Err(unknown_method("stores", other, &STORES_METHODS)),
    }
}

fn themes_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    let name = method(args)?;
    let positional = match name {
        "supported" | "list" | "reload" | "quickCss" | "clear" | "openThemesDir" => vec![],
        "apply" | "params" => vec![json!(required_string(args, "id")?)],
        "setCss" => vec![json!(required_string(args, "css")?)],
        "setParam" => {
            let id = required_string(args, "id")?;
            let param = required_string(args, "name")?;
            let value = required(args, "value")?.clone();
            if !(value.is_string() || value.is_number() || value.is_boolean()) {
                return Err("argument value must be a number, string or boolean".into());
            }
            vec![json!(id), json!(param), value]
        }
        other => return Err(unknown_method("themes", other, &THEMES_METHODS)),
    };
    Ok(call_op(
        &format!("themes.{name}"),
        positional,
        CALL_TIMEOUT,
        None,
    ))
}

fn spotify_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    let name = method(args)?;
    if !SPOTIFY_METHODS.contains(&name) {
        return Err(unknown_method("spotify", name, &SPOTIFY_METHODS));
    }
    Ok(call_op(
        &format!("spotify.{name}"),
        vec![],
        CALL_TIMEOUT,
        None,
    ))
}

fn fonts_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    let name = method(args)?;
    let positional = match name {
        "supported" | "list" | "clear" => vec![],
        "set" => {
            let fonts = required(args, "fonts")?.clone();
            if !fonts.is_object() {
                return Err("argument fonts must be an object".into());
            }
            vec![fonts]
        }
        other => return Err(unknown_method("fonts", other, &FONTS_METHODS)),
    };
    Ok(call_op(
        &format!("fonts.{name}"),
        positional,
        CALL_TIMEOUT,
        None,
    ))
}

fn files_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    match method(args)? {
        "saveAs" => {
            let suggested = required_string(args, "suggested")?;
            let data = required(args, "data")?.clone();
            if !data.is_string() && !is_bytes_marker(&data) {
                return Err(
                    "argument data must be a string or {\"$bytes_base64\": \"...\"}".into(),
                );
            }
            Ok(call_op(
                "files.saveAs",
                vec![json!(suggested), data],
                FILES_TIMEOUT,
                None,
            ))
        }
        other => Err(unknown_method("files", other, &FILES_METHODS)),
    }
}

fn native_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    let name = method(args)?;
    match name {
        "load" => {
            let url = required_string(args, "url")?;
            if !url.starts_with("https://") {
                return Err("argument url must start with https://".into());
            }
            let sha256 = required_string(args, "sha256")?;
            if sha256.len() != 64 || !sha256.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return Err("argument sha256 must be 64 hex digits".into());
            }
            Ok(call_op(
                "native.load",
                vec![json!(url), json!(sha256)],
                NATIVE_LOAD_TIMEOUT,
                None,
            ))
        }
        "call" => {
            let library = required_number(args, "library")?;
            let name = required_string(args, "name")?;
            let mut positional = vec![library, json!(name)];
            if let Some(arg) = args.get("arg") {
                if !arg.is_null() {
                    let Some(text) = arg.as_str() else {
                        return Err("argument arg must be a string".into());
                    };
                    positional.push(json!(text));
                }
            }
            Ok(call_op("native.call", positional, CALL_TIMEOUT, None))
        }
        other => Err(unknown_method("native", other, &NATIVE_METHODS)),
    }
}

fn bridge_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    match method(args)? {
        "invoke" => {
            let module_id = required_number(args, "moduleId")?;
            let method_id = required_number(args, "methodId")?;
            let extra_args = args.get("args").filter(|value| !value.is_null());
            let body = match args.get("body") {
                None | Some(Value::Null) => None,
                Some(Value::String(body)) => Some(body.as_str()),
                Some(_) => return Err("argument body must be a string".into()),
            };
            let mut positional = vec![module_id, method_id];
            match (extra_args, body) {
                (Some(extra), Some(body)) => {
                    if !extra.is_object() {
                        return Err("argument args must be an object".into());
                    }
                    positional.push(extra.clone());
                    positional.push(json!(body));
                }
                (Some(extra), None) => {
                    if !extra.is_object() {
                        return Err("argument args must be an object".into());
                    }
                    positional.push(extra.clone());
                }
                (None, Some(body)) => {
                    positional.push(json!({}));
                    positional.push(json!(body));
                }
                (None, None) => {}
            }
            Ok(call_op("bridge.invoke", positional, CALL_TIMEOUT, None))
        }
        other => Err(unknown_method("bridge", other, &BRIDGE_METHODS)),
    }
}

fn log_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    let name = method(args)?;
    if !LOG_METHODS.contains(&name) {
        return Err(unknown_method("log", name, &LOG_METHODS));
    }
    let positional = match args.get("args") {
        None | Some(Value::Null) => vec![],
        Some(Value::Array(values)) => values.clone(),
        Some(_) => return Err("argument args must be an array".into()),
    };
    Ok(call_op(
        &format!("log.{name}"),
        positional,
        CALL_TIMEOUT,
        None,
    ))
}

fn phoenix_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    let name = method(args)?;
    let positional = match name {
        "platform" | "here" => vec![],
        "randomBytes" => {
            let length = non_negative_integer(args, "length")?;
            if !(1..=65536).contains(&length) {
                return Err("argument length must be between 1 and 65536".into());
            }
            vec![json!(length)]
        }
        "sleep" => {
            let ms = non_negative_integer(args, "ms")?;
            if ms > 3_600_000 {
                return Err("argument ms must be at most 3600000".into());
            }
            vec![json!(ms)]
        }
        other => return Err(unknown_method("phoenix", other, &PHOENIX_METHODS)),
    };
    Ok(call_op(name, positional, CALL_TIMEOUT, None))
}

fn fetch_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    let url = required_string(args, "url")?;
    let mut positional = vec![json!(url)];
    if let Some(init) = init_arg(args)? {
        positional.push(init);
    }
    let response = response_mode(args)?;
    Ok(call_op("fetch", positional, DISCORD_TIMEOUT, response))
}

fn eval_op(args: &Map<String, Value>) -> Result<OpSpec, String> {
    let code = required_string(args, "code")?;
    Ok(OpSpec {
        op: "eval",
        args: json!({"code": code}),
        timeout: CALL_TIMEOUT,
    })
}

/// Builds the Op for one MCP Tool call, validating the method and its arguments.
pub fn build_op(tool: &str, args: &Map<String, Value>) -> Result<OpSpec, String> {
    match tool {
        "discord" => discord_op(args),
        "ui" => ui_op(args),
        "messages" => messages_op(args),
        "gateway" => gateway_op(args),
        "commands" => commands_op(args),
        "settings" => settings_op(args),
        "storage" => storage_op(args),
        "secrets" => secrets_op(args),
        "stores" => stores_op(args),
        "themes" => themes_op(args),
        "spotify" => spotify_op(args),
        "fonts" => fonts_op(args),
        "files" => files_op(args),
        "native" => native_op(args),
        "bridge" => bridge_op(args),
        "log" => log_op(args),
        "phoenix" => phoenix_op(args),
        "fetch" => fetch_op(args),
        "eval" => eval_op(args),
        other => Err(format!("unknown tool: {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn args(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    fn spec(tool: &str, value: Value) -> OpSpec {
        build_op(tool, &args(value)).unwrap_or_else(|error| panic!("{tool}: {error}"))
    }

    fn call(tool: &str, value: Value) -> (String, Vec<Value>) {
        let spec = spec(tool, value);
        assert_eq!(spec.op, "call");
        let path = spec.args["path"].as_str().unwrap().to_string();
        let positional = spec.args["args"].as_array().unwrap().clone();
        (path, positional)
    }

    #[test]
    fn the_tool_list_is_the_expected_namespaces() {
        let names: Vec<String> = all().iter().map(|tool| tool.name.to_string()).collect();
        assert_eq!(names, TOOL_NAMES);
        assert_eq!(count(), 19);
        for name in TOOL_NAMES {
            assert!(exists(name));
        }
        assert!(!exists("discord_get_messages"));
    }

    #[test]
    fn every_namespace_tool_has_a_method_enum_and_one_per_method() {
        let tools = all();
        for tool in &tools {
            if tool.name == "fetch" || tool.name == "eval" {
                assert!(tool.input_schema.get("required").is_some());
                continue;
            }
            let schema = tool.input_schema.as_ref();
            assert_eq!(schema["required"], json!(["method"]), "{}", tool.name);
            assert!(
                schema["properties"]["method"]["enum"].is_array(),
                "{}",
                tool.name
            );
        }
        assert_eq!(
            tools[0].input_schema["properties"]["method"]["enum"],
            json!(DISCORD_METHODS)
        );
    }

    #[test]
    fn discord_methods_map_to_their_js_call() {
        let (path, positional) = call(
            "discord",
            json!({"method": "request", "path": "/users/@me"}),
        );
        assert_eq!(path, "discord.request");
        assert_eq!(positional, vec![json!("/users/@me")]);

        let (path, positional) = call(
            "discord",
            json!({"method": "get", "path": "/channels/1", "init": {"headers": {"A": "b"}}}),
        );
        assert_eq!(path, "discord.get");
        assert_eq!(
            positional,
            vec![json!("/channels/1"), json!({"headers": {"A": "b"}})]
        );

        let (path, positional) = call(
            "discord",
            json!({"method": "post", "path": "/channels/1/messages", "body": {"content": "hi"}}),
        );
        assert_eq!(path, "discord.post");
        assert_eq!(
            positional,
            vec![json!("/channels/1/messages"), json!({"content": "hi"})]
        );

        let (path, positional) = call(
            "discord",
            json!({"method": "post", "path": "/channels/1/messages", "init": {"method": "POST", "body": {"content": "hi"}}}),
        );
        assert_eq!(path, "discord.post");
        assert_eq!(
            positional,
            vec![
                json!("/channels/1/messages"),
                Value::Null,
                json!({"method": "POST", "body": {"content": "hi"}})
            ]
        );

        let (path, positional) = call(
            "discord",
            json!({"method": "put", "path": "/x", "body": "text", "init": {"headers": {"H": "1"}}}),
        );
        assert_eq!(path, "discord.put");
        assert_eq!(
            positional,
            vec![json!("/x"), json!("text"), json!({"headers": {"H": "1"}})]
        );

        let (path, positional) = call(
            "discord",
            json!({"method": "voice", "action": "toggleMute"}),
        );
        assert_eq!(path, "discord.voice");
        assert_eq!(positional, vec![json!("toggleMute")]);

        let (path, positional) = call(
            "discord",
            json!({"method": "authorize", "options": {"clientId": "1", "redirectUri": "http://x"}}),
        );
        assert_eq!(path, "discord.authorize");
        assert_eq!(positional.len(), 1);
        let error = build_op(
            "discord",
            &args(json!({"method": "authorize", "options": {"clientId": "1"}})),
        )
        .unwrap_err();
        assert!(error.contains("options.redirectUri"), "{error}");

        let (path, positional) = call("discord", json!({"method": "me"}));
        assert_eq!((path.as_str(), positional.len()), ("discord.me", 0));

        let (path, positional) = call(
            "discord",
            json!({"method": "delete", "path": "/channels/1/messages/2"}),
        );
        assert_eq!(path, "discord.delete");
        assert_eq!(positional, vec![json!("/channels/1/messages/2")]);
    }

    #[test]
    fn discord_bytes_and_response_mode_are_carried() {
        let uploaded = spec(
            "discord",
            json!({"method": "post", "path": "/c", "body_base64": "aGk=", "response": "base64"}),
        );
        assert_eq!(
            uploaded.args,
            json!({
                "path": "discord.post",
                "args": ["/c", {"$bytes_base64": "aGk="}],
                "response": "base64"
            })
        );

        let patched = spec(
            "discord",
            json!({"method": "request", "path": "/c", "init": {"method": "PATCH", "body_base64": "aGk="}}),
        );
        assert_eq!(
            patched.args,
            json!({
                "path": "discord.request",
                "args": ["/c", {"method": "PATCH", "body": {"$bytes_base64": "aGk="}}]
            })
        );

        let error = build_op(
            "discord",
            &args(json!({"method": "post", "path": "/c", "body": "x", "body_base64": "aGk="})),
        )
        .err()
        .unwrap();
        assert!(error.contains("not both"), "{error}");

        let error = build_op(
            "discord",
            &args(json!({"method": "post", "path": "/c", "init": {"body": "x", "body_base64": "aGk="}})),
        )
        .err()
        .unwrap();
        assert!(error.contains("not both"), "{error}");

        let error = build_op(
            "discord",
            &args(json!({"method": "post", "path": "channels/1"})),
        )
        .err()
        .unwrap();
        assert!(error.contains("must start with /"), "{error}");
    }

    #[test]
    fn ui_methods_map_to_the_raw_tree_api() {
        assert_eq!(
            call("ui", json!({"method": "root"})),
            ("ui.root".into(), vec![])
        );
        assert_eq!(
            call("ui", json!({"method": "node", "id": 7})),
            ("ui.node".into(), vec![json!(7)])
        );
        assert_eq!(
            call("ui", json!({"method": "find", "match": {"kind": "text"}})),
            ("ui.find".into(), vec![json!({"kind": "text"})])
        );
        assert_eq!(
            call(
                "ui",
                json!({"method": "findDown", "root": 1, "match": {"kind": "text"}, "maxDepth": 3})
            ),
            (
                "ui.findDown".into(),
                vec![json!(1), json!({"kind": "text"}), json!(3)]
            )
        );
        assert_eq!(
            call(
                "ui",
                json!({"method": "dispatch", "node": 2, "event": "press"})
            ),
            ("ui.dispatch".into(), vec![json!(2), json!("press")])
        );
        assert_eq!(
            call(
                "ui",
                json!({"method": "patchProps", "match": {"id": 2}, "patch": {"text": "x"}})
            ),
            (
                "ui.patchProps".into(),
                vec![json!({"id": 2}), json!({"text": "x"})]
            )
        );
        assert_eq!(
            call(
                "ui",
                json!({"method": "update", "node": 2, "props": {"text": "x"}})
            ),
            ("ui.update".into(), vec![json!(2), json!({"text": "x"})])
        );
        assert_eq!(
            call("ui", json!({"method": "tree", "depth": 2})),
            ("ui.tree".into(), vec![Value::Null, json!(2)])
        );
    }

    #[test]
    fn every_other_namespace_maps_to_its_path() {
        let table: Vec<(&str, Value, &str)> = vec![
            (
                "messages",
                json!({"method": "addLocal", "channelId": "c", "content": "hi"}),
                "messages.addLocal",
            ),
            (
                "messages",
                json!({"method": "updateLocal", "message": {"id": "m", "channel_id": "c"}}),
                "messages.updateLocal",
            ),
            (
                "messages",
                json!({"method": "deleteLocal", "channelId": "c", "id": "m"}),
                "messages.deleteLocal",
            ),
            (
                "gateway",
                json!({"method": "dispatch", "sig": "messageCreate", "payload": {}}),
                "dispatch",
            ),
            (
                "gateway",
                json!({"method": "enqueue", "sig": "messageCreate", "payload": {}}),
                "enqueue",
            ),
            ("gateway", json!({"method": "list"}), "gateway.list"),
            ("commands", json!({"method": "list"}), "commands.list"),
            (
                "settings",
                json!({"method": "requestRestart"}),
                "settings.requestRestart",
            ),
            (
                "settings",
                json!({"method": "cancelRestart"}),
                "settings.cancelRestart",
            ),
            (
                "storage",
                json!({"method": "get", "key": "k"}),
                "storage.get",
            ),
            (
                "storage",
                json!({"method": "set", "key": "k", "value": {"a": 1}}),
                "storage.set",
            ),
            (
                "storage",
                json!({"method": "delete", "key": "k"}),
                "storage.delete",
            ),
            ("storage", json!({"method": "keys"}), "storage.keys"),
            (
                "secrets",
                json!({"method": "get", "name": "n"}),
                "secrets.get",
            ),
            (
                "secrets",
                json!({"method": "set", "name": "n", "value": "v"}),
                "secrets.set",
            ),
            (
                "secrets",
                json!({"method": "delete", "name": "n"}),
                "secrets.delete",
            ),
            (
                "stores",
                json!({"method": "sql", "query": "select ?", "args": ["x"]}),
                "stores.sql",
            ),
            ("themes", json!({"method": "supported"}), "themes.supported"),
            ("themes", json!({"method": "list"}), "themes.list"),
            (
                "themes",
                json!({"method": "apply", "id": "dark"}),
                "themes.apply",
            ),
            (
                "themes",
                json!({"method": "setCss", "css": "a{}"}),
                "themes.setCss",
            ),
            ("themes", json!({"method": "reload"}), "themes.reload"),
            ("themes", json!({"method": "quickCss"}), "themes.quickCss"),
            ("themes", json!({"method": "clear"}), "themes.clear"),
            (
                "themes",
                json!({"method": "openThemesDir"}),
                "themes.openThemesDir",
            ),
            (
                "themes",
                json!({"method": "params", "id": "dark"}),
                "themes.params",
            ),
            (
                "themes",
                json!({"method": "setParam", "id": "dark", "name": "accent", "value": "#fff"}),
                "themes.setParam",
            ),
            (
                "spotify",
                json!({"method": "keepPlayingInVoice"}),
                "spotify.keepPlayingInVoice",
            ),
            (
                "spotify",
                json!({"method": "keepActivityWhenIdle"}),
                "spotify.keepActivityWhenIdle",
            ),
            (
                "spotify",
                json!({"method": "freeListenAlong"}),
                "spotify.freeListenAlong",
            ),
            ("fonts", json!({"method": "supported"}), "fonts.supported"),
            ("fonts", json!({"method": "list"}), "fonts.list"),
            (
                "fonts",
                json!({"method": "set", "fonts": {"main": "A"}}),
                "fonts.set",
            ),
            ("fonts", json!({"method": "clear"}), "fonts.clear"),
            (
                "files",
                json!({"method": "saveAs", "suggested": "a.txt", "data": "hi"}),
                "files.saveAs",
            ),
            (
                "native",
                json!({"method": "load", "url": "https://x/y.so", "sha256": "ab".repeat(32)}),
                "native.load",
            ),
            (
                "native",
                json!({"method": "call", "library": 1, "name": "f", "arg": "x"}),
                "native.call",
            ),
            (
                "bridge",
                json!({"method": "invoke", "moduleId": 1, "methodId": 2}),
                "bridge.invoke",
            ),
            (
                "log",
                json!({"method": "info", "args": ["a", 1]}),
                "log.info",
            ),
            ("phoenix", json!({"method": "platform"}), "platform"),
            ("phoenix", json!({"method": "here"}), "here"),
            (
                "phoenix",
                json!({"method": "randomBytes", "length": 16}),
                "randomBytes",
            ),
            ("phoenix", json!({"method": "sleep", "ms": 10}), "sleep"),
        ];
        for (tool, value, expected) in table {
            let (path, _) = call(tool, value.clone());
            assert_eq!(path, expected, "{tool} {value}");
        }

        let (path, positional) = call("phoenix", json!({"method": "randomBytes", "length": 16}));
        assert_eq!(
            (path.as_str(), positional),
            ("randomBytes", vec![json!(16)])
        );

        let (path, positional) = call("fetch", json!({"url": "https://example.com"}));
        assert_eq!(
            (path.as_str(), positional),
            ("fetch", vec![json!("https://example.com")])
        );
    }

    #[test]
    fn reserved_storage_and_secret_names_are_refused() {
        for (tool, value) in [
            (
                "storage",
                json!({"method": "get", "key": "sunbird-mcp-keys-index"}),
            ),
            (
                "storage",
                json!({"method": "set", "key": "sunbird-mcp-x", "value": 1}),
            ),
            (
                "storage",
                json!({"method": "delete", "key": "sunbird-mcp-x"}),
            ),
            (
                "secrets",
                json!({"method": "get", "name": "sunbird-mcp-key-hermes"}),
            ),
            (
                "secrets",
                json!({"method": "set", "name": "sunbird-mcp-key-hermes", "value": "x"}),
            ),
            (
                "secrets",
                json!({"method": "delete", "name": "sunbird-mcp-key-hermes"}),
            ),
        ] {
            let error = build_op(tool, &args(value)).unwrap_err();
            assert!(error.contains("reserved prefix"), "{tool}: {error}");
        }
    }

    #[test]
    fn missing_and_invalid_arguments_are_named() {
        let error = build_op("discord", &args(json!({"method": "get"}))).unwrap_err();
        assert!(error.contains("path"), "{error}");

        let error = build_op(
            "discord",
            &args(json!({"method": "voice", "action": "join"})),
        )
        .unwrap_err();
        assert!(error.contains("toggleMute"), "{error}");

        let error = build_op("ui", &args(json!({"method": "node", "id": "abc"}))).unwrap_err();
        assert!(error.contains("must be a number"), "{error}");

        let error = build_op("ui", &args(json!({"method": "explode"}))).unwrap_err();
        assert!(error.contains("unknown ui method"), "{error}");

        let error = build_op(
            "phoenix",
            &args(json!({"method": "randomBytes", "length": 0})),
        )
        .unwrap_err();
        assert!(error.contains("between 1 and 65536"), "{error}");

        let error =
            build_op("phoenix", &args(json!({"method": "sleep", "ms": 3600001}))).unwrap_err();
        assert!(error.contains("at most 3600000"), "{error}");

        let error = build_op(
            "native",
            &args(json!({"method": "load", "url": "http://x", "sha256": "ab".repeat(32)})),
        )
        .unwrap_err();
        assert!(error.contains("https://"), "{error}");

        let error = build_op("fetch", &args(json!({}))).unwrap_err();
        assert!(error.contains("url"), "{error}");

        let error = build_op("eval", &args(json!({}))).unwrap_err();
        assert!(error.contains("code"), "{error}");

        let error = build_op("nope", &args(json!({}))).unwrap_err();
        assert!(error.contains("unknown tool"), "{error}");
    }

    #[test]
    fn eval_maps_to_the_eval_op_and_is_marked_destructive() {
        let spec = spec("eval", json!({"code": "1 + 1"}));
        assert_eq!((spec.op, spec.args), ("eval", json!({"code": "1 + 1"})));
        let eval = all().into_iter().find(|tool| tool.name == "eval").unwrap();
        assert_eq!(eval.annotations.unwrap().destructive_hint, Some(true));
        let description = eval.description.as_deref().unwrap().to_lowercase();
        assert!(description.contains("arbitrary"));
        assert!(description.contains("expression"));
        assert!(description.contains("iife"));
        let code = &eval.input_schema["properties"]["code"];
        assert_eq!(code["type"], "string");
        let code_description = code["description"].as_str().unwrap().to_lowercase();
        assert!(code_description.contains("expression"));
        assert!(code_description.contains("return"));
        assert!(code_description.contains("iife"));
    }

    #[test]
    fn discord_description_documents_voice_limits_and_message_readback() {
        let discord = all()
            .into_iter()
            .find(|tool| tool.name == "discord")
            .unwrap();
        let description = discord.description.as_deref().unwrap();
        assert!(description.contains("voice only supports toggleMute, toggleDeafen and leave"));
        assert!(description.contains("joining voice channels is not supported"));
        assert!(description.contains("GET /guilds/{guild_id}/voice-states/@me"));
        assert!(description.contains("Only bots can use this endpoint"));
        assert!(description.contains("joining is host/UI-only"));
        assert!(description.contains("affect the current voice session"));
        assert!(description.contains("global voice preferences"));
        assert!(description
            .contains("only use them while connected to the intended guild's voice channel"));
        assert!(description.contains("Reading messages must use GET /channels/{id}/messages"));
        assert!(description.contains("GET /channels/{id}/messages/{id} is bots-only"));
    }

    #[test]
    fn gateway_and_discord_descriptions_point_at_dispatch_and_api_lists() {
        let all = all();
        let gateway = all
            .iter()
            .find(|tool| tool.name == "gateway")
            .unwrap()
            .description
            .as_deref()
            .unwrap();
        assert!(gateway.contains("list()"), "{gateway}");
        assert!(
            gateway.contains("Object.keys(phoenix.gateway)"),
            "{gateway}"
        );
        assert!(
            gateway.contains("only works from inside a gateway hook"),
            "{gateway}"
        );
        assert!(gateway.contains("Typed events"), "{gateway}");

        let discord = all
            .iter()
            .find(|tool| tool.name == "discord")
            .unwrap()
            .description
            .as_deref()
            .unwrap();
        assert!(
            discord.contains("https://docs.discord.com/developers/intro"),
            "{discord}"
        );
        assert!(
            discord.contains("https://raw.githubusercontent.com/discord/discord-api-spec/main/specs/openapi.json"),
            "{discord}"
        );
        assert!(discord.contains("Reading messages must use GET /channels/{id}/messages"));
        assert!(discord.contains("GET /channels/{id}/messages/{id} is bots-only"));

        let eval = all
            .iter()
            .find(|tool| tool.name == "eval")
            .unwrap()
            .description
            .as_deref()
            .unwrap();
        assert!(eval.contains("phoenix.d.ts"), "{eval}");
        assert!(
            eval.contains("Object.keys(phoenix.gateway).sort()"),
            "{eval}"
        );
        assert!(
            eval.contains(
                "https://github.com/sunbird-tools/sunbird/blob/main/crates/runtime/phoenix.d.ts"
            ),
            "{eval}"
        );
    }

    #[test]
    fn timeouts_fit_the_method() {
        assert_eq!(
            spec("discord", json!({"method": "me"})).timeout,
            DISCORD_TIMEOUT
        );
        assert_eq!(
            spec("discord", json!({"method": "voice", "action": "leave"})).timeout,
            DISCORD_TIMEOUT
        );
        assert_eq!(
            spec(
                "files",
                json!({"method": "saveAs", "suggested": "a", "data": "x"})
            )
            .timeout,
            FILES_TIMEOUT
        );
        assert_eq!(
            spec("phoenix", json!({"method": "here"})).timeout,
            CALL_TIMEOUT
        );
        assert_eq!(
            spec(
                "native",
                json!({"method": "load", "url": "https://x/y", "sha256": "ab".repeat(32)})
            )
            .timeout,
            NATIVE_LOAD_TIMEOUT
        );
        assert_eq!(
            spec("discord", json!({"method": "authorize", "options": {"clientId": "1", "redirectUri": "http://x"}})).timeout,
            AUTHORIZE_TIMEOUT
        );
        assert_eq!(
            spec("fetch", json!({"url": "https://example.com"})).timeout,
            DISCORD_TIMEOUT
        );
        assert_eq!(
            spec(
                "native",
                json!({"method": "call", "library": 1, "name": "f"})
            )
            .timeout,
            CALL_TIMEOUT
        );
        assert_eq!(spec("eval", json!({"code": "1"})).timeout, CALL_TIMEOUT);
    }

    #[test]
    fn discord_http_methods_map_every_body_and_init_combination() {
        for name in ["post", "put", "patch"] {
            let path = format!("discord.{name}");
            assert_eq!(
                call("discord", json!({"method": name, "path": "/p"})),
                (path.clone(), vec![json!("/p")])
            );
            assert_eq!(
                call(
                    "discord",
                    json!({"method": name, "path": "/p", "body": {"a": 1}})
                ),
                (path.clone(), vec![json!("/p"), json!({"a": 1})])
            );
            assert_eq!(
                call(
                    "discord",
                    json!({"method": name, "path": "/p", "init": {"headers": {"H": "v"}}})
                ),
                (
                    path.clone(),
                    vec![json!("/p"), Value::Null, json!({"headers": {"H": "v"}})]
                )
            );
            assert_eq!(
                call(
                    "discord",
                    json!({
                        "method": name,
                        "path": "/p",
                        "body": "text",
                        "init": {"headers": {"H": "v"}}
                    })
                ),
                (
                    path,
                    vec![json!("/p"), json!("text"), json!({"headers": {"H": "v"}})]
                )
            );
        }

        for name in ["request", "get", "delete"] {
            let path = format!("discord.{name}");
            assert_eq!(
                call("discord", json!({"method": name, "path": "/p"})),
                (path.clone(), vec![json!("/p")])
            );
            assert_eq!(
                call(
                    "discord",
                    json!({"method": name, "path": "/p", "init": {"method": "GET"}})
                ),
                (path, vec![json!("/p"), json!({"method": "GET"})])
            );
        }

        let spec = spec(
            "discord",
            json!({"method": "post", "path": "/p", "init": {"body_base64": "aGk="}, "response": "text"}),
        );
        assert_eq!(
            spec.args,
            json!({
                "path": "discord.post",
                "args": ["/p", null, {"body": {"$bytes_base64": "aGk="}}],
                "response": "text"
            })
        );

        for (value, needle) in [
            (
                json!({"method": "post", "path": "/p", "init": {"body_base64": 1}}),
                "init.body_base64",
            ),
            (
                json!({"method": "post", "path": "/p", "body_base64": 1}),
                "body_base64",
            ),
            (
                json!({"method": "post", "path": "/p", "init": "x"}),
                "init must be an object",
            ),
            (
                json!({"method": "post", "path": "/p", "response": "yaml"}),
                "response must be json, text or base64",
            ),
            (json!({"method": "voice", "action": "join"}), "toggleMute"),
            (json!({"method": "voice"}), "action"),
            (
                json!({"method": "authorize", "options": "x"}),
                "options must be an object",
            ),
            (
                json!({"method": "authorize", "options": {"clientId": "1", "redirectUri": "http://x", "scopes": "identify"}}),
                "options.scopes",
            ),
            (
                json!({"method": "authorize", "options": {"clientId": "1", "redirectUri": "http://x", "responseType": 1}}),
                "options.responseType",
            ),
            (json!({"method": "nope"}), "unknown discord method"),
        ] {
            let error = build_op("discord", &args(value.clone())).unwrap_err();
            assert!(error.contains(needle), "{value}: {error}");
        }
    }

    #[test]
    fn ui_argument_validation_and_optional_trailing_arguments() {
        assert_eq!(
            call("ui", json!({"method": "findDown", "root": 1, "match": "x"})),
            ("ui.findDown".into(), vec![json!(1), json!("x")])
        );
        assert_eq!(
            call(
                "ui",
                json!({"method": "dispatch", "node": 2, "event": "press", "payload": {"x": 1}})
            ),
            (
                "ui.dispatch".into(),
                vec![json!(2), json!("press"), json!({"x": 1})]
            )
        );
        assert_eq!(
            call(
                "ui",
                json!({
                    "method": "patchProps",
                    "match": "m",
                    "patch": {"text": "x"},
                    "options": {"target": "node", "once": true}
                })
            ),
            (
                "ui.patchProps".into(),
                vec![
                    json!("m"),
                    json!({"text": "x"}),
                    json!({"target": "node", "once": true})
                ]
            )
        );
        assert_eq!(
            call("ui", json!({"method": "tree"})),
            ("ui.tree".into(), vec![Value::Null, Value::Null])
        );
        assert_eq!(
            call("ui", json!({"method": "tree", "from": 3})),
            ("ui.tree".into(), vec![json!(3), Value::Null])
        );
        assert_eq!(
            call("ui", json!({"method": "tree", "depth": "2"})),
            ("ui.tree".into(), vec![Value::Null, json!(2.0)])
        );

        for (value, needle) in [
            (
                json!({"method": "dispatch", "node": 1, "event": "press", "payload": "x"}),
                "payload must be an object",
            ),
            (
                json!({"method": "patchProps", "match": "m", "patch": "x"}),
                "patch must be an object",
            ),
            (
                json!({"method": "patchProps", "match": "m", "patch": {}, "options": "x"}),
                "options must be an object",
            ),
            (
                json!({"method": "update", "node": 1, "patch": {"a": 1}}),
                "props",
            ),
            (
                json!({"method": "update", "node": 1, "props": "x"}),
                "props must be an object",
            ),
            (json!({"method": "boom"}), "unknown ui method"),
        ] {
            let error = build_op("ui", &args(value.clone())).unwrap_err();
            assert!(error.contains(needle), "{value}: {error}");
        }
    }

    #[test]
    fn messages_gateway_commands_settings_map_their_arguments() {
        assert_eq!(
            call(
                "messages",
                json!({"method": "addLocal", "channelId": "c", "content": "hi", "options": {"author": "A"}})
            ),
            (
                "messages.addLocal".into(),
                vec![json!("c"), json!("hi"), json!({"author": "A"})]
            )
        );
        assert_eq!(
            call(
                "messages",
                json!({"method": "addLocal", "channelId": "c", "content": "hi"})
            ),
            ("messages.addLocal".into(), vec![json!("c"), json!("hi")])
        );
        assert_eq!(
            call(
                "messages",
                json!({"method": "updateLocal", "message": {"id": "m", "channel_id": "c"}})
            ),
            (
                "messages.updateLocal".into(),
                vec![json!({"id": "m", "channel_id": "c"})]
            )
        );
        assert_eq!(
            call(
                "messages",
                json!({"method": "deleteLocal", "channelId": "c", "id": "m"})
            ),
            ("messages.deleteLocal".into(), vec![json!("c"), json!("m")])
        );

        assert_eq!(
            call(
                "gateway",
                json!({"method": "dispatch", "sig": "ready", "payload": {"v": 1}})
            ),
            ("dispatch".into(), vec![json!("ready"), json!({"v": 1})])
        );
        assert_eq!(
            call(
                "gateway",
                json!({"method": "enqueue", "sig": "ready", "payload": {}})
            ),
            ("enqueue".into(), vec![json!("ready"), json!({})])
        );
        assert_eq!(
            call("gateway", json!({"method": "list"})),
            ("gateway.list".into(), vec![])
        );

        assert_eq!(
            call("commands", json!({"method": "list"})),
            ("commands.list".into(), vec![])
        );
        assert_eq!(
            call("settings", json!({"method": "requestRestart"})),
            ("settings.requestRestart".into(), vec![])
        );
        assert_eq!(
            call("settings", json!({"method": "cancelRestart"})),
            ("settings.cancelRestart".into(), vec![])
        );

        for (tool, value, needle) in [
            (
                "messages",
                json!({"method": "updateLocal", "message": "x"}),
                "message must be an object",
            ),
            (
                "gateway",
                json!({"method": "dispatch", "sig": "ready", "payload": "x"}),
                "payload must be an object",
            ),
            (
                "gateway",
                json!({"method": "dispatch", "sig": "ready"}),
                "payload",
            ),
            (
                "gateway",
                json!({"method": "nope", "sig": "ready", "payload": {}}),
                "unknown gateway method",
            ),
            (
                "settings",
                json!({"method": "define"}),
                "unknown settings method",
            ),
        ] {
            let error = build_op(tool, &args(value.clone())).unwrap_err();
            assert!(error.contains(needle), "{tool} {value}: {error}");
        }
    }

    #[test]
    fn storage_secrets_stores_themes_fonts_and_files_map_all_arguments() {
        assert_eq!(
            call(
                "storage",
                json!({"method": "set", "key": "k", "value": null})
            ),
            ("storage.set".into(), vec![json!("k"), Value::Null])
        );
        assert_eq!(
            call("storage", json!({"method": "keys"})),
            ("storage.keys".into(), vec![])
        );
        assert_eq!(
            call(
                "secrets",
                json!({"method": "set", "name": "n", "value": "v"})
            ),
            ("secrets.set".into(), vec![json!("n"), json!("v")])
        );
        assert_eq!(
            call("secrets", json!({"method": "delete", "name": "n"})),
            ("secrets.delete".into(), vec![json!("n")])
        );
        assert_eq!(
            call(
                "stores",
                json!({"method": "sql", "query": "select ?", "args": ["a", 1]})
            ),
            (
                "stores.sql".into(),
                vec![json!("select ?"), json!("a"), json!(1)]
            )
        );
        assert_eq!(
            call("stores", json!({"method": "sql", "query": "select 1"})),
            ("stores.sql".into(), vec![json!("select 1")])
        );
        assert_eq!(
            call(
                "themes",
                json!({"method": "setParam", "id": "dark", "name": "accent", "value": "#fff"})
            ),
            (
                "themes.setParam".into(),
                vec![json!("dark"), json!("accent"), json!("#fff")]
            )
        );
        assert_eq!(
            call(
                "themes",
                json!({"method": "setParam", "id": "dark", "name": "n", "value": 3})
            ),
            (
                "themes.setParam".into(),
                vec![json!("dark"), json!("n"), json!(3)]
            )
        );
        assert_eq!(
            call(
                "themes",
                json!({"method": "setParam", "id": "dark", "name": "n", "value": true})
            ),
            (
                "themes.setParam".into(),
                vec![json!("dark"), json!("n"), json!(true)]
            )
        );
        assert_eq!(
            call("themes", json!({"method": "apply", "id": "dark"})),
            ("themes.apply".into(), vec![json!("dark")])
        );
        assert_eq!(
            call(
                "fonts",
                json!({"method": "set", "fonts": {"main": "A", "mono": "B"}})
            ),
            ("fonts.set".into(), vec![json!({"main": "A", "mono": "B"})])
        );
        assert_eq!(
            call(
                "files",
                json!({"method": "saveAs", "suggested": "a.bin", "data": {"$bytes_base64": "AAE="}})
            ),
            (
                "files.saveAs".into(),
                vec![json!("a.bin"), json!({"$bytes_base64": "AAE="})]
            )
        );

        for (tool, value, needle) in [
            ("storage", json!({"method": "set", "key": "k"}), "value"),
            (
                "secrets",
                json!({"method": "set", "name": "n", "value": 1}),
                "value must be a string",
            ),
            (
                "stores",
                json!({"method": "sql", "query": "q", "args": "x"}),
                "args must be an array",
            ),
            (
                "themes",
                json!({"method": "setParam", "id": "d", "name": "n", "value": null}),
                "number, string or boolean",
            ),
            (
                "themes",
                json!({"method": "setParam", "id": "d", "name": "n", "value": {"a": 1}}),
                "number, string or boolean",
            ),
            ("themes", json!({"method": "apply"}), "id"),
            ("themes", json!({"method": "setCss"}), "css"),
            ("themes", json!({"method": "boom"}), "unknown themes method"),
            (
                "fonts",
                json!({"method": "set", "fonts": "A"}),
                "fonts must be an object",
            ),
            (
                "files",
                json!({"method": "saveAs", "suggested": "a", "data": {"$bytes_base64": 1}}),
                "data must be a string or",
            ),
            (
                "files",
                json!({"method": "saveAs", "suggested": "a", "data": {"$bytes_base64": "AAE=", "extra": 1}}),
                "data must be a string or",
            ),
        ] {
            let error = build_op(tool, &args(value.clone())).unwrap_err();
            assert!(error.contains(needle), "{tool} {value}: {error}");
        }
    }

    #[test]
    fn native_bridge_log_phoenix_fetch_and_eval_map_their_arguments() {
        assert_eq!(
            call(
                "native",
                json!({"method": "load", "url": "https://x/y.so", "sha256": "ab".repeat(32)})
            ),
            (
                "native.load".into(),
                vec![json!("https://x/y.so"), json!("ab".repeat(32))]
            )
        );
        assert_eq!(
            call(
                "native",
                json!({"method": "call", "library": 7, "name": "f"})
            ),
            ("native.call".into(), vec![json!(7), json!("f")])
        );
        assert_eq!(
            call(
                "native",
                json!({"method": "call", "library": 7, "name": "f", "arg": "{}"})
            ),
            (
                "native.call".into(),
                vec![json!(7), json!("f"), json!("{}")]
            )
        );

        assert_eq!(
            call(
                "bridge",
                json!({"method": "invoke", "moduleId": 1, "methodId": 2})
            ),
            ("bridge.invoke".into(), vec![json!(1), json!(2)])
        );
        assert_eq!(
            call(
                "bridge",
                json!({"method": "invoke", "moduleId": 1, "methodId": 2, "args": {"a": 1}})
            ),
            (
                "bridge.invoke".into(),
                vec![json!(1), json!(2), json!({"a": 1})]
            )
        );
        assert_eq!(
            call(
                "bridge",
                json!({"method": "invoke", "moduleId": 1, "methodId": 2, "body": "raw"})
            ),
            (
                "bridge.invoke".into(),
                vec![json!(1), json!(2), json!({}), json!("raw")]
            )
        );
        assert_eq!(
            call(
                "bridge",
                json!({"method": "invoke", "moduleId": 1, "methodId": 2, "args": {"a": 1}, "body": "raw"})
            ),
            (
                "bridge.invoke".into(),
                vec![json!(1), json!(2), json!({"a": 1}), json!("raw")]
            )
        );

        for (tool, value, needle) in [
            (
                "native",
                json!({"method": "load", "url": "https://x/y", "sha256": "abc"}),
                "64 hex digits",
            ),
            (
                "native",
                json!({"method": "load", "url": "https://x/y", "sha256": "zz".repeat(32)}),
                "64 hex digits",
            ),
            (
                "native",
                json!({"method": "call", "library": 1, "name": "f", "arg": 1}),
                "arg must be a string",
            ),
            (
                "bridge",
                json!({"method": "invoke", "moduleId": 1, "methodId": 2, "args": "x"}),
                "args must be an object",
            ),
            (
                "bridge",
                json!({"method": "invoke", "moduleId": 1, "methodId": 2, "body": 1}),
                "body must be a string",
            ),
            ("bridge", json!({"method": "invoke"}), "moduleId"),
        ] {
            let error = build_op(tool, &args(value.clone())).unwrap_err();
            assert!(error.contains(needle), "{tool} {value}: {error}");
        }

        for name in ["debug", "info", "warn", "error"] {
            assert_eq!(
                call("log", json!({"method": name, "args": ["a", 1, null]})),
                (
                    format!("log.{name}"),
                    vec![json!("a"), json!(1), Value::Null]
                )
            );
            assert_eq!(
                call("log", json!({"method": name})),
                (format!("log.{name}"), vec![])
            );
        }
        let error = build_op("log", &args(json!({"method": "info", "args": "x"}))).unwrap_err();
        assert!(error.contains("args must be an array"), "{error}");

        assert_eq!(
            call("phoenix", json!({"method": "platform"})),
            ("platform".into(), vec![])
        );
        assert_eq!(
            call("phoenix", json!({"method": "randomBytes", "length": "16"})),
            ("randomBytes".into(), vec![json!(16)])
        );
        assert_eq!(
            call("phoenix", json!({"method": "sleep", "ms": 0})),
            ("sleep".into(), vec![json!(0)])
        );

        for (value, needle) in [
            (
                json!({"method": "randomBytes", "length": 1.5}),
                "non-negative integer",
            ),
            (
                json!({"method": "randomBytes", "length": 65537}),
                "between 1 and 65536",
            ),
            (json!({"method": "sleep", "ms": -1}), "non-negative integer"),
            (json!({"method": "sleep", "ms": 3600001}), "at most 3600000"),
            (json!({"method": "nope"}), "unknown phoenix method"),
        ] {
            let error = build_op("phoenix", &args(value.clone())).unwrap_err();
            assert!(error.contains(needle), "{value}: {error}");
        }

        let fetched = spec(
            "fetch",
            json!({
                "url": "https://example.com",
                "init": {"method": "POST", "body_base64": "aGk="},
                "response": "base64"
            }),
        );
        assert_eq!(
            fetched.args,
            json!({
                "path": "fetch",
                "args": [
                    "https://example.com",
                    {"method": "POST", "body": {"$bytes_base64": "aGk="}}
                ],
                "response": "base64"
            })
        );
        let fetched = spec("fetch", json!({"url": "https://example.com"}));
        assert_eq!(
            fetched.args,
            json!({"path": "fetch", "args": ["https://example.com"]})
        );
    }
}
