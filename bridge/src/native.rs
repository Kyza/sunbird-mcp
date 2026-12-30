//! The native library Sunbird loads from the JS plugin.
//!
//! Sunbird calls `sunbird_native_init` when `phoenix.native.load` loads this image.
//! The JS plugin then drives everything through synchronous `phoenix.native.call` exports:
//! `sunbird_mcp_start` starts the loopback MCP server with the plugin's key verifiers,
//! `sunbird_mcp_next` hands the plugin one queued Op, and `sunbird_mcp_result` posts its answer.
//! There is no separate bridge process and no plugin-to-bridge secret.

use std::{
    ffi::c_void,
    panic::{catch_unwind, AssertUnwindSafe},
    slice,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use serde::Deserialize;
use serde_json::{json, Value};
use tokio::runtime::Runtime;

use crate::{
    auth::{self, RawKey},
    chain::OpResult,
    server::AppState,
};

/// The loopback port the MCP server listens on.
pub const DEFAULT_PORT: u16 = 8787;

/// Sunbird's `Reply` callback for `phoenix.native.call` exports.
pub type Reply = unsafe extern "C" fn(slot: *mut c_void, bytes: *const u8, len: usize);

struct ServerHandle {
    runtime: Runtime,
    shutdown: Option<tokio::sync::oneshot::Sender<()>>,
    state: Arc<AppState>,
}

static SERVER: Mutex<Option<ServerHandle>> = Mutex::new(None);

#[derive(Deserialize)]
struct StartConfig {
    #[serde(default)]
    port: Option<u16>,
    #[serde(default)]
    keys: Vec<RawKey>,
}

#[derive(Deserialize)]
struct KeysConfig {
    #[serde(default)]
    keys: Vec<RawKey>,
}

fn failure(message: impl Into<String>) -> Value {
    json!({"ok": false, "error": message.into()})
}

fn lock() -> std::sync::MutexGuard<'static, Option<ServerHandle>> {
    SERVER.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Stops the loopback server, if one is running.
pub fn stop() {
    let handle = lock().take();
    if let Some(mut handle) = handle {
        if let Some(shutdown) = handle.shutdown.take() {
            let _ = shutdown.send(());
        }
        handle.runtime.shutdown_timeout(Duration::from_millis(500));
    }
}

fn start(config: StartConfig) -> Value {
    let port = config.port.unwrap_or(DEFAULT_PORT);
    let keys = match auth::normalize(config.keys) {
        Ok(keys) => keys,
        Err(error) => return failure(error),
    };

    stop();

    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .thread_name("sunbird-mcp")
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            return failure(format!(
                "could not start the native bridge runtime: {error}"
            ))
        }
    };

    let listener = match runtime.block_on(tokio::net::TcpListener::bind(("127.0.0.1", port))) {
        Ok(listener) => listener,
        Err(error) => return failure(format!("could not bind 127.0.0.1:{port}: {error}")),
    };
    let local_port = listener
        .local_addr()
        .map(|address| address.port())
        .unwrap_or(port);
    let state = Arc::new(AppState::new(local_port, keys));
    let app = crate::server::router(state.clone());
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
    runtime.spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async {
                let _ = shutdown_rx.await;
            })
            .await;
    });

    let key_count = state.key_count();
    *lock() = Some(ServerHandle {
        runtime,
        shutdown: Some(shutdown_tx),
        state,
    });
    json!({
        "ok": true,
        "port": local_port,
        "url": format!("http://127.0.0.1:{local_port}/mcp"),
        "keys": key_count,
    })
}

fn set_keys(config: KeysConfig) -> Value {
    let keys = match auth::normalize(config.keys) {
        Ok(keys) => keys,
        Err(error) => return failure(error),
    };
    let guard = lock();
    let Some(handle) = guard.as_ref() else {
        return failure("the native bridge is not started");
    };
    *handle
        .state
        .keys
        .write()
        .unwrap_or_else(PoisonError::into_inner) = keys;
    json!({"ok": true, "count": handle.state.key_count()})
}

fn status() -> Value {
    let guard = lock();
    match guard.as_ref() {
        Some(handle) => json!({
            "ok": true,
            "running": true,
            "port": handle.state.port,
            "keys": handle.state.key_count(),
        }),
        None => json!({"ok": true, "running": false, "port": null, "keys": 0}),
    }
}

fn poll() -> Value {
    let guard = lock();
    let Some(handle) = guard.as_ref() else {
        return Value::Null;
    };
    match handle.runtime.handle().block_on(handle.state.chain.poll()) {
        Some(op) => serde_json::to_value(op).unwrap_or(Value::Null),
        None => Value::Null,
    }
}

