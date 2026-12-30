//! Drives the loopback MCP server the way a client and the JS plugin do, without Sunbird.

use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use sunbird_mcp::{
    auth::{self, KeyVerifier},
    chain::OpResult,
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
            verifier: auth::sha256_hex(API_KEY),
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

    let unknown = call(&client, &base, &session, &version, "nope", json!({})).await;
    assert!(unknown["error"]["message"]
        .as_str()
        .unwrap()
        .contains("unknown tool: nope"));
}
