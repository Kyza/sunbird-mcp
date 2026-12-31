//! Drives the loopback MCP server the way a client and the JS plugin do, without Sunbird.

use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use sunbird_mcp::{
    auth::{self, KeyVerifier},
    chain::OpResult,
    native::{self, SunbirdApi},
    server::{self, AppState},
};

const API_KEY: &str = "sbmcp_good_key";

async fn body_json(response: reqwest::Response) -> Value {
    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_string();
    let text = response.text().await.expect("response text");
    if content_type.contains("text/event-stream") {
        text.lines()
            .filter_map(|line| line.strip_prefix("data: "))
            .next_back()
            .and_then(|data| serde_json::from_str(data).ok())
            .unwrap_or_else(|| panic!("no JSON in SSE body: {text}"))
    } else {
        serde_json::from_str(&text).unwrap_or_else(|_| panic!("not JSON: {text}"))
    }
}

async fn mcp_session(client: &reqwest::Client, base: &str) -> (String, String) {
    let response = client
        .post(format!("{base}/mcp"))
        .header("accept", "application/json, text/event-stream")
        .header("authorization", format!("Bearer {API_KEY}"))
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "acceptance-test", "version": "1.0.0"}
            }
        }))
        .send()
        .await
        .expect("initialize");
    assert_eq!(response.status(), reqwest::StatusCode::OK);
    let session = response
        .headers()
        .get("mcp-session-id")
        .expect("session id")
        .to_str()
        .unwrap()
        .to_string();
    let initialized = body_json(response).await;
    assert_eq!(initialized["result"]["serverInfo"]["name"], "sunbird-mcp");
    let version = initialized["result"]["protocolVersion"]
        .as_str()
        .expect("protocol version")
        .to_string();

    let response = client
        .post(format!("{base}/mcp"))
        .header("accept", "application/json, text/event-stream")
        .header("authorization", format!("Bearer {API_KEY}"))
        .header("mcp-session-id", &session)
        .header("mcp-protocol-version", &version)
        .json(&json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
        .send()
        .await
        .expect("initialized notification");
    assert!(response.status().is_success());
    (session, version)
}

async fn mcp_call(
    client: &reqwest::Client,
    base: &str,
    session: &str,
    version: &str,
    payload: Value,
) -> Value {
    let response = client
        .post(format!("{base}/mcp"))
        .header("accept", "application/json, text/event-stream")
        .header("content-type", "application/json")
        .header("authorization", format!("Bearer {API_KEY}"))
        .header("mcp-session-id", session)
        .header("mcp-protocol-version", version)
        .json(&payload)
        .send()
        .await
        .expect("MCP request");
    assert!(
        response.status().is_success(),
        "MCP status {}",
        response.status()
    );
    body_json(response).await
}

async fn list_names(
    client: &reqwest::Client,
    base: &str,
    session: &str,
    version: &str,
) -> Vec<String> {
    let listed = mcp_call(
        client,
        base,
        session,
        version,
        json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}),
    )
    .await;
    listed["result"]["tools"]
        .as_array()
        .expect("tools array")
        .iter()
        .map(|tool| tool["name"].as_str().unwrap().to_string())
        .collect()
}

async fn call(
    client: &reqwest::Client,
    base: &str,
    session: &str,
    version: &str,
    name: &str,
    arguments: Value,
) -> Value {
    mcp_call(
        client,
        base,
        session,
        version,
        json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        }),
    )
    .await
}

async fn start() -> (String, Arc<AppState>) {
    let state = Arc::new(AppState::new(
        0,
        vec![KeyVerifier {
            name: "test".into(),
            verifier: auth::sha512_hex(API_KEY),
        }],
    ));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let state_for_serve = state.clone();
    tokio::spawn(async move {
        let _ = server::serve(listener, state_for_serve).await;
    });
    (format!("http://127.0.0.1:{port}"), state)
}

