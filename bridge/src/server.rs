//! The loopback MCP server.
//!
//! Every `/mcp` and `/health` request must carry `Authorization: Bearer <api-key>`; the API key
//! is verified against the SHA-512 verifiers the plugin registered, and no raw key ever reaches
//! this process.

use std::{
    io,
    sync::{Arc, PoisonError, RwLock},
    time::Instant,
};

use axum::{
    extract::{Request, State},
    http::{header, HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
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

use crate::{
    auth::{self, KeyVerifier},
    chain::Chain,
    native, tools,
};

/// State shared by the MCP service, the auth middleware and the native exports.
pub struct AppState {
    pub keys: RwLock<Vec<KeyVerifier>>,
    pub chain: Arc<Chain>,
    pub port: u16,
}

impl AppState {
    pub fn new(port: u16, keys: Vec<KeyVerifier>) -> Self {
        Self {
            keys: RwLock::new(keys),
            chain: Arc::new(Chain::default()),
            port,
        }
    }

    pub fn key_count(&self) -> usize {
        self.keys
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .len()
    }
}

/// The axum router serving `/mcp` and `/health`, both behind the API-key check.
pub fn router(state: Arc<AppState>) -> Router {
    let mcp = StreamableHttpService::new(
        {
            let chain = state.chain.clone();
            move || {
                Ok(Handler {
                    chain: chain.clone(),
                })
            }
        },
        Arc::new(LocalSessionManager::default()),
        StreamableHttpServerConfig::default()
            .with_json_response(true)
            .with_sse_keep_alive(None),
    );

    Router::new()
        .route("/health", get(health))
        .nest_service("/mcp", mcp)
        .layer(middleware::from_fn_with_state(state.clone(), require_key))
        .with_state(state)
}

/// Runs the router on an already-bound listener.
pub async fn serve(listener: tokio::net::TcpListener, state: Arc<AppState>) -> io::Result<()> {
    axum::serve(listener, router(state)).await
}

fn bearer(headers: &HeaderMap) -> Option<&str> {
    let value = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())?;
    let (scheme, token) = value.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("bearer") {
        return None;
    }
    let token = token.trim();
    (!token.is_empty()).then_some(token)
}

fn authorized_key(state: &AppState, headers: &HeaderMap) -> Option<String> {
    let token = bearer(headers)?;
    let keys = state.keys.read().unwrap_or_else(PoisonError::into_inner);
    auth::verify(&keys, token)
}

async fn require_key(State(state): State<Arc<AppState>>, request: Request, next: Next) -> Response {
    let method = request.method().clone();
    let path = request.uri().path().to_string();
    let started = Instant::now();
    let Some(key_name) = authorized_key(&state, request.headers()) else {
        native::log_warn(&format!("mcp http {method} {path} -> 401 unauthorized"));
        return (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, "Bearer")],
            Json(serde_json::json!({"error": "unauthorized"})),
        )
            .into_response();
    };
    let response = next.run(request).await;
    native::log_info(&format!(
        "mcp http {method} {path} -> {} ({} ms) key={key_name:?}",
        response.status().as_u16(),
        started.elapsed().as_millis()
    ));
    response
}

async fn health(State(state): State<Arc<AppState>>) -> Response {
    Json(serde_json::json!({
        "ok": true,
        "port": state.port,
        "keys": state.key_count(),
        "tools": tools::count(),
    }))
    .into_response()
}

#[derive(Clone)]
struct Handler {
    chain: Arc<Chain>,
}

