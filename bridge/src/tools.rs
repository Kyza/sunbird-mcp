use std::{collections::BTreeSet, sync::Arc};

use rmcp::model::{JsonObject, Tool, ToolAnnotations};
use serde_json::{json, Value};

/// The Tool→switch map (ADR 0007). One entry per Tool; the plugin gates on the name it receives.
pub const MAP: [(&str, &str); 19] = [
    ("discord_get_conversations", "read_channels"),
    ("discord_get_guilds", "read_guilds"),
    ("discord_get_channels", "read_channels"),
    ("discord_get_messages", "read_messages"),
    ("discord_search_messages", "read_messages"),
    ("discord_search_members", "read_users"),
    ("discord_get_user", "read_users"),
    ("discord_get_guild", "read_guilds"),
    ("discord_get_channel", "read_channels"),
    ("discord_send_message", "send"),
    ("discord_reply", "send"),
    ("discord_edit_message", "edit"),
    ("discord_delete_message", "delete"),
    ("discord_react", "react"),
    ("discord_mark_read", "react"),
    ("discord_set_presence", "presence"),
    ("discord_set_activity", "presence"),
    ("discord_voice_state", "presence"),
    ("discord_eval", "eval"),
];

/// Every switch PROTOCOL names, in its order.
pub const SWITCHES: [&str; 10] = [
    "read_messages",
    "read_channels",
    "read_guilds",
    "read_users",
    "send",
    "edit",
    "delete",
    "react",
    "presence",
    "eval",
];

/// The switch a Tool belongs to, and the proof that the Tool exists.
pub fn switch_of(tool: &str) -> Option<&'static str> {
    MAP.iter()
        .find(|(name, _)| *name == tool)
        .map(|(_, switch)| *switch)
}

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

fn limit() -> Value {
    json!({"type": "integer", "minimum": 1, "maximum": 100,
           "description": "Rows to answer, at most 100"})
}

