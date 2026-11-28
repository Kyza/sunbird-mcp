//! Plural Tools answer whitelisted Rows in an envelope; writes answer one small object.
//! Detail Tools skip this module — PROTOCOL has them answer the entity whole (ADR 0008).

use serde_json::{json, Map, Value};

/// PROTOCOL: at most 100 Rows per answer.
pub const PAGE: usize = 100;

const PLURAL: [&str; 6] = [
    "discord_get_conversations",
    "discord_get_guilds",
    "discord_get_channels",
    "discord_get_messages",
    "discord_search_messages",
    "discord_search_members",
];

fn is_plural(tool: &str) -> bool {
    PLURAL.contains(&tool)
}

/// A successful Discord body, parsed when the plugin sent it as text.
pub fn body(op_value: &Value) -> Value {
    match op_value.get("body") {
        Some(Value::String(text)) => {
            serde_json::from_str(text).unwrap_or_else(|_| Value::String(text.clone()))
        }
        Some(other) => other.clone(),
        None => Value::Null,
    }
}

/// `{"error": <Discord's message>, "code": <code>}`; the status alone when Discord sent no JSON.
pub fn error(status: u64, body: &Value) -> Value {
    match (
        body.get("message").and_then(Value::as_str),
        body.get("code"),
    ) {
        (Some(message), Some(code)) => json!({"error": message, "code": code}),
        _ => json!({"error": format!("Discord returned HTTP {status}")}),
    }
}

/// Turn a successful Discord body into the answer the model sees.
pub fn answer(tool: &str, args: &Map<String, Value>, body: &Value) -> Value {
    if is_plural(tool) {
        let limit = num(args, "limit").unwrap_or(PAGE).clamp(1, PAGE);
        rows(tool, &fetched(body), text(args, "after").as_deref(), limit)
    } else if let Some(written) = write(tool, args, body) {
        written
    } else {
        body.clone()
    }
}

/// The entities a plural answer is built from: an array, or a search's `messages` groups.
fn fetched(body: &Value) -> Vec<&Value> {
    let mut out: Vec<&Value> = Vec::new();
    if let Some(items) = body.as_array() {
        out.extend(items);
    }
    for group in body
        .get("messages")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        for message in group.as_array().into_iter().flatten() {
            // Search results carry unhighlighted context messages, flagged `hit: false`.
            if message.get("hit").and_then(Value::as_bool) != Some(false) {
                out.push(message);
            }
        }
    }
    out
}

fn rows(tool: &str, all: &[&Value], after: Option<&str>, limit: usize) -> Value {
    let start = after
        // shortcut: an unknown `after` starts over rather than looping; Discord hands back live ids only.
        .and_then(|after| {
            all.iter()
                .position(|entity| entity_id(tool, entity) == Some(after))
        })
        .map_or(0, |index| index + 1);
    let mapped: Vec<Value> = all[start..]
        .iter()
        .filter_map(|entity| row(tool, entity))
        .collect();
    let remaining = mapped.len().saturating_sub(limit);
    let page: Vec<Value> = mapped.into_iter().take(limit).collect();
    let more = match (remaining, page.last().and_then(|last| last["id"].as_str())) {
        (0, _) | (_, None) => Value::Null,
        (remaining, Some(last)) => json!({"after": last, "remaining": remaining}),
    };
    json!({"rows": page, "more": more})
}

fn entity_id<'a>(tool: &str, entity: &'a Value) -> Option<&'a str> {
    if tool == "discord_search_members" {
        entity.get("user").unwrap_or(entity)["id"].as_str()
    } else {
        entity["id"].as_str()
    }
}

