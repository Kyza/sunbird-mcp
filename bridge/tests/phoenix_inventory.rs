//! Cross-checks the explicit Rust Tool registry against Sunbird's `reference/phoenix.d.ts`.
//!
//! The registry stays the source of truth for policy, validation and serialization; this test
//! makes drift loud: a new API method, a renamed parameter or a stale eval-only entry fails.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;

use serde_json::Value;
use sunbird_mcp::tools;

#[derive(Default)]
struct Interface {
    methods: BTreeMap<String, Vec<String>>,
    properties: BTreeSet<String>,
}

fn read_dts() -> String {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../reference/phoenix.d.ts");
    fs::read_to_string(path).unwrap_or_else(|error| panic!("read {path}: {error}"))
}

fn find_interface(dts: &str, name: &str) -> Interface {
    let mut started = false;
    let mut depth = 0i32;
    let mut body = String::new();
    for line in dts.lines() {
        let stripped = line.trim_start();
        if !started {
            if let Some(rest) = stripped.strip_prefix("interface ") {
                let declared = rest
                    .split(|c: char| c.is_whitespace() || c == '{' || c == '<')
                    .next()
                    .unwrap_or("");
                if declared == name {
                    started = true;
                    for ch in line.chars() {
                        match ch {
                            '{' => depth += 1,
                            '}' => depth -= 1,
                            _ => {}
                        }
                    }
                }
            }
            continue;
        }
        for ch in line.chars() {
            match ch {
                '{' => depth += 1,
                '}' => depth -= 1,
                _ => {}
            }
        }
        if depth <= 0 {
            break;
        }
        if !stripped.starts_with("//") {
            body.push_str(line);
            body.push('\n');
        }
    }
    assert!(
        started,
        "interface {name} not found in reference/phoenix.d.ts"
    );
    parse_members(&body)
}

fn parse_members(body: &str) -> Interface {
    let chars: Vec<char> = body.chars().collect();
    let mut interface = Interface::default();
    let mut i = 0;
    let mut brace_depth = 0i32;

    while i < chars.len() {
        let ch = chars[i];
        if brace_depth > 0 {
            match ch {
                '{' => brace_depth += 1,
                '}' => brace_depth -= 1,
                _ => {}
            }
            i += 1;
            continue;
        }
        if ch.is_whitespace() || ch == ';' {
            i += 1;
            continue;
        }
        if !(ch.is_ascii_alphabetic() || ch == '_') {
            i += 1;
            continue;
        }

        // Member name.
        let name_start = i;
        while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
            i += 1;
        }
        let mut name: String = chars[name_start..i].iter().collect();
        while i < chars.len() && chars[i].is_whitespace() {
            i += 1;
        }

        if name == "readonly" {
            let property_start = i;
            while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            name = chars[property_start..i].iter().collect();
            while i < chars.len() && chars[i].is_whitespace() {
                i += 1;
            }
            interface.properties.insert(name);
            i = skip_member(&chars, i);
            continue;
        }

        if i < chars.len() && chars[i] == '?' {
            i += 1;
            while i < chars.len() && chars[i].is_whitespace() {
                i += 1;
            }
        }
        if i < chars.len() && chars[i] == '<' {
            let mut angles = 0i32;
            while i < chars.len() {
                match chars[i] {
                    '<' => angles += 1,
                    '>' => {
                        angles -= 1;
                        if angles == 0 {
                            i += 1;
                            break;
                        }
                    }
                    _ => {}
                }
                i += 1;
            }
            while i < chars.len() && chars[i].is_whitespace() {
                i += 1;
            }
        }

        if i < chars.len() && chars[i] == '(' {
            let params_start = i + 1;
            let mut parens = 1i32;
            i += 1;
            while i < chars.len() && parens > 0 {
                match chars[i] {
                    '(' => parens += 1,
                    ')' => parens -= 1,
                    _ => {}
                }
                if parens > 0 {
                    i += 1;
                }
            }
            let params: String = chars[params_start..i].iter().collect();
            interface.methods.insert(name, parameter_names(&params));
            i += 1;
            i = skip_member(&chars, i);
        } else if i < chars.len() && chars[i] == ':' {
            interface.properties.insert(name);
            i = skip_member(&chars, i);
        } else {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
        }
    }

    interface
}

