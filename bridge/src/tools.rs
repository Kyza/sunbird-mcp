use std::{collections::BTreeSet, sync::Arc};

use rmcp::model::{JsonObject, Tool, ToolAnnotations};
use serde_json::{json, Value};

/// Every Tool the bridge knows, in list order.
pub const ALL: [&str; 16] = [
    "discord_list_conversations",
    "discord_list_guilds",
    "discord_list_channels",
    "discord_list_members",
    "discord_read_messages",
    "discord_send_message",
    "discord_reply",
    "discord_edit_message",
    "discord_delete_message",
    "discord_react",
    "discord_search_messages",
    "discord_mark_read",
    "discord_set_presence",
    "discord_set_activity",
    "discord_voice_state",
    "discord_eval",
];

pub enum OpSpec {
    Chain { op: &'static str, args: Value },
    Ui,
}

fn schema(properties: Value, required: &[&str]) -> Arc<JsonObject> {
    let mut schema = json!({"type": "object", "properties": properties});
    if !required.is_empty() {
        schema["required"] = json!(required);
    }
    Arc::new(schema.as_object().cloned().unwrap_or_default())
}

fn snowflake() -> Value {
    json!({"type": "string", "description": "Discord snowflake id"})
}

pub fn all() -> Vec<Tool> {
    vec![
        Tool::new(
            "discord_list_conversations",
            "List the signed-in user's DM and group-DM channels.",
            schema(json!({}), &[]),
        ),
        Tool::new(
            "discord_list_guilds",
            "List the guilds (servers) the signed-in user belongs to.",
            schema(json!({}), &[]),
        ),
        Tool::new(
            "discord_list_channels",
            "List the channels of a guild.",
            schema(json!({"guild_id": snowflake()}), &["guild_id"]),
        ),
        Tool::new(
            "discord_list_members",
            "List members of a guild, one page at a time.",
            schema(
                json!({
                    "guild_id": snowflake(),
                    "limit": {"type": "integer", "minimum": 1, "maximum": 1000},
                    "after": snowflake(),
                }),
                &["guild_id"],
            ),
        ),
        Tool::new(
            "discord_read_messages",
            "Read recent messages in a channel, newest first. Pass before to page backwards.",
            schema(
                json!({
                    "channel_id": snowflake(),
                    "limit": {"type": "integer", "minimum": 1, "maximum": 100},
                    "before": snowflake(),
                }),
                &["channel_id"],
            ),
        ),
        Tool::new(
            "discord_send_message",
            "Send a message to a channel as the signed-in user.",
            schema(
                json!({
                    "channel_id": snowflake(),
                    "content": {"type": "string"},
                }),
                &["channel_id", "content"],
            ),
        ),
        Tool::new(
            "discord_reply",
            "Reply to a message in a channel as the signed-in user.",
            schema(
                json!({
                    "channel_id": snowflake(),
                    "message_id": snowflake(),
                    "content": {"type": "string"},
                }),
                &["channel_id", "message_id", "content"],
            ),
        ),
        Tool::new(
            "discord_edit_message",
            "Edit the text of one of the signed-in user's own messages.",
            schema(
                json!({
                    "channel_id": snowflake(),
                    "message_id": snowflake(),
                    "content": {"type": "string"},
                }),
                &["channel_id", "message_id", "content"],
            ),
        )
        .with_annotations(ToolAnnotations::new().destructive(false)),
        Tool::new(
            "discord_delete_message",
            "PERMANENTLY delete a message as the signed-in user. Destructive and irreversible.",
            schema(
                json!({
                    "channel_id": snowflake(),
                    "message_id": snowflake(),
                }),
                &["channel_id", "message_id"],
            ),
        )
        .with_annotations(ToolAnnotations::new().destructive(true)),
        Tool::new(
            "discord_react",
            "Add a reaction to a message as the signed-in user. emoji is a unicode emoji or name:id for a custom one.",
            schema(
                json!({
                    "channel_id": snowflake(),
                    "message_id": snowflake(),
                    "emoji": {"type": "string"},
                }),
                &["channel_id", "message_id", "emoji"],
            ),
        ),
        Tool::new(
            "discord_search_messages",
            "Search a guild's messages by content.",
            schema(
                json!({
                    "guild_id": snowflake(),
                    "content": {"type": "string"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 25},
                }),
                &["guild_id", "content"],
            ),
        ),
        Tool::new(
            "discord_mark_read",
            "Mark a channel as read up to and including a message.",
            schema(
                json!({
                    "channel_id": snowflake(),
                    "message_id": snowflake(),
                }),
                &["channel_id", "message_id"],
            ),
        ),
        Tool::new(
            "discord_set_presence",
            "Set presence (online status) by driving Discord's own UI. Uses the \"presence\" entry in ~/.config/sunbird-mcp/ui.json.",
            schema(json!({}), &[]),
        ),
        Tool::new(
            "discord_set_activity",
            "Set the custom activity by driving Discord's own UI. Uses the \"activity\" entry in ~/.config/sunbird-mcp/ui.json.",
            schema(json!({}), &[]),
        ),
        Tool::new(
            "discord_voice_state",
            "Join, leave or change the user's voice state by driving Discord's own UI. Uses the \"voice\" entry in ~/.config/sunbird-mcp/ui.json.",
            schema(json!({}), &[]),
        ),
        Tool::new(
            "discord_eval",
            "SECURITY: runs arbitrary JavaScript inside the Sunbird plugin with full phoenix access and the user's signed-in Discord session, bypassing every other tool switch. Destructive and unrestricted.",
            schema(json!({"code": {"type": "string"}}), &["code"]),
        )
        .with_annotations(ToolAnnotations::new().destructive(true)),
    ]
}

/// Only the Tools whose plugin switch is on. A tool nobody reported stays hidden.
pub fn visible(enabled: &BTreeSet<String>) -> Vec<Tool> {
    all()
        .into_iter()
        .filter(|tool| enabled.contains(tool.name.as_ref()))
        .collect()
}

pub fn build_op(tool: &str, args: &serde_json::Map<String, Value>) -> Result<OpSpec, String> {
    match tool {
        "discord_list_conversations" => Ok(http("GET", "/users/@me/channels".into(), None)),
        "discord_list_guilds" => Ok(http("GET", "/users/@me/guilds".into(), None)),
        "discord_list_channels" => {
            let path = format!("/guilds/{}/channels", req(args, "guild_id")?);
            Ok(http("GET", path, None))
        }
        "discord_list_members" => {
            let path = query(
                &format!("/guilds/{}/members", req(args, "guild_id")?),
                &[("limit", opt(args, "limit")), ("after", opt(args, "after"))],
            );
            Ok(http("GET", path, None))
        }
        "discord_read_messages" => {
            let path = query(
                &format!("/channels/{}/messages", req(args, "channel_id")?),
                &[
                    ("limit", opt(args, "limit")),
                    ("before", opt(args, "before")),
                ],
            );
            Ok(http("GET", path, None))
        }
        "discord_send_message" => {
            let path = format!("/channels/{}/messages", req(args, "channel_id")?);
            Ok(http(
                "POST",
                path,
                Some(json!({"content": req(args, "content")?})),
            ))
        }
        "discord_reply" => {
            let channel_id = req(args, "channel_id")?;
            let message_id = req(args, "message_id")?;
            Ok(http(
                "POST",
                format!("/channels/{channel_id}/messages"),
                Some(json!({
                    "content": req(args, "content")?,
                    "message_reference": {"message_id": message_id, "channel_id": channel_id},
                })),
            ))
        }
        "discord_edit_message" => {
            let channel_id = req(args, "channel_id")?;
            let message_id = req(args, "message_id")?;
            Ok(http(
                "PATCH",
                format!("/channels/{channel_id}/messages/{message_id}"),
                Some(json!({"content": req(args, "content")?})),
            ))
        }
        "discord_delete_message" => {
            let channel_id = req(args, "channel_id")?;
            let message_id = req(args, "message_id")?;
            Ok(http(
                "DELETE",
                format!("/channels/{channel_id}/messages/{message_id}"),
                None,
            ))
        }
        "discord_react" => {
            let channel_id = req(args, "channel_id")?;
            let message_id = req(args, "message_id")?;
            let emoji = encode(&req(args, "emoji")?);
            Ok(http(
                "PUT",
                format!("/channels/{channel_id}/messages/{message_id}/reactions/{emoji}/@me"),
                None,
            ))
        }
        "discord_search_messages" => {
            let path = query(
                &format!("/guilds/{}/messages/search", req(args, "guild_id")?),
                &[
                    ("content", Some(req(args, "content")?)),
                    ("limit", opt(args, "limit")),
                ],
            );
            Ok(http("GET", path, None))
        }
        "discord_mark_read" => {
            let channel_id = req(args, "channel_id")?;
            let message_id = req(args, "message_id")?;
            Ok(http(
                "POST",
                format!("/channels/{channel_id}/messages/{message_id}/ack"),
                None,
            ))
        }
        "discord_set_presence" | "discord_set_activity" | "discord_voice_state" => Ok(OpSpec::Ui),
        "discord_eval" => Ok(OpSpec::Chain {
            op: "eval",
            args: json!({"code": req(args, "code")?}),
        }),
        other => Err(format!("unknown tool: {other}")),
    }
}

fn http(method: &'static str, path: String, body: Option<Value>) -> OpSpec {
    let mut args = json!({"method": method, "path": path});
    if let Some(body) = body {
        args["body"] = body;
    }
    OpSpec::Chain { op: "http", args }
}

fn req(args: &serde_json::Map<String, Value>, key: &str) -> Result<String, String> {
    match args.get(key) {
        Some(Value::String(value)) => Ok(value.clone()),
        Some(Value::Number(value)) => Ok(value.to_string()),
        _ => Err(format!("missing required argument: {key}")),
    }
}

fn opt(args: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    match args.get(key) {
        Some(Value::String(value)) => Some(value.clone()),
        Some(Value::Number(value)) => Some(value.to_string()),
        _ => None,
    }
}

fn query(path: &str, pairs: &[(&str, Option<String>)]) -> String {
    let parts: Vec<String> = pairs
        .iter()
        .filter_map(|(key, value)| {
            value
                .as_ref()
                .map(|value| format!("{key}={}", encode(value)))
        })
        .collect();
    if parts.is_empty() {
        path.to_string()
    } else {
        format!("{path}?{}", parts.join("&"))
    }
}

fn encode(value: &str) -> String {
    value
        .bytes()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
                (byte as char).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn args(value: Value) -> serde_json::Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    fn chain(tool: &str, value: Value) -> (String, Value) {
        match build_op(tool, &args(value)).unwrap() {
            OpSpec::Chain { op, args } => (op.to_string(), args),
            OpSpec::Ui => panic!("{tool} should be a chain op"),
        }
    }

    #[test]
    fn lists_nothing_before_the_plugin_reports_a_switch() {
        assert!(visible(&BTreeSet::new()).is_empty());
    }

    #[test]
    fn lists_only_reported_switches_in_fixed_order() {
        let enabled = BTreeSet::from(["discord_eval".to_string(), "discord_react".to_string()]);
        let names: Vec<String> = visible(&enabled)
            .iter()
            .map(|tool| tool.name.to_string())
            .collect();
        assert_eq!(names, ["discord_react", "discord_eval"]);
        assert_eq!(all().len(), ALL.len());
    }

    #[test]
    fn every_http_tool_maps_to_its_discord_path_and_body() {
        let (op, args) = chain("discord_list_conversations", json!({}));
        assert_eq!(
            (op.as_str(), &args),
            (
                "http",
                &json!({"method": "GET", "path": "/users/@me/channels"})
            )
        );

        let (_, args) = chain("discord_list_guilds", json!({}));
        assert_eq!(args, json!({"method": "GET", "path": "/users/@me/guilds"}));

        let (_, args) = chain("discord_list_channels", json!({"guild_id": "g1"}));
        assert_eq!(
            args,
            json!({"method": "GET", "path": "/guilds/g1/channels"})
        );

        let (_, args) = chain(
            "discord_list_members",
            json!({"guild_id": "g1", "limit": 5, "after": "9"}),
        );
        assert_eq!(
            args,
            json!({"method": "GET", "path": "/guilds/g1/members?limit=5&after=9"})
        );

        let (_, args) = chain(
            "discord_read_messages",
            json!({"channel_id": "c1", "limit": 5, "before": "m9"}),
        );
        assert_eq!(
            args,
            json!({"method": "GET", "path": "/channels/c1/messages?limit=5&before=m9"})
        );

        let (_, args) = chain(
            "discord_send_message",
            json!({"channel_id": "c1", "content": "hi"}),
        );
        assert_eq!(
            args,
            json!({"method": "POST", "path": "/channels/c1/messages", "body": {"content": "hi"}})
        );

        let (_, args) = chain(
            "discord_reply",
            json!({"channel_id": "c1", "message_id": "m1", "content": "hi"}),
        );
        assert_eq!(
            args,
            json!({
                "method": "POST",
                "path": "/channels/c1/messages",
                "body": {
                    "content": "hi",
                    "message_reference": {"message_id": "m1", "channel_id": "c1"}
                }
            })
        );

        let (_, args) = chain(
            "discord_edit_message",
            json!({"channel_id": "c1", "message_id": "m1", "content": "fixed"}),
        );
        assert_eq!(
            args,
            json!({
                "method": "PATCH",
                "path": "/channels/c1/messages/m1",
                "body": {"content": "fixed"}
            })
        );

        let (_, args) = chain(
            "discord_delete_message",
            json!({"channel_id": "c1", "message_id": "m1"}),
        );
        assert_eq!(
            args,
            json!({"method": "DELETE", "path": "/channels/c1/messages/m1"})
        );

        let (_, args) = chain(
            "discord_react",
            json!({"channel_id": "c1", "message_id": "m1", "emoji": "🔥"}),
        );
        assert_eq!(
            args,
            json!({"method": "PUT", "path": "/channels/c1/messages/m1/reactions/%F0%9F%94%A5/@me"})
        );

        let (_, args) = chain(
            "discord_search_messages",
            json!({"guild_id": "g1", "content": "hello world", "limit": 5}),
        );
        assert_eq!(
            args,
            json!({"method": "GET", "path": "/guilds/g1/messages/search?content=hello%20world&limit=5"})
        );

        let (_, args) = chain(
            "discord_mark_read",
            json!({"channel_id": "c1", "message_id": "m1"}),
        );
        assert_eq!(
            args,
            json!({"method": "POST", "path": "/channels/c1/messages/m1/ack"})
        );
    }

    #[test]
    fn encodes_a_custom_emoji_name_and_id() {
        let (_, args) = chain(
            "discord_react",
            json!({"channel_id": "c1", "message_id": "m1", "emoji": "wave:123"}),
        );
        assert_eq!(
            args["path"],
            json!("/channels/c1/messages/m1/reactions/wave%3A123/@me")
        );
    }

    #[test]
    fn eval_maps_to_the_eval_op() {
        let (op, args) = chain("discord_eval", json!({"code": "1+1"}));
        assert_eq!((op.as_str(), &args), ("eval", &json!({"code": "1+1"})));
    }

    #[test]
    fn the_three_ui_tools_map_to_the_ui_map() {
        for tool in [
            "discord_set_presence",
            "discord_set_activity",
            "discord_voice_state",
        ] {
            assert!(matches!(
                build_op(tool, &args(json!({}))).unwrap(),
                OpSpec::Ui
            ));
        }
    }

    #[test]
    fn a_missing_argument_is_named_in_the_error() {
        let error = build_op("discord_send_message", &args(json!({"content": "hi"})))
            .err()
            .expect("must fail");
        assert!(error.contains("channel_id"), "{error}");
    }

    #[test]
    fn destructive_and_eval_descriptions_are_honest() {
        let tools = all();
        let delete = tools
            .iter()
            .find(|tool| tool.name == "discord_delete_message")
            .unwrap();
        let delete_text = delete.description.as_deref().unwrap().to_string();
        assert!(
            delete_text.to_lowercase().contains("permanent"),
            "{delete_text}"
        );

        let eval = tools
            .iter()
            .find(|tool| tool.name == "discord_eval")
            .unwrap();
        let eval_text = eval.description.as_deref().unwrap().to_lowercase();
        for word in ["arbitrary", "session", "bypass"] {
            assert!(
                eval_text.contains(word),
                "eval description misses {word}: {eval_text}"
            );
        }
    }
}
