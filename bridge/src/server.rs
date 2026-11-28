use std::{
    collections::BTreeSet,
    io,
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, RwLock},
    time::{Duration, Instant},
};

use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use rmcp::{
    model::{
        CallToolRequestParams, CallToolResult, ContentBlock, Implementation, ListToolsResult,
        PaginatedRequestParams, ServerCapabilities, ServerConfig,
    },
    service::{RequestContext, RoleServer},
    transport::streamable_http_server::{
        session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
    },
    ErrorData, ServerHandler,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::{
    chain::{Chain, OpResult},
    project,
    secret::{ct_eq, load_or_create, Secret},
    tools::{self, OpSpec},
    ui,
};

pub struct Bridge {
    pub secret: String,
    pub config_dir: PathBuf,
    pub chain: Chain,
    switches: RwLock<BTreeSet<String>>,
    last_seen: RwLock<Option<Instant>>,
}

impl Bridge {
    fn new(secret: String, config_dir: PathBuf) -> Self {
        Self {
            secret,
            config_dir,
            chain: Chain::default(),
            switches: RwLock::new(BTreeSet::new()),
            last_seen: RwLock::new(None),
        }
    }

    /// The newest report wins, including an empty one (fail closed).
    fn set_switches(&self, names: impl IntoIterator<Item = String>) {
        *self.switches.write().unwrap() = names.into_iter().collect();
    }

    fn switches(&self) -> BTreeSet<String> {
        self.switches.read().unwrap().clone()
    }

    fn saw_plugin(&self) {
        *self.last_seen.write().unwrap() = Some(Instant::now());
    }

    fn plugin_alive(&self) -> bool {
        self.last_seen
            .read()
            .unwrap()
            .is_some_and(|seen| seen.elapsed() < Duration::from_secs(20))
    }
}

/// Bind loopback, load or create the secret, and serve until the process ends.
pub async fn start(port: u16, config_dir: PathBuf) -> io::Result<(SocketAddr, Secret)> {
    let secret = load_or_create(&config_dir)?;
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await?;
    let addr = listener.local_addr()?;
    let state = Arc::new(Bridge::new(secret.value.clone(), config_dir));
    tokio::spawn(async move {
        let _ = axum::serve(listener, router(state)).await;
    });
    Ok((addr, secret))
}

fn router(state: Arc<Bridge>) -> Router {
    let mcp = StreamableHttpService::new(
        {
            let state = state.clone();
            move || {
                Ok(Handler {
                    state: state.clone(),
                })
            }
        },
        Arc::new(LocalSessionManager::default()),
        StreamableHttpServerConfig::default()
            .with_json_response(true)
            .with_sse_keep_alive(None),
    );

    Router::new()
        .route("/next", get(next))
        .route("/result", post(result))
        .route("/switches", post(report_switches))
        .route("/health", get(health))
        .nest_service("/mcp", mcp)
        .with_state(state)
}

fn authorized(state: &Bridge, headers: &HeaderMap) -> bool {
    headers
        .get("x-bridge-secret")
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| ct_eq(value, &state.secret))
}

fn unauthorized() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({"error": "unauthorized"})),
    )
        .into_response()
}

#[derive(Deserialize)]
struct NextQuery {
    wait: Option<u64>,
    switches: Option<String>,
}

fn csv(reported: &str) -> Vec<String> {
    reported
        .split(',')
        .filter(|name| !name.is_empty())
        .map(str::to_string)
        .collect()
}

async fn next(
    State(state): State<Arc<Bridge>>,
    headers: HeaderMap,
    Query(query): Query<NextQuery>,
) -> Response {
    if !authorized(&state, &headers) {
        return unauthorized();
    }
    if let Some(reported) = query.switches.as_deref() {
        state.set_switches(csv(reported));
    }
    state.saw_plugin();
    let wait = query.wait.unwrap_or(10).min(10);
    match state.chain.next(Duration::from_secs(wait)).await {
        Some(op) => Json(op).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}

async fn result(
    State(state): State<Arc<Bridge>>,
    headers: HeaderMap,
    Json(body): Json<OpResult>,
) -> Response {
    if !authorized(&state, &headers) {
        return unauthorized();
    }
    state.chain.complete(body).await;
    Json(json!({})).into_response()
}

#[derive(Deserialize)]
struct SwitchesBody {
    switches: Vec<String>,
}

async fn report_switches(
    State(state): State<Arc<Bridge>>,
    headers: HeaderMap,
    Json(body): Json<SwitchesBody>,
) -> Response {
    if !authorized(&state, &headers) {
        return unauthorized();
    }
    state.set_switches(body.switches);
    state.saw_plugin();
    Json(json!({})).into_response()
}

async fn health(State(state): State<Arc<Bridge>>, headers: HeaderMap) -> Response {
    if !authorized(&state, &headers) {
        return unauthorized();
    }
    Json(json!({
        "plugin": state.plugin_alive(),
        "switches": state.switches().into_iter().collect::<Vec<_>>(),
    }))
    .into_response()
}

#[derive(Clone)]
struct Handler {
    state: Arc<Bridge>,
}

impl ServerHandler for Handler {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("sunbird-mcp", env!("CARGO_PKG_VERSION")))
            .with_instructions(
                "Discord control through the Sunbird plugin. Only Tools whose switch is enabled in the plugin are listed.",
            )
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult::with_all_items(tools::visible(
            &self.state.switches(),
        )))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<rmcp::model::CallToolResponse, ErrorData> {
        let tool = request.name.as_ref();
        if tools::switch_of(tool).is_none() {
            return Err(ErrorData::invalid_params(
                format!("unknown tool: {tool}"),
                None,
            ));
        }
        let args = request.arguments.unwrap_or_default();
        match run_tool(&self.state, tool, args).await {
            Ok(text) => Ok(CallToolResult::success(vec![ContentBlock::text(text)]).into()),
            Err(text) => Ok(CallToolResult::error(vec![ContentBlock::text(text)]).into()),
        }
    }
}