fn row(tool: &str, entity: &Value) -> Option<Value> {
    match tool {
        "discord_get_conversations" => Some(json!({
            "id": entity["id"],
            "type": if entity["type"].as_u64() == Some(1) { "dm" } else { "group" },
            "name": entity["name"],
            "recipients": users(entity.get("recipients")),
        })),
        "discord_get_guilds" => Some(json!({
            "id": entity["id"],
            "name": entity["name"],
            "owner": entity["owner"],
        })),
        "discord_get_channels" => {
            let kind = match entity["type"].as_u64()? {
                0 => "text",
                2 => "voice",
                5 => "announcement",
                13 => "stage",
                15 => "forum",
                16 => "media",
                // shortcut: categories and unlisted kinds (threads) are omitted until a caller needs them.
                _ => return None,
            };
            Some(json!({
                "id": entity["id"],
                "name": entity["name"],
                "type": kind,
                "parent": entity["parent_id"],
            }))
        }
        "discord_get_messages" | "discord_search_messages" => {
            let mut row = json!({
                "id": entity["id"],
                "author": entity.get("author").map(user).unwrap_or(Value::Null),
                "content": entity["content"],
                "timestamp": entity["timestamp"],
                "edited_timestamp": entity["edited_timestamp"],
                "reply_to": entity.get("referenced_message").map(reply_to).unwrap_or(Value::Null),
                "attachments": attachments(entity.get("attachments")),
                "reactions": reactions(entity.get("reactions")),
            });
            if tool == "discord_search_messages" {
                row["channel_id"] = entity["channel_id"].clone();
            }
            Some(row)
        }
        "discord_search_members" => {
            let user = entity.get("user").unwrap_or(entity);
            Some(json!({
                "id": user["id"],
                "username": user["username"],
                "global_name": user["global_name"],
                "nick": entity["nick"],
            }))
        }
        _ => None,
    }
}

fn user(user: &Value) -> Value {
    json!({
        "id": user["id"],
        "username": user["username"],
        "global_name": user["global_name"],
    })
}

fn users(value: Option<&Value>) -> Value {
    Value::Array(
        value
            .and_then(Value::as_array)
            .map(|list| list.iter().map(user).collect())
            .unwrap_or_default(),
    )
}

/// A reply's own `content` is empty; `referenced_message` is where its text lives.
fn reply_to(message: &Value) -> Value {
    if message.is_null() {
        return Value::Null;
    }
    json!({
        "id": message["id"],
        "author": message.get("author").map(user).unwrap_or(Value::Null),
        "content": message["content"],
    })
}

fn attachments(value: Option<&Value>) -> Value {
    Value::Array(
        value
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .map(|a| {
                        json!({
                            "filename": a["filename"],
                            "url": a["url"],
                            "content_type": a["content_type"],
                            "size": a["size"],
                        })
                    })
                    .collect()
            })
            .unwrap_or_default(),
    )
}

fn reactions(value: Option<&Value>) -> Value {
    Value::Array(
        value
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .map(|r| {
                        json!({
                            "emoji": emoji(&r["emoji"]),
                            "count": r["count"],
                            "me": r["me"],
                        })
                    })
                    .collect()
            })
            .unwrap_or_default(),
    )
}

/// `name:id` for a custom emoji — the same form `discord_react` takes — else the unicode char.
fn emoji(emoji: &Value) -> Value {
    match emoji["id"].as_str() {
        Some(id) => json!(format!(
            "{}:{id}",
            emoji["name"].as_str().unwrap_or_default()
        )),
        None => emoji["name"].clone(),
    }
}

/// Writes answer the small objects PROTOCOL lists; None means "not a write".
fn write(tool: &str, args: &Map<String, Value>, body: &Value) -> Option<Value> {
    Some(match tool {
        "discord_send_message" | "discord_reply" => json!({
            "id": body["id"],
            "channel_id": body
                .get("channel_id")
                .or_else(|| args.get("channel_id"))
                .cloned()
                .unwrap_or(Value::Null),
        }),
        "discord_edit_message" => json!({
            "id": body["id"],
            "edited_timestamp": body["edited_timestamp"],
        }),
        "discord_delete_message" => json!({"deleted": arg(args, "message_id")}),
        "discord_react" => json!({
            "emoji": arg(args, "emoji"),
            "message_id": arg(args, "message_id"),
        }),
        "discord_mark_read" => json!({"read_up_to": arg(args, "message_id")}),
        _ => return None,
    })
}

fn arg(args: &Map<String, Value>, key: &str) -> Value {
    args.get(key).cloned().unwrap_or(Value::Null)
}

fn text(args: &Map<String, Value>, key: &str) -> Option<String> {
    match args.get(key) {
        Some(Value::String(value)) => Some(value.clone()),
        Some(Value::Number(value)) => Some(value.to_string()),
        _ => None,
    }
}