/// Tools in `MAP` order. A plural Tool's schema also carries `limit` and `after`.
pub fn all() -> Vec<Tool> {
    vec![
        Tool::new(
            "discord_get_conversations",
            "Get the signed-in user's DM and group-DM channels.",
            schema(json!({"limit": limit(), "after": snowflake()}), &[]),
        ),
        Tool::new(
            "discord_get_guilds",
            "Get the guilds (servers) the signed-in user belongs to.",
            schema(json!({"limit": limit(), "after": snowflake()}), &[]),
        ),
        Tool::new(
            "discord_get_channels",
            "Get the channels of a guild.",
            schema(
                json!({"guild_id": snowflake(), "limit": limit(), "after": snowflake()}),
                &["guild_id"],
            ),
        ),
        Tool::new(
            "discord_get_messages",
            "Get recent messages in a channel, newest first. Pass before to page backwards.",
            schema(
                json!({
                    "channel_id": snowflake(),
                    "limit": limit(),
                    "before": snowflake(),
                    "after": snowflake(),
                }),
                &["channel_id"],
            ),
        ),
        Tool::new(
            "discord_search_messages",
            "Search a guild's messages by content.",
            schema(
                json!({
                    "guild_id": snowflake(),
                    "content": {"type": "string"},
                    "limit": limit(),
                    "after": snowflake(),
                }),
                &["guild_id", "content"],
            ),
        ),
        Tool::new(
            "discord_search_members",
            "Search a guild's members by name. Unverified for user sessions: it may answer Missing Access.",
            schema(
                json!({
                    "guild_id": snowflake(),
                    "query": {"type": "string"},
                    "limit": limit(),
                    "after": snowflake(),
                }),
                &["guild_id", "query"],
            ),
        ),
        Tool::new(
            "discord_get_user",
            "Get one user whole. Pass guild_id to include their member object there, if the session may read it.",
            schema(json!({"user_id": snowflake(), "guild_id": snowflake()}), &["user_id"]),
        ),
        Tool::new(
            "discord_get_guild",
            "Get one guild whole, with member and presence counts.",
            schema(json!({"guild_id": snowflake()}), &["guild_id"]),
        ),
        Tool::new(
            "discord_get_channel",
            "Get one channel whole.",
            schema(json!({"channel_id": snowflake()}), &["channel_id"]),
        ),
        Tool::new(
            "discord_send_message",
            "Send a message to a channel as the signed-in user.",
            schema(
                json!({"channel_id": snowflake(), "content": {"type": "string"}}),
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
                json!({"channel_id": snowflake(), "message_id": snowflake()}),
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
            "discord_mark_read",
            "Mark a channel as read up to and including a message.",
            schema(
                json!({"channel_id": snowflake(), "message_id": snowflake()}),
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

/// Only the Tools whose switch the plugin reports on. A switch nobody reported stays off.
pub fn visible(enabled: &BTreeSet<String>) -> Vec<Tool> {
    all()
        .into_iter()
        .filter(|tool| switch_of(&tool.name).is_some_and(|switch| enabled.contains(switch)))
        .collect()
}

pub fn build_op(tool: &str, args: &serde_json::Map<String, Value>) -> Result<OpSpec, String> {
    match tool {
        "discord_get_conversations" => Ok(http("GET", "/users/@me/channels".into(), None)),
        "discord_get_guilds" => Ok(http("GET", "/users/@me/guilds".into(), None)),
        "discord_get_channels" => {
            let path = format!("/guilds/{}/channels", req(args, "guild_id")?);
            Ok(http("GET", path, None))
        }
        "discord_get_messages" => {
            let path = query(
                &format!("/channels/{}/messages", req(args, "channel_id")?),
                &[
                    ("limit", opt(args, "limit")),
                    ("before", opt(args, "before")),
                ],
            );
            Ok(http("GET", path, None))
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
        "discord_search_members" => {
            let path = query(
                &format!("/guilds/{}/members/search", req(args, "guild_id")?),
                &[
                    ("query", Some(req(args, "query")?)),
                    ("limit", opt(args, "limit")),
                ],
            );
            Ok(http("GET", path, None))
        }
        "discord_get_user" => {
            let path = format!("/users/{}", req(args, "user_id")?);
            Ok(http("GET", path, None))
        }
        "discord_get_guild" => {
            let path = format!("/guilds/{}?with_counts=true", req(args, "guild_id")?);
            Ok(http("GET", path, None))
        }
        "discord_get_channel" => {
            let path = format!("/channels/{}", req(args, "channel_id")?);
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

/// `discord_get_user`'s optional second call: the member object, `null` when forbidden.
pub fn member_path(guild_id: &str, user_id: &str) -> String {
    format!("/guilds/{guild_id}/members/{user_id}")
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
    fn every_tool_belongs_to_exactly_one_switch() {
        let mut seen = BTreeSet::new();
        for (tool, switch) in MAP {
            assert!(seen.insert(tool), "{tool} appears twice in MAP");
            assert!(
                SWITCHES.contains(&switch),
                "{tool} has unknown switch {switch}"
            );
        }
    }

    #[test]
    fn every_switch_protocol_names_is_in_the_map() {
        for switch in SWITCHES {
            assert!(
                MAP.iter().any(|(_, mapped)| *mapped == switch),
                "switch {switch} covers no Tool"
            );
        }
    }

    #[test]
    fn the_tool_list_is_the_map_in_order() {
        let names: Vec<String> = all().iter().map(|tool| tool.name.to_string()).collect();
        let mapped: Vec<&str> = MAP.iter().map(|(tool, _)| *tool).collect();
        assert_eq!(names, mapped);
    }

    #[test]
    fn lists_nothing_before_the_plugin_reports_a_switch() {
        assert!(visible(&BTreeSet::new()).is_empty());
    }

    #[test]
    fn one_switch_lists_every_tool_it_covers() {
        let enabled = BTreeSet::from(["react".to_string()]);
        let names: Vec<String> = visible(&enabled)
            .iter()
            .map(|tool| tool.name.to_string())
            .collect();
        assert_eq!(names, ["discord_react", "discord_mark_read"]);

        let enabled = BTreeSet::from(SWITCHES.map(str::to_string));
        assert_eq!(visible(&enabled).len(), MAP.len());
    }

    #[test]
    fn every_http_tool_maps_to_its_discord_path_and_body() {
        let (op, args) = chain("discord_get_conversations", json!({}));
        assert_eq!(
            (op.as_str(), &args),
            (
                "http",
                &json!({"method": "GET", "path": "/users/@me/channels"})
            )
        );

        let (_, args) = chain("discord_get_guilds", json!({}));
        assert_eq!(args, json!({"method": "GET", "path": "/users/@me/guilds"}));

        let (_, args) = chain("discord_get_channels", json!({"guild_id": "g1"}));
        assert_eq!(
            args,
            json!({"method": "GET", "path": "/guilds/g1/channels"})
        );

        let (_, args) = chain(
            "discord_get_messages",
            json!({"channel_id": "c1", "limit": 5, "before": "m9", "after": "m1"}),
        );
        assert_eq!(
            args,
            json!({"method": "GET", "path": "/channels/c1/messages?limit=5&before=m9"})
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
            "discord_search_members",
            json!({"guild_id": "g1", "query": "tester", "limit": 10}),
        );
        assert_eq!(
            args,
            json!({"method": "GET", "path": "/guilds/g1/members/search?query=tester&limit=10"})
        );

        let (_, args) = chain("discord_get_user", json!({"user_id": "u1"}));
        assert_eq!(args, json!({"method": "GET", "path": "/users/u1"}));

        let (_, args) = chain("discord_get_guild", json!({"guild_id": "g1"}));
        assert_eq!(
            args,
            json!({"method": "GET", "path": "/guilds/g1?with_counts=true"})
        );

        let (_, args) = chain("discord_get_channel", json!({"channel_id": "c1"}));
        assert_eq!(args, json!({"method": "GET", "path": "/channels/c1"}));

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