fn switched_off(tool: &str, switch: &str) -> String {
    json!({
        "error": format!(
            "tool {tool} is switched off in the Sunbird plugin settings (switch: {switch})"
        ),
    })
    .to_string()
}

async fn run_tool(state: &Bridge, tool: &str, args: Map<String, Value>) -> Result<String, String> {
    let switch = tools::switch_of(tool).ok_or_else(|| format!("unknown tool: {tool}"))?;
    // The plugin refuses too; this keeps the answer honest when the tool list is stale.
    if !state.switches().contains(switch) {
        return Err(switched_off(tool, switch));
    }
    match tools::build_op(tool, &args)? {
        OpSpec::Ui => {
            let entry = ui::entry(&state.config_dir, tool)?;
            let value = state
                .chain
                .call(tool, switch, &entry.op, entry.args)
                .await?;
            Ok(render(value))
        }
        OpSpec::Chain { op, args: op_args } => {
            let value = state.chain.call(tool, switch, op, op_args).await?;
            if op == "http" {
                http_answer(state, tool, switch, &args, value).await
            } else {
                Ok(render(value))
            }
        }
    }
}

async fn http_answer(
    state: &Bridge,
    tool: &str,
    switch: &str,
    args: &Map<String, Value>,
    value: Value,
) -> Result<String, String> {
    let status = value.get("status").and_then(Value::as_u64).unwrap_or(0);
    let body = project::body(&value);
    if !(200..300).contains(&status) {
        return Err(project::error(status, &body).to_string());
    }
    let member = if tool == "discord_get_user" {
        member(state, tool, switch, args).await
    } else {
        Value::Null
    };
    Ok(detail(tool, args, &body, member).to_string())
}

/// ADR 0008: the member object only when `guild_id` was given, and a failure is `null`.
async fn member(state: &Bridge, tool: &str, switch: &str, args: &Map<String, Value>) -> Value {
    let (Some(guild_id), Some(user_id)) = (
        args.get("guild_id").and_then(Value::as_str),
        args.get("user_id").and_then(Value::as_str),
    ) else {
        return Value::Null;
    };
    let op = json!({"method": "GET", "path": tools::member_path(guild_id, user_id)});
    match state.chain.call(tool, switch, "http", op).await {
        Ok(value)
            if value
                .get("status")
                .and_then(Value::as_u64)
                .is_some_and(|s| (200..300).contains(&s)) =>
        {
            project::body(&value)
        }
        _ => Value::Null,
    }
}

fn detail(tool: &str, args: &Map<String, Value>, body: &Value, member: Value) -> Value {
    let answer = project::answer(tool, args, body);
    if tool == "discord_get_user" {
        json!({"user": answer, "member": member})
    } else {
        answer
    }
}

fn render(value: Value) -> String {
    match value {
        Value::String(text) => text,
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn args(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    #[test]
    fn a_switched_off_tool_says_which_switch() {
        assert_eq!(
            switched_off("discord_send_message", "send"),
            r#"{"error":"tool discord_send_message is switched off in the Sunbird plugin settings (switch: send)"}"#
        );
    }

    #[test]
    fn get_user_wraps_the_user_and_keeps_the_member_null_without_one() {
        let user = json!({"id": "7", "username": "tester", "collectibles": {"nameplate": {}}});
        let answer = detail(
            "discord_get_user",
            &args(json!({"user_id": "7"})),
            &user,
            Value::Null,
        );
        assert_eq!(answer, json!({"user": user, "member": null}));
    }

    #[test]
    fn a_forbidden_member_leaves_the_user_answer_intact() {
        let user = json!({"id": "7"});
        let answer = detail(
            "discord_get_user",
            &args(json!({"user_id": "7", "guild_id": "g1"})),
            &user,
            Value::Null,
        );
        assert_eq!(answer, json!({"user": {"id": "7"}, "member": null}));
    }

    #[test]
    fn detail_guilds_and_channels_are_not_wrapped() {
        let guild = json!({"id": "g1", "approximate_member_count": 90});
        assert_eq!(
            detail(
                "discord_get_guild",
                &args(json!({"guild_id": "g1"})),
                &guild,
                Value::Null
            ),
            guild
        );
    }
}
