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
    secret::{ct_eq, load_or_create, Secret},
    tools::{self, OpSpec},
    ui,
};

pub struct Bridge {
    pub secret: String,
    pub config_dir: PathBuf,
    pub chain: Chain,
    enabled: RwLock<BTreeSet<String>>,
    last_seen: RwLock<Option<Instant>>,
}

impl Bridge {
    fn new(secret: String, config_dir: PathBuf) -> Self {
        Self {
            secret,
            config_dir,
            chain: Chain::default(),
            enabled: RwLock::new(BTreeSet::new()),
            last_seen: RwLock::new(None),
        }
    }

    /// The newest report wins, including an empty one (fail closed).
    fn set_tools(&self, names: impl IntoIterator<Item = String>) {
        *self.enabled.write().unwrap() = names.into_iter().collect();
    }

    fn enabled(&self) -> BTreeSet<String> {
        self.enabled.read().unwrap().clone()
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
        .route("/tools", post(report_tools))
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
    tools: Option<String>,
}

async fn next(
    State(state): State<Arc<Bridge>>,
    headers: HeaderMap,
    Query(query): Query<NextQuery>,
) -> Response {
    if !authorized(&state, &headers) {
        return unauthorized();
    }
    if let Some(reported) = query.tools.as_deref() {
        state.set_tools(
            reported
                .split(',')
                .filter(|name| !name.is_empty())
                .map(str::to_string),
        );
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
struct ToolsBody {
    tools: Vec<String>,
}

async fn report_tools(
    State(state): State<Arc<Bridge>>,
    headers: HeaderMap,
    Json(body): Json<ToolsBody>,
) -> Response {
    if !authorized(&state, &headers) {
        return unauthorized();
    }
    state.set_tools(body.tools);
    state.saw_plugin();
    Json(json!({})).into_response()
}

async fn health(State(state): State<Arc<Bridge>>, headers: HeaderMap) -> Response {
    if !authorized(&state, &headers) {
        return unauthorized();
    }
    Json(json!({
        "plugin": state.plugin_alive(),
        "tools": state.enabled().into_iter().collect::<Vec<_>>(),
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
            &self.state.enabled(),
        )))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<rmcp::model::CallToolResponse, ErrorData> {
        let tool = request.name.as_ref();
        if !tools::ALL.contains(&tool) {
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

async fn run_tool(state: &Bridge, tool: &str, args: Map<String, Value>) -> Result<String, String> {
    match tools::build_op(tool, &args)? {
        OpSpec::Ui => {
            let entry = ui::entry(&state.config_dir, tool)?;
            let value = state.chain.call(tool, &entry.op, entry.args).await?;
            Ok(render(value))
        }
        OpSpec::Chain { op, args } => {
            let value = state.chain.call(tool, op, args).await?;
            if op == "http" {
                http_result(value)
            } else {
                Ok(render(value))
            }
        }
    }
}

fn render(value: Value) -> String {
    match value {
        Value::String(text) => text,
        other => other.to_string(),
    }
}

/// Pass Discord's body through; on non-2xx make the body the error the model reads.
fn http_result(value: Value) -> Result<String, String> {
    let status = value.get("status").and_then(Value::as_u64).unwrap_or(0);
    let body = match value.get("body") {
        Some(Value::String(text)) => text.clone(),
        Some(other) => other.to_string(),
        None => String::new(),
    };
    if (200..300).contains(&status) {
        Ok(if body.is_empty() {
            format!("HTTP {status}")
        } else {
            body
        })
    } else if body.is_empty() {
        Err(format!("Discord returned HTTP {status}"))
    } else {
        Err(body)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_2xx_body_is_passed_through() {
        assert_eq!(
            http_result(json!({"status": 200, "body": "{\"ok\":true}"})),
            Ok("{\"ok\":true}".into())
        );
    }

    #[test]
    fn an_empty_2xx_still_names_the_status() {
        assert_eq!(
            http_result(json!({"status": 204, "body": ""})),
            Ok("HTTP 204".into())
        );
    }

    #[test]
    fn a_429_body_is_the_error_the_model_reads() {
        let body = r#"{"message":"You are being rate limited.","retry_after":2.5,"global":false}"#;
        assert_eq!(
            http_result(json!({"status": 429, "body": body})),
            Err(body.into())
        );
    }

    #[test]
    fn an_empty_error_still_names_the_status() {
        assert_eq!(
            http_result(json!({"status": 500})),
            Err("Discord returned HTTP 500".into())
        );
    }
}
