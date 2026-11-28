use std::time::Duration;

use serde_json::{json, Value};

const DISCORD_BODY: &str = r#"[{"id":"42","channel_id":"123","content":"hello from fake discord","timestamp":"2026-11-28T10:00:00.000000+00:00","edited_timestamp":null,"author":{"id":"7","username":"tester","global_name":"Sunbird MCP","collectibles":{"nameplate":{"sku_id":"1"}},"analytics_id":"x"},"attachments":[],"reactions":[],"collectibles":{"nameplate":{"sku_id":"1"}},"analytics_id":"y"}]"#;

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

async fn report_switches(client: &reqwest::Client, base: &str, secret: &str, switches: &[&str]) {
    let response = client
        .post(format!("{base}/switches"))
        .header("x-bridge-secret", secret)
        .json(&json!({"switches": switches}))
        .send()
        .await
        .expect("switches report");
    assert_eq!(response.status(), reqwest::StatusCode::OK);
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

async fn fake_plugin(base: String, secret: String) {
    let client = reqwest::Client::new();
    loop {
        let response = client
            .get(format!("{base}/next?wait=5"))
            .header("x-bridge-secret", &secret)
            .send()
            .await;
        let Ok(response) = response else {
            tokio::time::sleep(Duration::from_millis(20)).await;
            continue;
        };
        if response.status() != reqwest::StatusCode::OK {
            tokio::time::sleep(Duration::from_millis(20)).await;
            continue;
        }
        let op: Value = response.json().await.expect("op body");
        assert!(
            op["switch"].is_string(),
            "every Op carries its switch: {op}"
        );
        let result = json!({
            "id": op["id"],
            "ok": true,
            "value": {"status": 200, "body": DISCORD_BODY},
        });
        let _ = client
            .post(format!("{base}/result"))
            .header("x-bridge-secret", &secret)
            .json(&result)
            .send()
            .await;
    }
}

#[tokio::test]
async fn bridge_accepts_mcp_and_relays_a_tool_call_through_the_chain() {
    let dir = tempfile::tempdir().unwrap();
    let (addr, secret) = sunbird_mcp::server::start(0, dir.path().to_path_buf())
        .await
        .expect("server starts");
    let base = format!("http://{addr}");
    let client = reqwest::Client::new();

    // Plugin endpoints refuse a missing or wrong secret.
    for request in [
        client.get(format!("{base}/health")),
        client
            .get(format!("{base}/next?wait=0"))
            .header("x-bridge-secret", "wrong"),
        client
            .post(format!("{base}/switches"))
            .header("x-bridge-secret", "wrong")
            .json(&json!({"switches": []})),
    ] {
        assert_eq!(
            request.send().await.unwrap().status(),
            reqwest::StatusCode::UNAUTHORIZED
        );
    }

    let (session, version) = mcp_session(&client, &base).await;

    // Fail closed: no switch reported yet, so no Tools are listed.
    assert!(list_names(&client, &base, &session, &version)
        .await
        .is_empty());

    // One switch on lists exactly the Tools it covers.
    report_switches(&client, &base, &secret.value, &["react"]).await;
    assert_eq!(
        list_names(&client, &base, &session, &version).await,
        ["discord_react", "discord_mark_read"]
    );

    let health: Value = client
        .get(format!("{base}/health"))
        .header("x-bridge-secret", &secret.value)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(health["plugin"], true);
    assert_eq!(health["switches"], json!(["react"]));

    // A Tool whose switch is off answers PROTOCOL's refusal, with no code.
    let off = call(
        &client,
        &base,
        &session,
        &version,
        "discord_get_messages",
        json!({"channel_id": "123"}),
    )
    .await;
    assert_eq!(off["result"]["isError"], true, "{off}");
    assert_eq!(
        off["result"]["content"][0]["text"],
        r#"{"error":"tool discord_get_messages is switched off in the Sunbird plugin settings (switch: read_messages)"}"#
    );

    report_switches(&client, &base, &secret.value, &sunbird_mcp::tools::SWITCHES).await;
    assert_eq!(
        list_names(&client, &base, &session, &version).await.len(),
        sunbird_mcp::tools::MAP.len()
    );

    let plugin = tokio::spawn(fake_plugin(base.clone(), secret.value.clone()));

    let called = call(
        &client,
        &base,
        &session,
        &version,
        "discord_get_messages",
        json!({"channel_id": "123", "limit": 10}),
    )
    .await;
    plugin.abort();

    assert_eq!(called["result"]["isError"], false, "{called}");
    let text = called["result"]["content"][0]["text"].as_str().unwrap();
    let answer: Value = serde_json::from_str(text).expect("a JSON answer");
    assert_eq!(
        answer,
        json!({
            "rows": [{
                "id": "42",
                "author": {"id": "7", "username": "tester", "global_name": "Sunbird MCP"},
                "content": "hello from fake discord",
                "timestamp": "2026-11-28T10:00:00.000000+00:00",
                "edited_timestamp": null,
                "reply_to": null,
                "attachments": [],
                "reactions": [],
            }],
            "more": null,
        })
    );
}

#[tokio::test]
async fn a_ui_tool_without_a_ui_map_entry_says_so() {
    let dir = tempfile::tempdir().unwrap();
    let (addr, secret) = sunbird_mcp::server::start(0, dir.path().to_path_buf())
        .await
        .expect("server starts");
    let base = format!("http://{addr}");
    let client = reqwest::Client::new();
    report_switches(&client, &base, &secret.value, &sunbird_mcp::tools::SWITCHES).await;
    let (session, version) = mcp_session(&client, &base).await;

    let called = call(
        &client,
        &base,
        &session,
        &version,
        "discord_set_presence",
        json!({}),
    )
    .await;

    assert_eq!(called["result"]["isError"], true, "{called}");
    assert_eq!(
        called["result"]["content"][0]["text"],
        r#"{"error": "no UI map entry for discord_set_presence; run the probe and fill ui.json"}"#
    );
}
