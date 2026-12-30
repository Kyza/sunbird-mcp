//! The Op queue between the MCP side and the JS plugin.
//!
//! The native bridge cannot call into QuickJS directly; the plugin polls [`Chain::poll`] through
//! `phoenix.native.call` and posts each answer back through `sunbird_mcp_result`. One Op is in
//! flight at a time.

use std::{
    collections::{HashMap, VecDeque},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::{oneshot, Mutex, Notify};

/// How long a Tool call waits for the plugin before giving up.
pub const CALL_TIMEOUT: Duration = Duration::from_secs(30);

/// The error a Tool call gets when the plugin did not answer within its timeout.
pub fn no_plugin(timeout: Duration) -> String {
    format!(
        "no Sunbird plugin answered within {}s; check that Discord and Sunbird are running and the sunbird-mcp plugin is enabled",
        timeout.as_secs()
    )
}

/// One execution primitive, as it travels to the plugin over the native call interface.
#[derive(Clone, Debug, Serialize)]
pub struct Op {
    pub id: String,
    pub tool: String,
    pub op: String,
    pub args: Value,
}

/// The plugin's `sunbird_mcp_result` body.
#[derive(Debug, Deserialize)]
pub struct OpResult {
    pub id: String,
    pub ok: bool,
    #[serde(default)]
    pub value: Option<Value>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Default)]
pub struct Chain {
    inner: Mutex<Inner>,
    notify: Notify,
}

#[derive(Default)]
struct Inner {
    queue: VecDeque<Op>,
    in_flight: Option<String>,
    replies: HashMap<String, oneshot::Sender<Result<Value, String>>>,
}

impl Chain {
    /// Queues an Op and waits up to `timeout` for its result.
    pub async fn call(
        &self,
        tool: &str,
        op: &str,
        args: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        let id = new_id();
        let (sender, receiver) = oneshot::channel();
        {
            let mut inner = self.inner.lock().await;
            inner.replies.insert(id.clone(), sender);
            inner.queue.push_back(Op {
                id: id.clone(),
                tool: tool.to_string(),
                op: op.to_string(),
                args,
            });
        }
        self.notify.notify_one();

        match tokio::time::timeout(timeout, receiver).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err("bridge dropped the request".into()),
            Err(_) => {
                self.abandon(&id).await;
                Err(no_plugin(timeout))
            }
        }
    }

    async fn abandon(&self, id: &str) {
        let mut inner = self.inner.lock().await;
        inner.replies.remove(id);
        inner.queue.retain(|op| op.id != id);
        if inner.in_flight.as_deref() == Some(id) {
            inner.in_flight = None;
        }
        drop(inner);
        self.notify.notify_one();
    }

    /// Returns the next Op for the plugin, without waiting. Only one Op is delivered at a time.
    pub async fn poll(&self) -> Option<Op> {
        let mut inner = self.inner.lock().await;
        if inner.in_flight.is_some() {
            return None;
        }
        let op = inner.queue.pop_front()?;
        inner.in_flight = Some(op.id.clone());
        Some(op)
    }

    /// Delivers a plugin result for the Op with this id.
    pub async fn complete(&self, result: OpResult) {
        let mut inner = self.inner.lock().await;
        if inner.in_flight.as_deref() == Some(result.id.as_str()) {
            inner.in_flight = None;
        }
        if let Some(sender) = inner.replies.remove(&result.id) {
            let outcome = if result.ok {
                Ok(result.value.unwrap_or(Value::Null))
            } else {
                Err(result
                    .error
                    .unwrap_or_else(|| format!("plugin reported failure for op {}", result.id)))
            };
            let _ = sender.send(outcome);
        }
        drop(inner);
        self.notify.notify_one();
    }
}

fn new_id() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("{nanos:x}-{}", NEXT.fetch_add(1, Ordering::Relaxed))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Arc;

    #[tokio::test]
    async fn next_gives_nothing_when_no_op_is_queued() {
        let chain = Chain::default();
        assert!(chain.poll().await.is_none());
    }

    #[tokio::test]
    async fn a_polled_op_is_answered_through_complete() {
        let chain = Arc::new(Chain::default());
        let waiting = {
            let chain = chain.clone();
            tokio::spawn(async move {
                chain
                    .call(
                        "discord",
                        "call",
                        json!({"path": "discord.get", "args": ["/users/@me"]}),
                        Duration::from_secs(2),
                    )
                    .await
            })
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        let op = chain.poll().await.expect("the queued op");
        assert_eq!(op.tool, "discord");
        assert_eq!(op.op, "call");
        assert_eq!(
            op.args,
            json!({"path": "discord.get", "args": ["/users/@me"]})
        );

        chain
            .complete(OpResult {
                id: op.id.clone(),
                ok: true,
                value: Some(json!({"status": 200, "body": "{}"})),
                error: None,
            })
            .await;
        assert_eq!(
            waiting.await.unwrap().unwrap(),
            json!({"status": 200, "body": "{}"})
        );
    }

    #[tokio::test]
    async fn only_one_op_is_in_flight_at_a_time() {
        let chain = Arc::new(Chain::default());
        let one = {
            let chain = chain.clone();
            tokio::spawn(async move {
                chain
                    .call("a", "call", json!({}), Duration::from_secs(2))
                    .await
            })
        };
        let two = {
            let chain = chain.clone();
            tokio::spawn(async move {
                chain
                    .call("b", "call", json!({}), Duration::from_secs(2))
                    .await
            })
        };
        tokio::time::sleep(Duration::from_millis(20)).await;

        let first = chain.poll().await.expect("first op");
        assert!(chain.poll().await.is_none(), "second op waits its turn");

        chain
            .complete(OpResult {
                id: first.id.clone(),
                ok: true,
                value: Some(json!("one")),
                error: None,
            })
            .await;

        let second = chain.poll().await.expect("second op");
        assert_ne!(first.id, second.id);
        chain
            .complete(OpResult {
                id: second.id.clone(),
                ok: true,
                value: Some(json!("two")),
                error: None,
            })
            .await;

        assert_eq!(one.await.unwrap().unwrap(), json!("one"));
        assert_eq!(two.await.unwrap().unwrap(), json!("two"));
    }

    #[tokio::test]
    async fn a_call_with_no_plugin_fails_with_an_explanation() {
        let chain = Chain::default();
        let error = chain
            .call("discord", "call", json!({}), Duration::from_millis(50))
            .await
            .unwrap_err();
        assert!(
            error.contains("Discord") && error.contains("plugin"),
            "{error}"
        );
    }

    #[tokio::test]
    async fn a_plugin_error_reaches_the_tool() {
        let chain = Arc::new(Chain::default());
        let answer = {
            let chain = chain.clone();
            tokio::spawn(async move {
                chain
                    .call("eval", "eval", json!({}), Duration::from_secs(2))
                    .await
            })
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        let op = chain.poll().await.expect("op");
        chain
            .complete(OpResult {
                id: op.id,
                ok: false,
                value: None,
                error: Some("boom".into()),
            })
            .await;
        assert_eq!(answer.await.unwrap().unwrap_err(), "boom");
    }

    #[tokio::test]
    async fn a_result_for_an_unknown_id_is_ignored() {
        let chain = Chain::default();
        chain
            .complete(OpResult {
                id: "nope".into(),
                ok: true,
                value: None,
                error: None,
            })
            .await;
    }
}
