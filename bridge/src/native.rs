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
    server::{AppState, UserInfo},
};

/// The loopback port the MCP server listens on.
pub const DEFAULT_PORT: u16 = 8787;

/// Sunbird's `Reply` callback for `phoenix.native.call` exports.
pub type Reply = unsafe extern "C" fn(slot: *mut c_void, bytes: *const u8, len: usize);

/// Sunbird's log levels for the `log` callback in its native `Api` struct.
pub const LOG_ERROR: u32 = 0;
pub const LOG_WARN: u32 = 1;
pub const LOG_INFO: u32 = 2;
pub const LOG_DEBUG: u32 = 3;

/// The callback Sunbird passes in the native `Api` struct: logs as the plugin.
pub type NativeLogFn =
    unsafe extern "C" fn(context: usize, level: u32, text: *const u8, len: usize);

/// The leading fields of Sunbird's `Api` (`crates/runtime/src/native.rs`).
/// The full struct is longer; these three fields are all the bridge reads.
#[repr(C)]
pub struct SunbirdApi {
    pub version: u32,
    pub context: usize,
    pub log: NativeLogFn,
}

type Logger = (usize, NativeLogFn);

static LOGGER: Mutex<Option<Logger>> = Mutex::new(None);

/// Writes one line into Sunbird's own plugin log (the DevTools console ring), as `sunbird-mcp`.
pub fn log(level: u32, text: &str) {
    let logger = *LOGGER.lock().unwrap_or_else(PoisonError::into_inner);
    let Some((context, log_fn)) = logger else {
        return;
    };
    let bytes = text.as_bytes();
    // SAFETY: the callback and context came from Sunbird's Api during sunbird_native_init.
    let result = catch_unwind(AssertUnwindSafe(|| unsafe {
        log_fn(context, level, bytes.as_ptr(), bytes.len());
    }));
    let _ = result;
}

pub fn log_info(text: &str) {
    log(LOG_INFO, text);
}

pub fn log_warn(text: &str) {
    log(LOG_WARN, text);
}

pub fn log_error(text: &str) {
    log(LOG_ERROR, text);
}

struct ServerHandle {
    runtime: Runtime,
    shutdown: Option<tokio::sync::oneshot::Sender<()>>,
    state: Arc<AppState>,
}

static LIFECYCLE: Mutex<()> = Mutex::new(());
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

fn lifecycle() -> std::sync::MutexGuard<'static, ()> {
    LIFECYCLE.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Stops the server and waits briefly for its runtime to shut down. The caller holds `LIFECYCLE`.
fn stop_current() {
    let handle = lock().take();
    if let Some(mut handle) = handle {
        if let Some(shutdown) = handle.shutdown.take() {
            let _ = shutdown.send(());
        }
        handle.runtime.shutdown_timeout(Duration::from_millis(500));
    }
}

/// Stops the loopback server, if one is running.
pub fn stop() {
    let _lifecycle = lifecycle();
    stop_current();
}