fn complete(result: OpResult) -> Value {
    let guard = lock();
    let Some(handle) = guard.as_ref() else {
        return failure("the native bridge is not started");
    };
    handle
        .runtime
        .handle()
        .block_on(handle.state.chain.complete(result));
    json!({"ok": true})
}

unsafe fn text_of(arg: *const u8, len: usize) -> String {
    if arg.is_null() || len == 0 {
        return String::new();
    }
    String::from_utf8_lossy(unsafe { slice::from_raw_parts(arg, len) }).into_owned()
}

fn reply_json(reply: Reply, slot: *mut c_void, value: Value) {
    let text = value.to_string();
    unsafe {
        reply(slot, text.as_ptr(), text.len());
    }
}

fn ffi_reply(reply: Reply, slot: *mut c_void, work: impl FnOnce() -> Value) {
    let value = match catch_unwind(AssertUnwindSafe(work)) {
        Ok(value) => value,
        Err(_) => failure("the native bridge panicked"),
    };
    reply_json(reply, slot, value);
}

/// Sunbird entry point when the library is loaded.
#[no_mangle]
pub extern "C" fn sunbird_native_init(_api: *const c_void) -> i32 {
    0
}

/// Sunbird entry point when the plugin unloads or reloads.
#[no_mangle]
pub extern "C" fn sunbird_native_unload() {
    stop();
}

/// Starts the MCP server: `{port?: number, keys: [{name?, verifier}]}`.
///
/// # Safety
/// Sunbird passes a valid `arg`/`len` pair and a live `reply` callback.
#[no_mangle]
pub unsafe extern "C" fn sunbird_mcp_start(
    arg: *const u8,
    len: usize,
    reply: Reply,
    slot: *mut c_void,
) {
    ffi_reply(reply, slot, || {
        let text = unsafe { text_of(arg, len) };
        let config: StartConfig = match serde_json::from_str(&text) {
            Ok(config) => config,
            Err(error) => return failure(format!("invalid start config: {error}")),
        };
        start(config)
    });
}

/// Replaces the API-key verifiers: `{keys: [{name?, verifier}]}`.
///
/// # Safety
/// Sunbird passes a valid `arg`/`len` pair and a live `reply` callback.
#[no_mangle]
pub unsafe extern "C" fn sunbird_mcp_set_keys(
    arg: *const u8,
    len: usize,
    reply: Reply,
    slot: *mut c_void,
) {
    ffi_reply(reply, slot, || {
        let text = unsafe { text_of(arg, len) };
        let config: KeysConfig = match serde_json::from_str(&text) {
            Ok(config) => config,
            Err(error) => return failure(format!("invalid keys config: {error}")),
        };
        set_keys(config)
    });
}

/// Returns the next queued Op as JSON, or `null` when there is nothing to run.
#[no_mangle]
pub extern "C" fn sunbird_mcp_next(_arg: *const u8, _len: usize, reply: Reply, slot: *mut c_void) {
    ffi_reply(reply, slot, poll);
}

/// Delivers a plugin result: `{id, ok, value?, error?}`.
///
/// # Safety
/// Sunbird passes a valid `arg`/`len` pair and a live `reply` callback.
#[no_mangle]
pub unsafe extern "C" fn sunbird_mcp_result(
    arg: *const u8,
    len: usize,
    reply: Reply,
    slot: *mut c_void,
) {
    ffi_reply(reply, slot, || {
        let text = unsafe { text_of(arg, len) };
        let result: OpResult = match serde_json::from_str(&text) {
            Ok(result) => result,
            Err(error) => return failure(format!("invalid result: {error}")),
        };
        complete(result)
    });
}

/// Reports `{running, port, keys}`.
#[no_mangle]
pub extern "C" fn sunbird_mcp_status(
    _arg: *const u8,
    _len: usize,
    reply: Reply,
    slot: *mut c_void,
) {
    ffi_reply(reply, slot, status);
}

/// Stops the MCP server.
#[no_mangle]
pub extern "C" fn sunbird_mcp_stop(_arg: *const u8, _len: usize, reply: Reply, slot: *mut c_void) {
    ffi_reply(reply, slot, || {
        stop();
        json!({"ok": true})
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_start_config_without_keys_or_port_uses_defaults() {
        let config: StartConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(config.port, None);
        assert!(config.keys.is_empty());
    }

    #[test]
    fn status_before_start_is_not_running() {
        stop();
        assert_eq!(
            status(),
            json!({"ok": true, "running": false, "port": null, "keys": 0})
        );
    }
}