fn num(args: &Map<String, Value>, key: &str) -> Option<usize> {
    match args.get(key) {
        Some(Value::Number(value)) => value.as_u64().map(|n| n as usize),
        Some(Value::String(value)) => value.parse().ok(),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn args(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    /// The fields ADR 0005 named as bloat, plus the newest additions.
    const NOISE: [&str; 6] = [
        "collectibles",
        "nameplate",
        "display_name_styles",
        "permission_overwrites",
        "analytics_id",
        "banner_color",
    ];

    fn leaked(value: &Value) -> Vec<&str> {
        NOISE
            .iter()
            .copied()
            .filter(|key| {
                let text = value.to_string();
                text.contains(&format!("\"{key}\""))
            })
            .collect()
    }

    fn realistic_user() -> Value {
        json!({
            "id": "7", "username": "tester", "discriminator": "0", "global_name": "Sunbird MCP",
            "avatar": "abc", "avatar_decoration_data": null, "bot": false, "system": false,
            "mfa_enabled": false, "banner": null, "banner_color": "#1e1e2e", "accent_color": null,
            "locale": "en-US", "verified": true, "email": "k@example.com", "flags": 64,
            "premium_type": 2, "public_flags": 64, "purchased_flags": 0, "phone": null,
            "nsfw_allowed": true, "bio": "", "pronouns": "",
            "collectibles": {"nameplate": {"sku_id": "1", "asset": "a", "label": "x"}},
            "primary_guild": {"identity_guild_id": "9", "identity_enabled": true},
            "nameplate": {"sku_id": "1", "asset": "a", "label": "x"},
            "display_name_styles": {"font_id": 3, "effect_id": 2, "colors": [1, 2]},
            "analytics_id": "deadbeef",
        })
    }

    #[test]
    fn conversations_keep_only_id_type_name_and_recipients() {
        let channel = json!({
            "id": "c1", "type": 3, "name": "the boys", "guild_id": null,
            "permission_overwrites": [{"id": "1", "type": 0, "allow": "8"}],
            "recipients": [realistic_user()], "analytics_id": "x", "flags": 0,
        });
        let group_answer = answer(
            "discord_get_conversations",
            &args(json!({})),
            &json!([channel]),
        );
        assert_eq!(
            group_answer["rows"][0],
            json!({
                "id": "c1", "type": "group", "name": "the boys",
                "recipients": [{"id": "7", "username": "tester", "global_name": "Sunbird MCP"}],
            })
        );
        assert!(leaked(&group_answer).is_empty(), "{group_answer}");

        let dm = json!({"id": "c2", "type": 1, "name": null, "recipients": [realistic_user()]});
        let dm_answer = answer("discord_get_conversations", &args(json!({})), &json!([dm]));
        assert_eq!(dm_answer["rows"][0]["type"], "dm");
        assert_eq!(dm_answer["more"], Value::Null);
    }

    #[test]
    fn guilds_keep_only_id_name_and_owner() {
        let guild = json!({
            "id": "g1", "name": "Owls", "owner": true, "icon": "i", "features": ["COMMUNITY"],
            "permissions": "8", "approximate_member_count": 90, "analytics_id": "x",
        });
        let answer = answer("discord_get_guilds", &args(json!({})), &json!([guild]));
        assert_eq!(
            answer["rows"][0],
            json!({"id": "g1", "name": "Owls", "owner": true})
        );
        assert!(leaked(&answer).is_empty());
    }

    #[test]
    fn channels_drop_categories_and_speak_types_in_words() {
        let bodies = json!([
            {"id": "1", "name": "general", "type": 0, "parent_id": "9",
             "permission_overwrites": [{"id": "1"}], "analytics_id": "x", "topic": "hi"},
            {"id": "2", "name": "Voice", "type": 2, "parent_id": null},
            {"id": "3", "name": "cat", "type": 4},
            {"id": "4", "name": "thr", "type": 11},
        ]);
        let answer = answer(
            "discord_get_channels",
            &args(json!({"guild_id": "g1"})),
            &bodies,
        );
        assert_eq!(
            answer["rows"],
            json!([
                {"id": "1", "name": "general", "type": "text", "parent": "9"},
                {"id": "2", "name": "Voice", "type": "voice", "parent": null},
            ])
        );
        assert!(leaked(&answer).is_empty(), "{answer}");
    }

    fn realistic_message(referenced: Value) -> Value {
        json!({
            "id": "m1", "type": 19, "content": "", "channel_id": "c1", "guild_id": "g1",
            "author": realistic_user(), "attachments": [
                {"id": "a1", "filename": "p.png", "url": "https://cdn/p.png",
                 "content_type": "image/png", "size": 12, "proxy_url": "https://p", "width": 1,
                 "height": 2, "ephemeral": false}
            ],
            "embeds": [{"type": "rich"}], "mentions": [], "mention_roles": [], "pinned": false,
            "mention_everyone": false, "tts": false,
            "timestamp": "2026-11-28T10:00:00.000000+00:00",
            "edited_timestamp": null, "flags": 0, "components": [],
            "message_reference": {"message_id": "m0", "channel_id": "c1"},
            "referenced_message": referenced,
            "reactions": [{"emoji": {"id": null, "name": "🔥"}, "count": 2, "me": true,
                           "count_details": {"burst": 0, "normal": 2}}],
            "sticker_items": [], "position": 3, "analytics_id": "x",
            "collectibles": {"nameplate": {"sku_id": "1"}},
        })
    }

    #[test]
    fn messages_are_projected_and_a_replys_text_comes_from_the_referenced_message() {
        let referenced = json!({
            "id": "m0", "content": "the original text", "author": realistic_user(),
            "channel_id": "c1", "permission_overwrites": [], "analytics_id": "y",
            "collectibles": {"nameplate": {"sku_id": "1"}},
        });
        let answer = answer(
            "discord_get_messages",
            &args(json!({"channel_id": "c1"})),
            &json!([realistic_message(referenced)]),
        );
        assert_eq!(
            answer["rows"][0],
            json!({
                "id": "m1",
                "author": {"id": "7", "username": "tester", "global_name": "Sunbird MCP"},
                "content": "",
                "timestamp": "2026-11-28T10:00:00.000000+00:00",
                "edited_timestamp": null,
                "reply_to": {
                    "id": "m0",
                    "author": {"id": "7", "username": "tester", "global_name": "Sunbird MCP"},
                    "content": "the original text",
                },
                "attachments": [{
                    "filename": "p.png", "url": "https://cdn/p.png",
                    "content_type": "image/png", "size": 12,
                }],
                "reactions": [{"emoji": "🔥", "count": 2, "me": true}],
            })
        );
        assert!(leaked(&answer).is_empty(), "{answer}");
    }

    #[test]
    fn a_plain_message_has_no_reply_and_a_custom_emoji_keeps_its_id() {
        let mut message = realistic_message(Value::Null);
        message["reactions"] =
            json!([{"emoji": {"id": "123", "name": "wave"}, "count": 1, "me": false}]);
        let answer = answer(
            "discord_get_messages",
            &args(json!({"channel_id": "c1"})),
            &json!([message]),
        );
        assert_eq!(answer["rows"][0]["reply_to"], Value::Null);
        assert_eq!(answer["rows"][0]["reactions"][0]["emoji"], "wave:123");
    }

    #[test]
    fn search_messages_adds_channel_id_and_skips_context_hits() {
        let body = json!({"total": 2, "messages": [
            [realistic_message(Value::Null)],
            [{"id": "m9", "content": "context", "hit": false, "analytics_id": "z"}],
        ]});
        let answer = answer(
            "discord_search_messages",
            &args(json!({"guild_id": "g1", "content": "x"})),
            &body,
        );
        assert_eq!(answer["rows"].as_array().unwrap().len(), 1);
        assert_eq!(answer["rows"][0]["channel_id"], "c1");
    }

    #[test]
    fn members_project_the_user_and_nick() {
        let member = json!({
            "user": realistic_user(), "nick": "k", "roles": ["1"], "joined_at": "2020-01-01",
            "premium_since": null, "deaf": false, "mute": false, "pending": false,
            "permissions": "8", "collectibles": {"nameplate": {"sku_id": "1"}},
            "avatar_decoration_data": null, "banner": null,
        });
        let answer = answer(
            "discord_search_members",
            &args(json!({"guild_id": "g1", "query": "k"})),
            &json!([member]),
        );
        assert_eq!(
            answer["rows"][0],
            json!({"id": "7", "username": "tester", "global_name": "Sunbird MCP", "nick": "k"})
        );
        assert!(leaked(&answer).is_empty());
    }

    #[test]
    fn detail_tools_pass_the_entity_through_untouched() {
        let guild = json!({
            "id": "g1", "name": "Owls", "owner_id": "7",
            "approximate_member_count": 90, "analytics_id": "x", "features": ["COMMUNITY"],
        });
        assert_eq!(answer("discord_get_guild", &args(json!({})), &guild), guild);
        let channel = json!({"id": "c1", "type": 0, "permission_overwrites": [{"id": "1"}]});
        assert_eq!(
            answer("discord_get_channel", &args(json!({})), &channel),
            channel
        );
    }

    #[test]
    fn a_long_list_is_capped_and_sliced_from_after() {
        let all: Vec<Value> = (0..214)
            .map(|n| json!({"id": n.to_string(), "content": "x", "channel_id": "c1"}))
            .collect();
        let all = Value::Array(all);
        let limit = args(json!({"limit": 1000}));

        let first = answer("discord_get_messages", &limit, &all);
        assert_eq!(first["rows"].as_array().unwrap().len(), PAGE);
        assert_eq!(first["rows"][0]["id"], "0");
        assert_eq!(first["more"], json!({"after": "99", "remaining": 114}));

        let second = answer("discord_get_messages", &args(json!({"after": "99"})), &all);
        assert_eq!(second["rows"][0]["id"], "100");
        assert_eq!(second["more"], json!({"after": "199", "remaining": 14}));

        let third = answer("discord_get_messages", &args(json!({"after": "199"})), &all);
        assert_eq!(third["rows"].as_array().unwrap().len(), 14);
        assert_eq!(third["more"], Value::Null);
    }

    #[test]
    fn a_short_list_never_offers_more_and_a_small_limit_is_honoured() {
        let two = json!([{"id": "1"}, {"id": "2"}]);
        assert_eq!(
            answer("discord_get_guilds", &args(json!({"limit": 5})), &two)["more"],
            Value::Null
        );
        let answer = answer("discord_get_guilds", &args(json!({"limit": 1})), &two);
        assert_eq!(answer["rows"].as_array().unwrap().len(), 1);
        assert_eq!(answer["more"], json!({"after": "1", "remaining": 1}));
    }

    #[test]
    fn writes_answer_the_small_objects() {
        let sent = json!({"id": "m5", "channel_id": "c1", "content": "hi", "author": {}});
        assert_eq!(
            answer(
                "discord_send_message",
                &args(json!({"channel_id": "c1", "content": "hi"})),
                &sent
            ),
            json!({"id": "m5", "channel_id": "c1"})
        );
        assert_eq!(
            answer(
                "discord_edit_message",
                &args(json!({"channel_id": "c1", "message_id": "m1", "content": "x"})),
                &json!({"id": "m1", "edited_timestamp": "2026-11-28T10:00:00+00:00"}),
            ),
            json!({"id": "m1", "edited_timestamp": "2026-11-28T10:00:00+00:00"})
        );
        assert_eq!(
            answer(
                "discord_delete_message",
                &args(json!({"channel_id": "c1", "message_id": "m1"})),
                &Value::Null
            ),
            json!({"deleted": "m1"})
        );
        assert_eq!(
            answer(
                "discord_react",
                &args(json!({"channel_id": "c1", "message_id": "m1", "emoji": "🔥"})),
                &Value::Null
            ),
            json!({"emoji": "🔥", "message_id": "m1"})
        );
        assert_eq!(
            answer(
                "discord_mark_read",
                &args(json!({"channel_id": "c1", "message_id": "m7"})),
                &Value::Null
            ),
            json!({"read_up_to": "m7"})
        );
    }

    #[test]
    fn a_failure_is_discords_message_and_code() {
        let body = json!({"message": "Missing Access", "code": 50001});
        assert_eq!(
            error(403, &body),
            json!({"error": "Missing Access", "code": 50001})
        );
        assert_eq!(
            error(500, &json!("<html>")),
            json!({"error": "Discord returned HTTP 500"})
        );
    }

    #[test]
    fn the_body_is_parsed_when_the_plugin_sent_text() {
        assert_eq!(
            body(&json!({"status": 200, "body": "[{\"id\":\"1\"}]"})),
            json!([{"id": "1"}])
        );
        assert_eq!(
            body(&json!({"status": 200, "body": [{"id": "1"}]})),
            json!([{"id": "1"}])
        );
        assert_eq!(body(&json!({"status": 204})), Value::Null);
    }
}