fn skip_member(chars: &[char], mut i: usize) -> usize {
    let mut brace_depth = 0i32;
    while i < chars.len() {
        match chars[i] {
            '{' => brace_depth += 1,
            '}' => brace_depth -= 1,
            ';' if brace_depth == 0 => return i + 1,
            _ => {}
        }
        i += 1;
    }
    i
}

fn parameter_names(params: &str) -> Vec<String> {
    let chars: Vec<char> = params.chars().collect();
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut parens = 0i32;
    let mut braces = 0i32;
    let mut brackets = 0i32;
    let mut angles = 0i32;
    let mut quote: Option<char> = None;
    let mut escaped = false;
    let mut previous = '\0';

    for &ch in &chars {
        if let Some(active) = quote {
            current.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == active {
                quote = None;
            }
            previous = ch;
            continue;
        }
        match ch {
            '"' | '\'' | '`' => quote = Some(ch),
            '(' => parens += 1,
            ')' => parens -= 1,
            '{' => braces += 1,
            '}' => braces -= 1,
            '[' => brackets += 1,
            ']' => brackets -= 1,
            '<' => angles += 1,
            '>' if previous != '=' && angles > 0 => angles -= 1,
            ',' if parens == 0 && braces == 0 && brackets == 0 && angles == 0 => {
                parts.push(std::mem::take(&mut current));
                previous = ch;
                continue;
            }
            _ => {}
        }
        current.push(ch);
        previous = ch;
    }
    parts.push(current);

    parts
        .iter()
        .filter_map(|part| {
            let trimmed = part.trim();
            let rest = trimmed.strip_prefix("...").unwrap_or(trimmed);
            let name: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '$')
                .collect();
            (!name.is_empty() && name != "this").then_some(name)
        })
        .collect()
}

fn method_names(tool: &rmcp::model::Tool) -> Vec<String> {
    tool.input_schema
        .get("properties")
        .and_then(|properties| properties.get("method"))
        .and_then(|method| method.get("enum"))
        .and_then(Value::as_array)
        .map(|values| {
            values
                .iter()
                .map(|value| value.as_str().expect("method enum strings").to_string())
                .collect()
        })
        .unwrap_or_default()
}

fn property_names(tool: &rmcp::model::Tool) -> BTreeSet<String> {
    tool.input_schema["properties"]
        .as_object()
        .expect("properties object")
        .keys()
        .cloned()
        .collect()
}

fn interface_for(tool: &str) -> Option<&'static str> {
    match tool {
        "discord" => Some("Discord"),
        "ui" => Some("Ui"),
        "messages" => Some("Messages"),
        "gateway" => Some("Api"),
        "commands" => Some("Commands"),
        "settings" => Some("Settings"),
        "storage" => Some("Storage"),
        "secrets" => Some("Secrets"),
        "stores" => Some("Stores"),
        "themes" => Some("Themes"),
        "spotify" => Some("Spotify"),
        "fonts" => Some("Fonts"),
        "files" => Some("Files"),
        "native" => Some("Native"),
        "bridge" => Some("Bridge"),
        "log" => Some("Log"),
        "phoenix" => Some("Api"),
        "fetch" => Some("Api"),
        "eval" => None,
        other => panic!("no interface mapping for tool {other}"),
    }
}

fn mirrored_methods(tool: &rmcp::model::Tool) -> Vec<String> {
    if tool.name == "fetch" {
        return vec!["fetch".to_string()];
    }
    let methods = method_names(tool);
    if tool.name == "gateway" {
        // `list` is an MCP helper over phoenix.gateway's own keys, not a Sunbird method.
        return methods
            .into_iter()
            .filter(|method| method != "list")
            .collect();
    }
    methods
}