impl ServerHandler for Handler {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("sunbird-mcp", env!("CARGO_PKG_VERSION")))
            .with_instructions(
                "Discord through Sunbird's plugin API. Send Authorization: Bearer <api key> on every request.",
            )
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        native::log_info(&format!("mcp tools/list -> {} tools", tools::count()));
        Ok(ListToolsResult::with_all_items(tools::all()))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<rmcp::model::CallToolResponse, ErrorData> {
        let tool = request.name.as_ref();
        let args = request.arguments.unwrap_or_default();
        native::log_info(&format!(
            "mcp tools/call {tool} arguments={}",
            serde_json::Value::Object(args.clone())
        ));
        if !tools::exists(tool) {
            native::log_warn(&format!("mcp tools/call {tool} -> unknown tool"));
            return Err(ErrorData::invalid_params(
                format!("unknown tool: {tool}"),
                None,
            ));
        }
        let started = Instant::now();
        match run_tool(&self.chain, tool, args).await {
            Ok(text) => {
                native::log_info(&format!(
                    "mcp tools/call {tool} -> ok ({} ms): {text}",
                    started.elapsed().as_millis()
                ));
                Ok(CallToolResult::success(vec![ContentBlock::text(text)]).into())
            }
            Err(text) => {
                native::log_warn(&format!(
                    "mcp tools/call {tool} -> error ({} ms): {text}",
                    started.elapsed().as_millis()
                ));
                Ok(CallToolResult::error(vec![ContentBlock::text(text)]).into())
            }
        }
    }
}

async fn run_tool(
    chain: &Arc<Chain>,
    tool: &str,
    args: serde_json::Map<String, serde_json::Value>,
) -> Result<String, String> {
    let spec = tools::build_op(tool, &args)?;
    let value = chain.call(tool, spec.op, spec.args, spec.timeout).await?;
    Ok(value.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn bearer_parsing_is_case_insensitive_and_rejects_empty_tokens() {
        let mut headers = HeaderMap::new();
        assert_eq!(bearer(&headers), None);
        headers.insert(header::AUTHORIZATION, "Bearer abc".parse().unwrap());
        assert_eq!(bearer(&headers), Some("abc"));
        headers.insert(header::AUTHORIZATION, "bearer   abc  ".parse().unwrap());
        assert_eq!(bearer(&headers), Some("abc"));
        headers.insert(header::AUTHORIZATION, "Basic abc".parse().unwrap());
        assert_eq!(bearer(&headers), None);
        headers.insert(header::AUTHORIZATION, "Bearer   ".parse().unwrap());
        assert_eq!(bearer(&headers), None);
    }

    #[test]
    fn authorization_requires_a_matching_verifier() {
        let state = AppState::new(
            8787,
            vec![KeyVerifier {
                name: "hermes".into(),
                verifier: auth::sha512_hex("good-key"),
            }],
        );
        let mut headers = HeaderMap::new();
        headers.insert(header::AUTHORIZATION, "Bearer good-key".parse().unwrap());
        assert_eq!(authorized_key(&state, &headers), Some("hermes".into()));
        headers.insert(header::AUTHORIZATION, "Bearer bad-key".parse().unwrap());
        assert_eq!(authorized_key(&state, &headers), None);
        headers.remove(header::AUTHORIZATION);
        assert_eq!(authorized_key(&state, &headers), None);
    }

    #[test]
    fn an_empty_key_list_refuses_every_request() {
        let state = AppState::new(8787, Vec::new());
        let mut headers = HeaderMap::new();
        headers.insert(header::AUTHORIZATION, "Bearer anything".parse().unwrap());
        assert_eq!(authorized_key(&state, &headers), None);
        headers.remove(header::AUTHORIZATION);
        assert_eq!(authorized_key(&state, &headers), None);
    }

    #[tokio::test]
    async fn unknown_tools_and_bad_arguments_are_tool_errors() {
        let chain = Arc::new(Chain::default());
        let error = run_tool(&chain, "discord", serde_json::Map::new())
            .await
            .unwrap_err();
        assert!(
            error.contains("missing required argument: method"),
            "{error}"
        );

        let error = run_tool(
            &chain,
            "discord",
            json!({"method": "get"}).as_object().unwrap().clone(),
        )
        .await
        .unwrap_err();
        assert!(error.contains("path"), "{error}");
    }
}
