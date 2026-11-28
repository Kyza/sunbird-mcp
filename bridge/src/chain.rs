use std::{
    collections::{HashMap, VecDeque},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::{oneshot, Mutex, Notify};

/// How long a tool call waits for the plugin before giving up.
pub const CALL_TIMEOUT: Duration = Duration::from_secs(15);

pub const NO_PLUGIN: &str =
    "no Sunbird plugin answered within 15s; check that Discord and Sunbird are running and the sunbird-mcp plugin is enabled";

/// One execution primitive, as it travels over the chain.
#[derive(Clone, Debug, Serialize)]
pub struct Op {
    pub id: String,
    pub tool: String,
    pub switch: String,
    pub op: String,
    pub args: Value,
}

/// The plugin's POST /result body.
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
    /// Queue an Op and wait up to [`CALL_TIMEOUT`] for its result.
    pub async fn call(
        &self,
        tool: &str,
        switch: &str,
        op: &str,
        args: Value,
    ) -> Result<Value, String> {
        self.call_timeout(tool, switch, op, args, CALL_TIMEOUT)
            .await
    }

    async fn call_timeout(
        &self,
        tool: &str,
        switch: &str,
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
                switch: switch.to_string(),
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
                Err(NO_PLUGIN.into())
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

    /// Pick up one Op, holding until `wait` expires. None means "nothing".
    pub async fn next(&self, wait: Duration) -> Option<Op> {
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            if let Some(op) = self.take().await {
                return Some(op);
            }
            match tokio::time::timeout_at(deadline, self.notify.notified()).await {
                Ok(()) => continue,
                Err(_) => return self.take().await,
            }
        }
    }

    async fn take(&self) -> Option<Op> {
        let mut inner = self.inner.lock().await;
        if inner.in_flight.is_some() {
            return None;
        }
        let op = inner.queue.pop_front()?;
        inner.in_flight = Some(op.id.clone());
        Some(op)
    }

    /// Deliver a plugin result for the Op with this id.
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
    use std::sync::atomic::{AtomicU64, Ordering};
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
    use std::time::Instant;

    #[tokio::test]
    async fn next_gives_nothing_when_no_op_arrives() {
        let chain = Chain::default();
        let started = Instant::now();
        assert!(chain.next(Duration::from_millis(80)).await.is_none());
        assert!(started.elapsed() >= Duration::from_millis(80));
    }

    #[tokio::test]
    async fn held_next_is_woken_by_a_queued_op() {
        let chain = Arc::new(Chain::default());
        let waiting = {
            let chain = chain.clone();
            tokio::spawn(async move { chain.next(Duration::from_secs(2)).await })
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        let answer = {
            let chain = chain.clone();
            tokio::spawn(async move {
                chain
                    .call(
                        "discord_send_message",
                        "send",
                        "http",
                        json!({"method": "POST"}),
                    )
                    .await
            })
        };

        let op = waiting.await.unwrap().expect("held /next must see the op");
        assert_eq!(op.tool, "discord_send_message");
        assert_eq!(op.switch, "send");
        assert_eq!(op.op, "http");
        assert_eq!(op.args, json!({"method": "POST"}));

        chain
            .complete(OpResult {
                id: op.id.clone(),
                ok: true,
                value: Some(json!({"status": 200, "body": "{}"})),
                error: None,
            })
            .await;
        assert_eq!(
            answer.await.unwrap().unwrap(),
            json!({"status": 200, "body": "{}"})
        );
    }

    #[tokio::test]
    async fn only_one_op_is_in_flight_at_a_time() {
        let chain = Arc::new(Chain::default());
        let one = {
            let chain = chain.clone();
            tokio::spawn(async move { chain.call("a", "react", "http", json!({})).await })
        };
        let two = {
            let chain = chain.clone();
            tokio::spawn(async move { chain.call("b", "send", "http", json!({})).await })
        };

        let first = chain.next(Duration::from_secs(1)).await.expect("first op");
        assert!(chain.next(Duration::from_millis(50)).await.is_none());
        chain
            .complete(OpResult {
                id: first.id.clone(),
                ok: true,
                value: Some(json!("one")),
                error: None,
            })
            .await;

        let second = chain.next(Duration::from_secs(1)).await.expect("second op");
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
            .call_timeout(
                "discord_get_guilds",
                "read_guilds",
                "http",
                json!({}),
                Duration::from_millis(50),
            )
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
                    .call("discord_eval", "eval", "discord_eval", json!({}))
                    .await
            })
        };
        let op = chain.next(Duration::from_secs(1)).await.expect("op");
        chain
            .complete(OpResult {
                id: op.id,
                ok: false,
                value: None,
                error: Some(
                    "tool discord_eval is switched off in the Sunbird plugin settings".into(),
                ),
            })
            .await;
        assert_eq!(
            answer.await.unwrap().unwrap_err(),
            "tool discord_eval is switched off in the Sunbird plugin settings"
        );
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