fn start(config: StartConfig) -> Value {
    let port = config.port.unwrap_or(DEFAULT_PORT);
    let keys = match auth::normalize(config.keys) {
        Ok(keys) => keys,
        Err(error) => {
            log_error(&format!("mcp bridge start refused: {error}"));
            return failure(error);
        }
    };

    let _lifecycle = lifecycle();
    stop_current();

    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .thread_name("sunbird-mcp")
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            log_error(&format!(
                "could not start the native bridge runtime: {error}"
            ));
            return failure(format!(
                "could not start the native bridge runtime: {error}"
            ));
        }
    };

    let listener = match runtime.block_on(tokio::net::TcpListener::bind(("127.0.0.1", port))) {
        Ok(listener) => listener,
        Err(error) => {
            log_error(&format!("could not bind 127.0.0.1:{port}: {error}"));
            return failure(format!("could not bind 127.0.0.1:{port}: {error}"));
        }
    };
    let local_port = match listener.local_addr() {
        Ok(address) => address.port(),
        Err(error) => {
            log_error(&format!("could not read the bound address: {error}"));
            return failure(format!("could not read the bound address: {error}"));
        }
    };
    let state = Arc::new(AppState::new(local_port, keys));
    let app = crate::server::router(state.clone());
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
    runtime.spawn(async move {
        let outcome = axum::serve(listener, app)
            .with_graceful_shutdown(async {
                let _ = shutdown_rx.await;
            })
            .await;
        if let Err(error) = outcome {
            log_error(&format!("mcp bridge HTTP server stopped: {error}"));
        }
    });

    let key_count = state.key_count();
    *lock() = Some(ServerHandle {
        runtime,
        shutdown: Some(shutdown_tx),
        state,
    });
    log_info(&format!(
        "mcp bridge listening on http://127.0.0.1:{local_port}/mcp with {key_count} key(s)"
    ));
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
        Err(error) => {
            log_warn(&format!("mcp bridge key update refused: {error}"));
            return failure(error);
        }
    };
    let guard = lock();
    let Some(handle) = guard.as_ref() else {
        log_warn("mcp bridge key update refused: the native bridge is not started");
        return failure("the native bridge is not started");
    };
    *handle
        .state
        .keys
        .write()
        .unwrap_or_else(PoisonError::into_inner) = keys;
    let count = handle.state.key_count();
    drop(guard);
    log_info(&format!(
        "mcp bridge API key verifiers replaced: {count} key(s)"
    ));
    json!({"ok": true, "count": count})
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
    // `slice::from_raw_parts` requires a non-null pointer and a total size no larger
    // than `isize::MAX`; refuse those shapes instead of creating an invalid slice.
    if arg.is_null() || len == 0 || len > isize::MAX as usize {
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

fn ffi_reply(reply: Option<Reply>, slot: *mut c_void, work: impl FnOnce() -> Value) {
    let value = match catch_unwind(AssertUnwindSafe(work)) {
        Ok(value) => value,
        Err(_) => failure("the native bridge panicked"),
    };
    if let Some(reply) = reply {
        reply_json(reply, slot, value);
    }
}

/// Sunbird entry point when the library is loaded.
#[no_mangle]
pub extern "C" fn sunbird_native_init(api: *const c_void) -> i32 {
    catch_unwind(|| {
        if !api.is_null() {
            // SAFETY: Sunbird passes a pointer to its live Api struct for the life of the process.
            let api = unsafe { &*(api as *const SunbirdApi) };
            if api.version == 1 {
                *LOGGER.lock().unwrap_or_else(PoisonError::into_inner) =
                    Some((api.context, api.log));
            }
        }
        0i32
    })
    .unwrap_or(-1)
}

/// Sunbird entry point when the plugin unloads or reloads.
#[no_mangle]
pub extern "C" fn sunbird_native_unload() {
    let _ = catch_unwind(|| {
        log_info("mcp bridge unloading");
        stop();
        *LOGGER.lock().unwrap_or_else(PoisonError::into_inner) = None;
    });
}

/// Starts the MCP server: `{port?: number, keys: [{name?, verifier}]}`.
///
/// # Safety
/// When non-null, `arg` must point to `len` readable bytes and `reply` must be a valid
/// callback pointer that stays callable for the duration of the call.
#[no_mangle]
pub unsafe extern "C" fn sunbird_mcp_start(
    arg: *const u8,
    len: usize,
    reply: Option<Reply>,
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
/// When non-null, `arg` must point to `len` readable bytes and `reply` must be a valid
/// callback pointer that stays callable for the duration of the call.
#[no_mangle]
pub unsafe extern "C" fn sunbird_mcp_set_keys(
    arg: *const u8,
    len: usize,
    reply: Option<Reply>,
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

/// Sets the signed-in user info: `{id, username, global_name?, premium_type}`.
///
/// # Safety
/// When non-null, `arg` must point to `len` readable bytes and `reply` must be a valid
/// callback pointer that stays callable for the duration of the call.
#[no_mangle]
pub unsafe extern "C" fn sunbird_mcp_set_user(
    arg: *const u8,
    len: usize,
    reply: Option<Reply>,
    slot: *mut c_void,
) {
    ffi_reply(reply, slot, || {
        let text = unsafe { text_of(arg, len) };
        let user: UserInfo = match serde_json::from_str(&text) {
            Ok(user) => user,
            Err(error) => return failure(format!("invalid user config: {error}")),
        };
        if user.username.trim().is_empty() {
            return failure("user config needs a username");
        }
        let guard = lock();
        let Some(handle) = guard.as_ref() else {
            return failure("the native bridge is not started");
        };
        let max_message_length = user.max_message_length();
        handle.state.set_user(Some(user));
        json!({"ok": true, "max_message_length": max_message_length})
    });
}

/// Returns the next queued Op as JSON, or `null` when there is nothing to run.
///
/// # Safety
/// `reply` must be a valid callback pointer that stays callable for the duration of the call.
#[no_mangle]
pub unsafe extern "C" fn sunbird_mcp_next(
    _arg: *const u8,
    _len: usize,
    reply: Option<Reply>,
    slot: *mut c_void,
) {
    ffi_reply(reply, slot, poll);
}

/// Delivers a plugin result: `{id, ok, value?, error?}`.
///
/// # Safety
/// When non-null, `arg` must point to `len` readable bytes and `reply` must be a valid
/// callback pointer that stays callable for the duration of the call.
#[no_mangle]
pub unsafe extern "C" fn sunbird_mcp_result(
    arg: *const u8,
    len: usize,
    reply: Option<Reply>,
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
///
/// # Safety
/// `reply` must be a valid callback pointer that stays callable for the duration of the call.
#[no_mangle]
pub unsafe extern "C" fn sunbird_mcp_status(
    _arg: *const u8,
    _len: usize,
    reply: Option<Reply>,
    slot: *mut c_void,
) {
    ffi_reply(reply, slot, status);
}

/// Stops the MCP server.
///
/// # Safety
/// `reply` must be a valid callback pointer that stays callable for the duration of the call.
#[no_mangle]
pub unsafe extern "C" fn sunbird_mcp_stop(
    _arg: *const u8,
    _len: usize,
    reply: Option<Reply>,
    slot: *mut c_void,
) {
    ffi_reply(reply, slot, || {
        log_info("mcp bridge stop requested");
        stop();
        json!({"ok": true})
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::RefCell, net::TcpStream};

    use serde_json::json;

    static TEST_LOCK: Mutex<()> = Mutex::new(());

    thread_local! {
        static REPLIES: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    }

    unsafe extern "C" fn capture(_slot: *mut c_void, bytes: *const u8, len: usize) {
        let text = if bytes.is_null() || len == 0 {
            String::new()
        } else {
            String::from_utf8_lossy(unsafe { slice::from_raw_parts(bytes, len) }).into_owned()
        };
        REPLIES.with(|replies| replies.borrow_mut().push(text));
    }

    fn call_bytes(
        export: unsafe extern "C" fn(*const u8, usize, Option<Reply>, *mut c_void),
        payload: &[u8],
    ) -> Value {
        REPLIES.with(|replies| replies.borrow_mut().clear());
        unsafe {
            export(
                payload.as_ptr(),
                payload.len(),
                Some(capture),
                std::ptr::null_mut(),
            );
        }
        REPLIES.with(|replies| {
            let replies = replies.borrow();
            assert_eq!(replies.len(), 1, "each export must reply exactly once");
            serde_json::from_str(&replies[0]).expect("a JSON reply")
        })
    }

    fn call(
        export: unsafe extern "C" fn(*const u8, usize, Option<Reply>, *mut c_void),
        payload: &str,
    ) -> Value {
        call_bytes(export, payload.as_bytes())
    }

    fn free_port() -> u16 {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap().port()
    }

    fn reset() -> std::sync::MutexGuard<'static, ()> {
        let guard = TEST_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
        stop();
        *LOGGER.lock().unwrap_or_else(PoisonError::into_inner) = None;
        guard
    }

    static CAPTURED_LOGS: Mutex<Vec<(u32, String)>> = Mutex::new(Vec::new());

    unsafe extern "C" fn capture_log(_context: usize, level: u32, text: *const u8, len: usize) {
        let line = if text.is_null() || len == 0 {
            String::new()
        } else {
            String::from_utf8_lossy(unsafe { slice::from_raw_parts(text, len) }).into_owned()
        };
        CAPTURED_LOGS
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push((level, line));
    }

    #[test]
    fn the_sunbird_api_log_callback_receives_bridge_log_lines() {
        let _guard = reset();
        CAPTURED_LOGS
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clear();
        let api = SunbirdApi {
            version: 1,
            context: 41,
            log: capture_log,
        };
        assert_eq!(
            sunbird_native_init(&api as *const SunbirdApi as *const c_void),
            0
        );
        log_info("hello info");
        log_warn("hello warn");
        log_error("hello error");
        sunbird_native_unload();
        log_info("after unload");

        let lines = CAPTURED_LOGS
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        assert_eq!(
            lines,
            vec![
                (LOG_INFO, "hello info".to_string()),
                (LOG_WARN, "hello warn".to_string()),
                (LOG_ERROR, "hello error".to_string()),
                (LOG_INFO, "mcp bridge unloading".to_string()),
            ]
        );
    }

    #[test]
    fn a_start_config_without_keys_or_port_uses_defaults() {
        let config: StartConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(config.port, None);
        assert!(config.keys.is_empty());
    }

    #[test]
    fn status_before_start_is_not_running() {
        let _guard = reset();
        assert_eq!(
            status(),
            json!({"ok": true, "running": false, "port": null, "keys": 0})
        );
    }

    #[test]
    fn text_of_rejects_null_empty_and_oversized_arguments() {
        assert_eq!(unsafe { text_of(std::ptr::null(), 4) }, "");
        assert_eq!(unsafe { text_of(b"abc".as_ptr(), 0) }, "");
        assert_eq!(unsafe { text_of(b"abc".as_ptr(), 3) }, "abc");
        assert_eq!(
            unsafe { text_of(b"\xff".as_ptr(), 1) },
            String::from_utf8_lossy(&[0xff])
        );
        assert_eq!(unsafe { text_of(b"abc".as_ptr(), usize::MAX) }, "");
    }

    #[test]
    fn an_export_replies_exactly_once_with_a_failure_on_bad_input() {
        let _guard = reset();
        let bad = call(sunbird_mcp_start, "not json");
        assert_eq!(bad["ok"], false);
        assert!(bad["error"]
            .as_str()
            .unwrap()
            .contains("invalid start config"));

        let bad = call(sunbird_mcp_start, "{");
        assert_eq!(bad["ok"], false);

        let bad = call(sunbird_mcp_start, r#"{"port":70000}"#);
        assert_eq!(bad["ok"], false);

        let bad = call(
            sunbird_mcp_start,
            r#"{"keys":[{"name":"bad","verifier":"abcd"}]}"#,
        );
        assert_eq!(bad["ok"], false);
        assert!(bad["error"].as_str().unwrap().contains("128 hex digits"));

        assert_eq!(
            call(sunbird_mcp_status, ""),
            json!({"ok": true, "running": false, "port": null, "keys": 0})
        );
    }

    #[test]
    fn invalid_utf8_is_answered_with_a_failure_instead_of_panicking() {
        let _guard = reset();
        let bad = call_bytes(sunbird_mcp_start, &[0xff, 0xfe]);
        assert_eq!(bad["ok"], false);
        assert!(bad["error"]
            .as_str()
            .unwrap()
            .contains("invalid start config"));
    }

    #[test]
    fn a_panicking_export_still_replies_once() {
        REPLIES.with(|replies| replies.borrow_mut().clear());
        ffi_reply(Some(capture), std::ptr::null_mut(), || {
            panic!("boom");
        });
        REPLIES.with(|replies| {
            let replies = replies.borrow();
            assert_eq!(replies.len(), 1);
            assert_eq!(
                serde_json::from_str::<Value>(&replies[0]).unwrap(),
                json!({"ok": false, "error": "the native bridge panicked"})
            );
        });
    }

    #[test]
    fn a_null_reply_callback_is_ignored() {
        let _guard = reset();
        unsafe {
            sunbird_mcp_status(std::ptr::null(), 0, None, std::ptr::null_mut());
            sunbird_mcp_stop(std::ptr::null(), 0, None, std::ptr::null_mut());
        }
    }

    #[test]
    fn starting_on_a_port_in_use_fails_without_leaving_a_server() {
        let _guard = reset();
        let occupied = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = occupied.local_addr().unwrap().port();
        let failed = call(
            sunbird_mcp_start,
            &format!(r#"{{"port":{port},"keys":[]}}"#),
        );
        assert_eq!(failed["ok"], false);
        assert!(failed["error"]
            .as_str()
            .unwrap()
            .contains(&format!("could not bind 127.0.0.1:{port}")));
        assert_eq!(
            status(),
            json!({"ok": true, "running": false, "port": null, "keys": 0})
        );
        drop(occupied);
    }

    #[test]
    fn start_status_stop_and_restart_are_idempotent() {
        let _guard = reset();
        let port = free_port();
        let started = call(
            sunbird_mcp_start,
            &format!(r#"{{"port":{port},"keys":[]}}"#),
        );
        assert_eq!(
            started,
            json!({
                "ok": true,
                "port": port,
                "url": format!("http://127.0.0.1:{port}/mcp"),
                "keys": 0,
            })
        );
        assert!(TcpStream::connect(("127.0.0.1", port)).is_ok());
        assert_eq!(
            status(),
            json!({"ok": true, "running": true, "port": port, "keys": 0})
        );

        // Starting again on the same port replaces the running server.
        let verifier = auth::sha512_hex("second-key");
        let restarted = call(
            sunbird_mcp_start,
            &format!(r#"{{"port":{port},"keys":[{{"name":"second","verifier":"{verifier}"}}]}}"#),
        );
        assert_eq!(restarted["ok"], true);
        assert_eq!(restarted["port"], port);
        assert_eq!(restarted["keys"], 1);
        assert_eq!(
            status(),
            json!({"ok": true, "running": true, "port": port, "keys": 1})
        );

        assert_eq!(call(sunbird_mcp_stop, ""), json!({"ok": true}));
        assert!(TcpStream::connect(("127.0.0.1", port)).is_err());
        assert_eq!(
            status(),
            json!({"ok": true, "running": false, "port": null, "keys": 0})
        );
        assert_eq!(call(sunbird_mcp_stop, ""), json!({"ok": true}));

        // Port 0 binds an ephemeral port and reports the actual one.
        let ephemeral = call(sunbird_mcp_start, r#"{"port":0,"keys":[]}"#);
        assert_eq!(ephemeral["ok"], true);
        let actual = ephemeral["port"].as_u64().unwrap();
        assert_ne!(actual, 0);
        assert_eq!(ephemeral["url"], format!("http://127.0.0.1:{actual}/mcp"));
        assert!(TcpStream::connect(("127.0.0.1", actual as u16)).is_ok());
        sunbird_native_unload();
        assert!(TcpStream::connect(("127.0.0.1", actual as u16)).is_err());
        assert_eq!(
            status(),
            json!({"ok": true, "running": false, "port": null, "keys": 0})
        );
    }

    #[test]
    fn set_keys_validates_and_replaces_the_verifier_list() {
        let _guard = reset();
        let not_started = call(sunbird_mcp_set_keys, r#"{"keys":[]}"#);
        assert_eq!(not_started["ok"], false);
        assert!(not_started["error"]
            .as_str()
            .unwrap()
            .contains("not started"));

        let port = free_port();
        assert_eq!(
            call(
                sunbird_mcp_start,
                &format!(r#"{{"port":{port},"keys":[]}}"#)
            )["ok"],
            true
        );

        let bad = call(
            sunbird_mcp_set_keys,
            r#"{"keys":[{"name":"bad","verifier":"zz"}]}"#,
        );
        assert_eq!(bad["ok"], false);
        assert_eq!(status()["keys"], 0);

        let verifier = auth::sha512_hex("replacement");
        let replaced = call(
            sunbird_mcp_set_keys,
            &format!(r#"{{"keys":[{{"name":"replacement","verifier":"{verifier}"}}]}}"#),
        );
        assert_eq!(replaced, json!({"ok": true, "count": 1}));
        assert_eq!(status()["keys"], 1);

        let cleared = call(sunbird_mcp_set_keys, r#"{"keys":[]}"#);
        assert_eq!(cleared, json!({"ok": true, "count": 0}));
        assert_eq!(status()["keys"], 0);
        stop();
    }

    #[test]
    fn setting_user_info_requires_a_running_bridge_and_reports_the_message_limit() {
        let _guard = reset();
        let before = call(sunbird_mcp_set_user, r#"{"id":"1","username":"alice"}"#);
        assert_eq!(before["ok"], false);
        assert!(before["error"].as_str().unwrap().contains("not started"));

        let port = free_port();
        assert_eq!(
            call(
                sunbird_mcp_start,
                &format!(r#"{{"port":{port},"keys":[]}}"#)
            )["ok"],
            true
        );
        let bad = call(sunbird_mcp_set_user, r#"{"id":"1","username":""}"#);
        assert_eq!(bad["ok"], false);
        assert!(bad["error"].as_str().unwrap().contains("username"));

        let nitro = call(
            sunbird_mcp_set_user,
            r#"{"id":"1","username":"alice","global_name":"Alice","premium_type":2}"#,
        );
        assert_eq!(nitro, json!({"ok": true, "max_message_length": 4000}));
        assert_eq!(
            lock()
                .as_ref()
                .unwrap()
                .state
                .user_info()
                .unwrap()
                .display(),
            "Alice (@alice)"
        );

        let plain = call(
            sunbird_mcp_set_user,
            r#"{"id":"1","username":"alice","global_name":null,"premium_type":0}"#,
        );
        assert_eq!(plain, json!({"ok": true, "max_message_length": 2000}));
        stop();
    }

    #[test]
    fn next_and_result_before_start_have_the_protocol_shapes() {
        let _guard = reset();
        assert_eq!(call(sunbird_mcp_next, ""), Value::Null);
        let bad = call(sunbird_mcp_result, "not json");
        assert_eq!(bad["ok"], false);
        assert!(bad["error"].as_str().unwrap().contains("invalid result"));
        let not_started = call(sunbird_mcp_result, r#"{"id":"x","ok":true}"#);
        assert_eq!(not_started["ok"], false);
        assert!(not_started["error"]
            .as_str()
            .unwrap()
            .contains("not started"));
    }
}