/// Methods that deliberately take JS callbacks, register host UI/hooks, or are UI chrome. They are
/// not callable through a JSON Tool; `eval` is the escape hatch. Every entry must exist in the d.ts.
const EVAL_ONLY: &[(&str, &[&str])] = &[
    ("Api", &["on", "hook", "onUnload", "onAccountSwitch"]),
    ("Discord", &["onRequest", "onResponse"]),
    ("Messages", &["onSend", "onEmojiPick", "onStickerPick"]),
    ("Commands", &["register"]),
    ("Settings", &["define"]),
    (
        "Ui",
        &[
            "addHeaderButton",
            "addComposerButton",
            "addComposerPickerButton",
            "addAccountButton",
            "addMessageAccessory",
            "addMemberDecoration",
            "addChannelDecoration",
            "addMessageHeaderDecoration",
            "addServerTooltip",
            "addServerListButton",
            "setFolderIcon",
            "plainFolderIcons",
            "addMessageAction",
            "addMenuAction",
            "addProfileSection",
            "addProfileTab",
            "choose",
            "showSheet",
            "openPage",
            "showFloatingPanel",
            "hide",
            "hideCount",
            "disableCallIdle",
            "unlockAvatarViewer",
            "unlockStreamQuality",
            "collapseChannels",
            "stayAfterForward",
            "addShortcut",
            "addGlobalShortcut",
            "recordShortcut",
            "onEvent",
            "onNode",
            "holdProps",
            "mount",
            "openSheet",
            "notify",
            "disableHaptics",
            "remapColors",
            "importFont",
            "setDefaultFont",
            "restart",
            "addUserPanel",
            "patchView",
            "addSettingsEntry",
            "copy",
            "windowSize",
            "openUrl",
            "discordText",
            "toast",
        ],
    ),
];

fn eval_only(interface: &str) -> BTreeSet<String> {
    EVAL_ONLY
        .iter()
        .filter(|(name, _)| *name == interface)
        .flat_map(|(_, methods)| methods.iter().map(|method| method.to_string()))
        .collect()
}

#[test]
fn every_mirrored_method_and_parameter_exists_in_phoenix_dts() {
    let dts = read_dts();
    let tools = tools::all();

    for tool in &tools {
        let Some(interface_name) = interface_for(&tool.name) else {
            continue;
        };
        let interface = find_interface(&dts, interface_name);
        let properties = property_names(tool);
        let methods = mirrored_methods(tool);
        assert!(!methods.is_empty(), "{} mirrors no methods", tool.name);

        for method in &methods {
            if method == "tree" {
                // MCP helper composed from phoenix.ui.root and phoenix.ui.node, not a Sunbird method.
                continue;
            }
            if method == "platform" {
                assert!(
                    interface.properties.contains("platform"),
                    "Api.platform is no longer a property in reference/phoenix.d.ts"
                );
                continue;
            }
            let params = interface.methods.get(method).unwrap_or_else(|| {
                panic!(
                    "Tool {} mirrors method {method:?}, which is not in interface {interface_name} of reference/phoenix.d.ts",
                    tool.name
                )
            });
            for param in params {
                assert!(
                    properties.contains(param),
                    "Tool {} method {method} is missing argument {param:?} from interface {interface_name}",
                    tool.name
                );
            }
        }
    }
}

#[test]
fn every_unmirrored_method_in_scope_is_documented_as_eval_only() {
    let dts = read_dts();
    let tools = tools::all();
    let mut mirrored: BTreeMap<&str, BTreeSet<String>> = BTreeMap::new();
    for tool in &tools {
        let Some(interface_name) = interface_for(&tool.name) else {
            continue;
        };
        mirrored
            .entry(interface_name)
            .or_default()
            .extend(mirrored_methods(tool));
    }
    // `platform` is a value, mirrored through the phoenix Tool.
    mirrored.entry("Api").or_default().insert("platform".into());

    for (interface_name, expected_mirrored) in &mirrored {
        let interface = find_interface(&dts, interface_name);
        let eval_only_methods = eval_only(interface_name);
        for method in interface.methods.keys() {
            let is_mirrored = expected_mirrored.contains(method);
            let is_eval_only = eval_only_methods.contains(method);
            assert!(
                is_mirrored || is_eval_only,
                "interface {interface_name} method {method:?} is neither mirrored nor listed as eval-only"
            );
            assert!(
                !(is_mirrored && is_eval_only),
                "interface {interface_name} method {method:?} is both mirrored and listed as eval-only"
            );
        }
        for method in &eval_only_methods {
            assert!(
                interface.methods.contains_key(method),
                "eval-only entry {interface_name}.{method} no longer exists in reference/phoenix.d.ts"
            );
        }
    }
}
