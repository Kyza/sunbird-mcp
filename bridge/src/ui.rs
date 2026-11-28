use std::path::Path;

use serde_json::{json, Value};

pub struct Entry {
    pub op: String,
    pub args: Value,
}

/// PROTOCOL's UI map keys are short; the Tools carry the long name.
fn key(tool: &str) -> &str {
    match tool {
        "discord_set_presence" => "presence",
        "discord_set_activity" => "activity",
        "discord_voice_state" => "voice",
        other => other,
    }
}

/// Look up one Tool in `dir/ui.json`. Missing is an error, never a guessed id.
pub fn entry(dir: &Path, tool: &str) -> Result<Entry, String> {
    let path = dir.join("ui.json");
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Err(missing(tool)),
        Err(error) => return Err(format!("could not read {}: {error}", path.display())),
    };
    let map: Value = serde_json::from_str(&text)
        .map_err(|error| format!("ui.json is not valid JSON: {error}"))?;
    let value = map.get(key(tool)).ok_or_else(|| missing(tool))?;
    let op = value
        .get("op")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("ui.json entry for {tool} needs an \"op\" string"))?;
    Ok(Entry {
        op: op.to_string(),
        args: value.get("args").cloned().unwrap_or_else(|| json!({})),
    })
}

pub fn missing(tool: &str) -> String {
    format!("{{\"error\": \"no UI map entry for {tool}; run the probe and fill ui.json\"}}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_missing_file_is_reported_as_an_unmapped_action() {
        let dir = tempfile::tempdir().unwrap();
        let error = entry(dir.path(), "discord_set_presence").err().unwrap();
        assert_eq!(
            error,
            r#"{"error": "no UI map entry for discord_set_presence; run the probe and fill ui.json"}"#
        );
    }

    #[test]
    fn a_missing_key_is_reported_as_an_unmapped_action() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("ui.json"),
            r#"{"presence": {"op": "ui.find"}}"#,
        )
        .unwrap();
        let error = entry(dir.path(), "discord_set_activity").err().unwrap();
        assert_eq!(
            error,
            r#"{"error": "no UI map entry for discord_set_activity; run the probe and fill ui.json"}"#
        );
    }

    #[test]
    fn a_present_entry_carries_its_op_and_args() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("ui.json"),
            json!({"presence": {"op": "ui.dispatch", "args": {"node": 7, "event": "press"}}})
                .to_string(),
        )
        .unwrap();
        let entry = entry(dir.path(), "presence").unwrap();
        assert_eq!(entry.op, "ui.dispatch");
        assert_eq!(entry.args, json!({"node": 7, "event": "press"}));
    }

    #[test]
    fn invalid_json_is_named() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("ui.json"), "{").unwrap();
        let error = entry(dir.path(), "presence").err().unwrap();
        assert!(error.contains("ui.json"), "{error}");
    }
}
