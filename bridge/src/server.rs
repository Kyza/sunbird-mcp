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
use serde::{Deserialize, Serialize};

use crate::{
    auth::{self, KeyVerifier},
    chain::Chain,
    native, tools,
};

/// The signed-in Discord user's identity and Nitro status, reported by the plugin.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct UserInfo {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub global_name: Option<String>,
    /// Discord's `premium_type`: 0 = no Nitro, 1–3 = a Nitro tier.
    #[serde(default)]
    pub premium_type: u32,
}

impl UserInfo {
    /// Whether the user's `premium_type` is any paid Nitro tier.
    pub fn has_nitro(&self) -> bool {
        self.premium_type > 0
    }

    /// Discord's message length limit: 2,000 characters normally, 4,000 with Nitro.
    pub fn max_message_length(&self) -> u32 {
        if self.has_nitro() {
            4000
        } else {
            2000
        }
    }

    /// `Global Name (@username)` or just the username.
    pub fn display(&self) -> String {
        let username = self.username.trim();
        match self.global_name.as_deref().map(str::trim) {
            Some(global) if !global.is_empty() && global != username && !username.is_empty() => {
                format!("{global} (@{username})")
            }
            _ if !username.is_empty() => username.to_string(),
            _ => "unknown".to_string(),
        }
    }
}

fn format_limit(limit: u32) -> String {
    if limit == 4000 {
        "4,000".to_string()
    } else if limit == 2000 {
        "2,000".to_string()
    } else {
        limit.to_string()
    }
}

/// The MCP `initialize` instructions every agent receives.
pub fn instructions(user: Option<&UserInfo>) -> String {
    let base =
        "Discord through Sunbird's plugin API. Send Authorization: Bearer <api key> on every request. For any Discord action not mirrored as a Tool method, call the `discord` Tool with the API-relative endpoint path and method; Discord API docs: https://docs.discord.com/developers/intro (OpenAPI preview: https://raw.githubusercontent.com/discord/discord-api-spec/main/specs/openapi.json). Call the `gateway` Tool with method `list` to see every gateway dispatch name, then pass that camelCase name as `sig` (it resolves to phoenix.gateway[sig]); `gateway` `enqueue` feeds an event to Discord's client handler and sends nothing to Discord. Use `eval` (direct eval with `phoenix` in scope; expressions and statement lists work, wrap `return` in an IIFE) for anything else; Sunbird plugin API types: https://github.com/sunbird-tools/sunbird/blob/main/crates/runtime/phoenix.d.ts.";
    match user {
        Some(user) => format!(
            "{base} Signed in as {}. Discord message limit: {} characters ({}).",
            user.display(),
            format_limit(user.max_message_length()),
            if user.has_nitro() { "Nitro" } else { "no Nitro" }
        ),
        None => format!(
            "{base} Discord message limit: 2,000 characters without Nitro, 4,000 with Nitro (call discord method \"me\" and check premium_type; 0 = no Nitro)."
        ),
    }
}

/// State shared by the MCP service, the auth middleware and the native exports.
pub struct AppState {
    pub keys: RwLock<Vec<KeyVerifier>>,
    pub chain: Arc<Chain>,
    pub port: u16,
    pub user: RwLock<Option<UserInfo>>,
}

impl AppState {
    pub fn new(port: u16, keys: Vec<KeyVerifier>) -> Self {
        Self {
            keys: RwLock::new(keys),
            chain: Arc::new(Chain::default()),
            port,
            user: RwLock::new(None),
        }
    }

    pub fn key_count(&self) -> usize {
        self.keys
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .len()
    }

    pub fn set_user(&self, user: Option<UserInfo>) {
        *self.user.write().unwrap_or_else(PoisonError::into_inner) = user;
    }

    pub fn user_info(&self) -> Option<UserInfo> {
        self.user
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

/// The axum router serving `/mcp` and `/health`, both behind the API-key check.
pub fn router(state: Arc<AppState>) -> Router {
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
    let user = state.user_info();
    Json(serde_json::json!({
        "ok": true,
        "port": state.port,
        "keys": state.key_count(),
        "tools": tools::count(),
        "user": user.as_ref().map(|user| user.display()),
        "nitro": user.as_ref().map(UserInfo::has_nitro),
        "max_message_length": user.as_ref().map(UserInfo::max_message_length),
    }))
    .into_response()
}

#[derive(Clone)]
struct Handler {
    state: Arc<AppState>,
}

impl ServerHandler for Handler {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new(
                "sunbird-mcp",
                env!("CARGO_PKG_VERSION"),
            ))
            .with_instructions(instructions(self.state.user_info().as_ref()))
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
        match run_tool(&self.state.chain, tool, args).await {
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

    #[test]
    fn instructions_name_the_user_and_the_message_limit() {
        let nitro = UserInfo {
            id: "1".into(),
            username: "alice".into(),
            global_name: Some("Alice".into()),
            premium_type: 2,
        };
        let text = instructions(Some(&nitro));
        assert!(text.contains("Signed in as Alice (@alice)"), "{text}");
        assert!(text.contains("4,000 characters (Nitro)"), "{text}");
        assert!(
            text.contains("https://docs.discord.com/developers/intro"),
            "{text}"
        );
        assert!(
            text.contains(
                "https://github.com/sunbird-tools/sunbird/blob/main/crates/runtime/phoenix.d.ts"
            ),
            "{text}"
        );
        assert!(
            text.contains(
                "https://raw.githubusercontent.com/discord/discord-api-spec/main/specs/openapi.json"
            ),
            "{text}"
        );
        assert!(text.contains("`gateway` Tool with method `list`"), "{text}");
        assert_eq!(nitro.max_message_length(), 4000);

        let plain = UserInfo {
            premium_type: 0,
            ..nitro.clone()
        };
        let text = instructions(Some(&plain));
        assert!(text.contains("Signed in as Alice (@alice)"), "{text}");
        assert!(text.contains("2,000 characters (no Nitro)"), "{text}");
        assert_eq!(plain.max_message_length(), 2000);

        let text = instructions(None);
        assert!(text.contains("2,000 characters without Nitro"), "{text}");
        assert!(text.contains("4,000 with Nitro"), "{text}");
    }

    #[test]
    fn user_info_serializes_the_plugin_fields() {
        let parsed: UserInfo = serde_json::from_value(json!({
            "id": "1",
            "username": "alice",
            "global_name": null,
            "premium_type": 0,
        }))
        .unwrap();
        assert_eq!(parsed.display(), "alice");
        assert!(!parsed.has_nitro());
        assert_eq!(parsed.max_message_length(), 2000);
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