#[tokio::test]
async fn the_server_requires_a_bearer_key_for_health_and_mcp() {
    let (base, _state) = start().await;
    let client = reqwest::Client::new();

    for request in [
        client.get(format!("{base}/health")),
        client
            .get(format!("{base}/health"))
            .header("authorization", "Bearer wrong"),
        client
            .post(format!("{base}/mcp"))
            .header("accept", "application/json, text/event-stream")
            .json(&json!({
                "jsonrpc": "2.0", "id": 1, "method": "initialize",
                "params": {"protocolVersion": "2025-03-26", "capabilities": {},
                           "clientInfo": {"name": "t", "version": "1"}}
            })),
    ] {
        let response = request.send().await.unwrap();
        assert_eq!(response.status(), reqwest::StatusCode::UNAUTHORIZED);
        assert_eq!(
            response
                .headers()
                .get("www-authenticate")
                .and_then(|value| value.to_str().ok()),
            Some("Bearer")
        );
        assert_eq!(
            response
                .headers()
                .get("content-type")
                .and_then(|value| value.to_str().ok()),
            Some("application/json")
        );
        assert_eq!(body_json(response).await, json!({"error": "unauthorized"}));
    }

    let health: Value = client
        .get(format!("{base}/health"))
        .header("authorization", format!("Bearer {API_KEY}"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(health["ok"], true);
    assert_eq!(health["keys"], 1);
    assert_eq!(health["tools"], 19);
}

#[tokio::test]
async fn tools_list_the_namespaces_and_a_call_relays_through_the_chain() {
    let (base, state) = start().await;
    let client = reqwest::Client::new();
    let (session, version) = mcp_session(&client, &base).await;

    assert_eq!(
        list_names(&client, &base, &session, &version).await,
        sunbird_mcp::tools::TOOL_NAMES
    );

    let chain = state.chain.clone();
    let plugin = tokio::spawn(async move {
        loop {
            if let Some(op) = chain.poll().await {
                assert_eq!(op.tool, "discord");
                assert_eq!(op.op, "call");
                assert_eq!(op.args["path"], "discord.get");
                assert_eq!(op.args["args"], json!(["/users/@me"]));
                chain
                    .complete(OpResult {
                        id: op.id,
                        ok: true,
                        value: Some(json!({"status": 200, "ok": true, "body": {"id": "7"}})),
                        error: None,
                    })
                    .await;
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    });

    let called = call(
        &client,
        &base,
        &session,
        &version,
        "discord",
        json!({"method": "get", "path": "/users/@me"}),
    )
    .await;
    plugin.await.unwrap();

    assert_eq!(called["result"]["isError"], false, "{called}");
    let text = called["result"]["content"][0]["text"].as_str().unwrap();
    let answer: Value = serde_json::from_str(text).expect("a JSON answer");
    assert_eq!(
        answer,
        json!({"status": 200, "ok": true, "body": {"id": "7"}})
    );
}

#[tokio::test]
async fn non_2xx_fetch_response_is_a_successful_tool_result() {
    let (base, state) = start().await;
    let client = reqwest::Client::new();
    let (session, version) = mcp_session(&client, &base).await;

    let chain = state.chain.clone();
    let plugin = tokio::spawn(async move {
        loop {
            if let Some(op) = chain.poll().await {
                assert_eq!(op.tool, "discord");
                assert_eq!(op.op, "call");
                assert_eq!(op.args["path"], "discord.get");
                assert_eq!(op.args["args"], json!(["/channels/1"]));
                chain
                    .complete(OpResult {
                        id: op.id,
                        ok: true,
                        value: Some(json!({
                            "status": 404,
                            "ok": false,
                            "body": {"code": 10003, "message": "Unknown Channel"}
                        })),
                        error: None,
                    })
                    .await;
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    });

    let called = call(
        &client,
        &base,
        &session,
        &version,
        "discord",
        json!({"method": "get", "path": "/channels/1"}),
    )
    .await;
    plugin.await.unwrap();

    assert_eq!(called["result"]["isError"], false, "{called}");
    let text = called["result"]["content"][0]["text"].as_str().unwrap();
    let answer: Value = serde_json::from_str(text).expect("a JSON answer");
    assert_eq!(
        answer,
        json!({
            "status": 404,
            "ok": false,
            "body": {"code": 10003, "message": "Unknown Channel"}
        })
    );
}

static CAPTURED_LOGS: std::sync::Mutex<Vec<(u32, String)>> = std::sync::Mutex::new(Vec::new());

unsafe extern "C" fn capture_log(_context: usize, level: u32, text: *const u8, len: usize) {
    let line = if text.is_null() || len == 0 {
        String::new()
    } else {
        String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(text, len) }).into_owned()
    };
    CAPTURED_LOGS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .push((level, line));
}

#[tokio::test]
async fn every_mcp_request_and_tool_call_is_logged_to_sunbird() {
    CAPTURED_LOGS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clear();
    let api = SunbirdApi {
        version: 1,
        context: 7,
        log: capture_log,
    };
    assert_eq!(
        native::sunbird_native_init(&api as *const SunbirdApi as *const std::ffi::c_void),
        0
    );

    let (base, state) = start().await;
    let client = reqwest::Client::new();

    // An unauthenticated HTTP request is logged as a 401.
    let _ = client.get(format!("{base}/health")).send().await.unwrap();

    let (session, version) = mcp_session(&client, &base).await;
    assert_eq!(
        list_names(&client, &base, &session, &version).await.len(),
        19
    );

    let chain = state.chain.clone();
    let plugin = tokio::spawn(async move {
        loop {
            if let Some(op) = chain.poll().await {
                chain
                    .complete(OpResult {
                        id: op.id,
                        ok: true,
                        value: Some(json!({"status": 200, "ok": true, "body": {"id": "7"}})),
                        error: None,
                    })
                    .await;
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    });
    let called = call(
        &client,
        &base,
        &session,
        &version,
        "discord",
        json!({"method": "get", "path": "/users/@me"}),
    )
    .await;
    plugin.await.unwrap();
    assert_eq!(called["result"]["isError"], false, "{called}");

    let lines: Vec<String> = CAPTURED_LOGS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .iter()
        .map(|(_, line)| line.clone())
        .collect();
    let joined = lines.join("\n");
    assert!(
        joined.contains("mcp http GET /health -> 401 unauthorized"),
        "{joined}"
    );
    assert!(joined.contains(r#"mcp http POST /mcp -> 200"#), "{joined}");
    assert!(joined.contains(r#"key="test""#), "{joined}");
    assert!(joined.contains("mcp tools/list -> 19 tools"), "{joined}");
    assert!(
        joined.contains(r#"mcp tools/call discord arguments={"method":"get","path":"/users/@me"}"#),
        "{joined}"
    );
    assert!(
        joined.contains(r#"mcp tools/call discord -> ok"#)
            && joined.contains(r#""body":{"id":"7"}"#),
        "{joined}"
    );
    native::sunbird_native_unload();
}

#[tokio::test]
async fn invalid_arguments_are_tool_errors_and_unknown_tools_are_jsonrpc_errors() {
    let (base, _state) = start().await;
    let client = reqwest::Client::new();
    let (session, version) = mcp_session(&client, &base).await;

    let bad = call(
        &client,
        &base,
        &session,
        &version,
        "discord",
        json!({"method": "get"}),
    )
    .await;
    assert_eq!(bad["result"]["isError"], true, "{bad}");
    assert!(bad["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("path"));

    let reserved = call(
        &client,
        &base,
        &session,
        &version,
        "secrets",
        json!({"method": "get", "name": "sunbird-mcp-key-x"}),
    )
    .await;
    assert_eq!(reserved["result"]["isError"], true, "{reserved}");
    assert!(reserved["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("reserved prefix"));

    let unknown = call(&client, &base, &session, &version, "nope", json!({})).await;
    assert!(unknown["error"]["message"]
        .as_str()
        .unwrap()
        .contains("unknown tool: nope"));
}

#[tokio::test]
async fn every_tool_method_relays_its_op_through_the_chain() {
    let (base, state) = start().await;
    let client = reqwest::Client::new();
    let (session, version) = mcp_session(&client, &base).await;

    let sha = "ab".repeat(32);
    let cases: Vec<(&str, Value, &str, Value, Option<&str>)> = vec![
        (
            "discord",
            json!({"method": "authorize", "options": {"clientId": "1", "redirectUri": "https://x"}}),
            "discord.authorize",
            json!([{"clientId": "1", "redirectUri": "https://x"}]),
            None,
        ),
        (
            "discord",
            json!({"method": "me"}),
            "discord.me",
            json!([]),
            None,
        ),
        (
            "discord",
            json!({"method": "voice", "action": "toggleMute"}),
            "discord.voice",
            json!(["toggleMute"]),
            None,
        ),
        (
            "discord",
            json!({"method": "request", "path": "/users/@me"}),
            "discord.request",
            json!(["/users/@me"]),
            None,
        ),
        (
            "discord",
            json!({"method": "get", "path": "/channels/1", "init": {"headers": {"A": "b"}}}),
            "discord.get",
            json!(["/channels/1", {"headers": {"A": "b"}}]),
            None,
        ),
        (
            "discord",
            json!({"method": "delete", "path": "/x", "response": "text"}),
            "discord.delete",
            json!(["/x"]),
            Some("text"),
        ),
        (
            "discord",
            json!({"method": "post", "path": "/c", "body": {"content": "hi"}}),
            "discord.post",
            json!(["/c", {"content": "hi"}]),
            None,
        ),
        (
            "discord",
            json!({"method": "put", "path": "/c", "init": {"method": "PUT", "body_base64": "aGk="}}),
            "discord.put",
            json!(["/c", null, {"method": "PUT", "body": {"$bytes_base64": "aGk="}}]),
            None,
        ),
        (
            "discord",
            json!({"method": "patch", "path": "/c", "body": "x", "init": {"headers": {"H": "1"}}}),
            "discord.patch",
            json!(["/c", "x", {"headers": {"H": "1"}}]),
            None,
        ),
        ("ui", json!({"method": "root"}), "ui.root", json!([]), None),
        (
            "ui",
            json!({"method": "node", "id": 7}),
            "ui.node",
            json!([7]),
            None,
        ),
        (
            "ui",
            json!({"method": "find", "match": {"kind": "text"}}),
            "ui.find",
            json!([{"kind": "text"}]),
            None,
        ),
        (
            "ui",
            json!({"method": "findDown", "root": 1, "match": "a", "maxDepth": 2}),
            "ui.findDown",
            json!([1, "a", 2]),
            None,
        ),
        (
            "ui",
            json!({"method": "dispatch", "node": 2, "event": "press", "payload": {"x": 1}}),
            "ui.dispatch",
            json!([2, "press", {"x": 1}]),
            None,
        ),
        (
            "ui",
            json!({"method": "patchProps", "match": "m", "patch": {"text": "x"}, "options": {"once": true}}),
            "ui.patchProps",
            json!(["m", {"text": "x"}, {"once": true}]),
            None,
        ),
        (
            "ui",
            json!({"method": "update", "node": 2, "props": {"text": "x"}}),
            "ui.update",
            json!([2, {"text": "x"}]),
            None,
        ),
        (
            "ui",
            json!({"method": "tree", "from": 1, "depth": 2}),
            "ui.tree",
            json!([1, 2]),
            None,
        ),
        (
            "messages",
            json!({"method": "addLocal", "channelId": "c", "content": "hi", "options": {"author": "A"}}),
            "messages.addLocal",
            json!(["c", "hi", {"author": "A"}]),
            None,
        ),
        (
            "messages",
            json!({"method": "updateLocal", "message": {"id": "m", "channel_id": "c"}}),
            "messages.updateLocal",
            json!([{"id": "m", "channel_id": "c"}]),
            None,
        ),
        (
            "messages",
            json!({"method": "deleteLocal", "channelId": "c", "id": "m"}),
            "messages.deleteLocal",
            json!(["c", "m"]),
            None,
        ),
        (
            "gateway",
            json!({"method": "dispatch", "sig": "ready", "payload": {"v": 1}}),
            "dispatch",
            json!(["ready", {"v": 1}]),
            None,
        ),
        (
            "gateway",
            json!({"method": "enqueue", "sig": "ready", "payload": {}}),
            "enqueue",
            json!(["ready", {}]),
            None,
        ),
        (
            "commands",
            json!({"method": "list"}),
            "commands.list",
            json!([]),
            None,
        ),
        (
            "settings",
            json!({"method": "requestRestart"}),
            "settings.requestRestart",
            json!([]),
            None,
        ),
        (
            "settings",
            json!({"method": "cancelRestart"}),
            "settings.cancelRestart",
            json!([]),
            None,
        ),
        (
            "storage",
            json!({"method": "get", "key": "k"}),
            "storage.get",
            json!(["k"]),
            None,
        ),
        (
            "storage",
            json!({"method": "set", "key": "k", "value": {"a": 1}}),
            "storage.set",
            json!(["k", {"a": 1}]),
            None,
        ),
        (
            "storage",
            json!({"method": "delete", "key": "k"}),
            "storage.delete",
            json!(["k"]),
            None,
        ),
        (
            "storage",
            json!({"method": "keys"}),
            "storage.keys",
            json!([]),
            None,
        ),
        (
            "secrets",
            json!({"method": "get", "name": "n"}),
            "secrets.get",
            json!(["n"]),
            None,
        ),
        (
            "secrets",
            json!({"method": "set", "name": "n", "value": "v"}),
            "secrets.set",
            json!(["n", "v"]),
            None,
        ),
        (
            "secrets",
            json!({"method": "delete", "name": "n"}),
            "secrets.delete",
            json!(["n"]),
            None,
        ),
        (
            "stores",
            json!({"method": "sql", "query": "select ?", "args": ["a", 1]}),
            "stores.sql",
            json!(["select ?", "a", 1]),
            None,
        ),
        (
            "themes",
            json!({"method": "supported"}),
            "themes.supported",
            json!([]),
            None,
        ),
        (
            "themes",
            json!({"method": "list"}),
            "themes.list",
            json!([]),
            None,
        ),
        (
            "themes",
            json!({"method": "apply", "id": "dark"}),
            "themes.apply",
            json!(["dark"]),
            None,
        ),
        (
            "themes",
            json!({"method": "setCss", "css": "a{}"}),
            "themes.setCss",
            json!(["a{}"]),
            None,
        ),
        (
            "themes",
            json!({"method": "reload"}),
            "themes.reload",
            json!([]),
            None,
        ),
        (
            "themes",
            json!({"method": "quickCss"}),
            "themes.quickCss",
            json!([]),
            None,
        ),
        (
            "themes",
            json!({"method": "clear"}),
            "themes.clear",
            json!([]),
            None,
        ),
        (
            "themes",
            json!({"method": "openThemesDir"}),
            "themes.openThemesDir",
            json!([]),
            None,
        ),
        (
            "themes",
            json!({"method": "params", "id": "dark"}),
            "themes.params",
            json!(["dark"]),
            None,
        ),
        (
            "themes",
            json!({"method": "setParam", "id": "dark", "name": "accent", "value": "#fff"}),
            "themes.setParam",
            json!(["dark", "accent", "#fff"]),
            None,
        ),
        (
            "spotify",
            json!({"method": "keepPlayingInVoice"}),
            "spotify.keepPlayingInVoice",
            json!([]),
            None,
        ),
        (
            "spotify",
            json!({"method": "keepActivityWhenIdle"}),
            "spotify.keepActivityWhenIdle",
            json!([]),
            None,
        ),
        (
            "spotify",
            json!({"method": "freeListenAlong"}),
            "spotify.freeListenAlong",
            json!([]),
            None,
        ),
        (
            "fonts",
            json!({"method": "supported"}),
            "fonts.supported",
            json!([]),
            None,
        ),
        (
            "fonts",
            json!({"method": "list"}),
            "fonts.list",
            json!([]),
            None,
        ),
        (
            "fonts",
            json!({"method": "set", "fonts": {"main": "A"}}),
            "fonts.set",
            json!([{"main": "A"}]),
            None,
        ),
        (
            "fonts",
            json!({"method": "clear"}),
            "fonts.clear",
            json!([]),
            None,
        ),
        (
            "files",
            json!({"method": "saveAs", "suggested": "a.txt", "data": "hi"}),
            "files.saveAs",
            json!(["a.txt", "hi"]),
            None,
        ),
        (
            "files",
            json!({"method": "saveAs", "suggested": "a.bin", "data": {"$bytes_base64": "AAE="}}),
            "files.saveAs",
            json!(["a.bin", {"$bytes_base64": "AAE="}]),
            None,
        ),
        (
            "native",
            json!({"method": "load", "url": "https://x/y.so", "sha256": sha}),
            "native.load",
            json!(["https://x/y.so", sha]),
            None,
        ),
        (
            "native",
            json!({"method": "call", "library": 7, "name": "f", "arg": "{}"}),
            "native.call",
            json!([7, "f", "{}"]),
            None,
        ),
        (
            "bridge",
            json!({"method": "invoke", "moduleId": 1, "methodId": 2, "args": {"a": 1}, "body": "raw"}),
            "bridge.invoke",
            json!([1, 2, {"a": 1}, "raw"]),
            None,
        ),
        (
            "log",
            json!({"method": "debug", "args": ["a", 1]}),
            "log.debug",
            json!(["a", 1]),
            None,
        ),
        (
            "log",
            json!({"method": "info", "args": ["a", 1]}),
            "log.info",
            json!(["a", 1]),
            None,
        ),
        (
            "log",
            json!({"method": "warn", "args": ["a", 1]}),
            "log.warn",
            json!(["a", 1]),
            None,
        ),
        (
            "log",
            json!({"method": "error", "args": ["a", 1]}),
            "log.error",
            json!(["a", 1]),
            None,
        ),
        (
            "phoenix",
            json!({"method": "platform"}),
            "platform",
            json!([]),
            None,
        ),
        (
            "phoenix",
            json!({"method": "here"}),
            "here",
            json!([]),
            None,
        ),
        (
            "phoenix",
            json!({"method": "randomBytes", "length": 8}),
            "randomBytes",
            json!([8]),
            None,
        ),
        (
            "phoenix",
            json!({"method": "sleep", "ms": 5}),
            "sleep",
            json!([5]),
            None,
        ),
        (
            "fetch",
            json!({"url": "https://example.com", "init": {"method": "POST", "body": "x"}, "response": "base64"}),
            "fetch",
            json!(["https://example.com", {"method": "POST", "body": "x"}]),
            Some("base64"),
        ),
    ];

    for (tool, arguments, expected_path, expected_args, expected_response) in cases {
        let chain = state.chain.clone();
        let tool_name = tool.to_string();
        let path = expected_path.to_string();
        let args = expected_args.clone();
        let response = expected_response.map(str::to_string);
        let plugin = tokio::spawn(async move {
            loop {
                if let Some(op) = chain.poll().await {
                    assert_eq!(op.tool, tool_name, "{tool_name} {path}");
                    assert_eq!(op.op, "call", "{tool_name} {path}");
                    assert_eq!(op.args["path"], path, "{tool_name} {path}");
                    assert_eq!(op.args["args"], args, "{tool_name} {path}");
                    match response {
                        Some(mode) => assert_eq!(op.args["response"], mode, "{tool_name} {path}"),
                        None => assert!(op.args.get("response").is_none(), "{tool_name} {path}"),
                    }
                    chain
                        .complete(OpResult {
                            id: op.id,
                            ok: true,
                            value: Some(json!({"relayed": path})),
                            error: None,
                        })
                        .await;
                    break;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        });

        let called = call(&client, &base, &session, &version, tool, arguments).await;
        plugin.await.unwrap();
        assert_eq!(called["result"]["isError"], false, "{tool} {called}");
        let text = called["result"]["content"][0]["text"].as_str().unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(text).unwrap(),
            json!({"relayed": expected_path}),
            "{tool} {expected_path}"
        );
    }

    let chain = state.chain.clone();
    let plugin = tokio::spawn(async move {
        loop {
            if let Some(op) = chain.poll().await {
                assert_eq!(op.tool, "eval");
                assert_eq!(op.op, "eval");
                assert_eq!(op.args, json!({"code": "1 + 1"}));
                chain
                    .complete(OpResult {
                        id: op.id,
                        ok: true,
                        value: Some(json!(2)),
                        error: None,
                    })
                    .await;
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    });
    let called = call(
        &client,
        &base,
        &session,
        &version,
        "eval",
        json!({"code": "1 + 1"}),
    )
    .await;
    plugin.await.unwrap();
    assert_eq!(called["result"]["isError"], false, "{called}");
    assert_eq!(called["result"]["content"][0]["text"], "2");
}
