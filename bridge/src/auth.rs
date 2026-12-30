//! API-key verification.
//!
//! The plugin generates and stores the keys. The native bridge only ever receives SHA-256
//! verifiers, so it cannot recover or display a key.

use serde::Deserialize;
use sha2::{Digest, Sha256};

/// A named SHA-256 verifier supplied by the plugin for one API key.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct KeyVerifier {
    #[serde(default)]
    pub name: String,
    pub verifier: String,
}

/// One key as the plugin sends it before validation.
#[derive(Deserialize)]
pub struct RawKey {
    #[serde(default)]
    pub name: Option<String>,
    pub verifier: String,
}

/// Lowercase hex SHA-256 of `input`.
pub fn sha256_hex(input: &str) -> String {
    let digest = Sha256::digest(input.as_bytes());
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Compare without an early exit, so a wrong key leaks no prefix length.
pub fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter()
        .zip(b.iter())
        .fold(0u8, |acc, (x, y)| acc | (x ^ y))
        == 0
}

/// Turns raw JSON keys into validated verifiers. Names are 1–64 characters; verifiers are
/// exactly 64 hexadecimal digits.
pub fn normalize(raw: Vec<RawKey>) -> Result<Vec<KeyVerifier>, String> {
    raw.into_iter()
        .enumerate()
        .map(|(index, key)| {
            let name = key
                .name
                .map(|name| name.trim().to_string())
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| format!("key-{}", index + 1));
            if name.chars().count() > 64 {
                return Err(format!("key name {:?} is longer than 64 characters", name));
            }
            let verifier = key.verifier.trim().to_ascii_lowercase();
            if verifier.len() != 64 || !verifier.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return Err(format!(
                    "key {name:?} has an invalid verifier (expected 64 hex digits)"
                ));
            }
            Ok(KeyVerifier { name, verifier })
        })
        .collect()
}

/// Returns the name of the key whose verifier matches `token`, or `None`.
/// Every verifier is checked, and an empty token never matches.
pub fn verify(keys: &[KeyVerifier], token: &str) -> Option<String> {
    let token = token.trim();
    if token.is_empty() {
        return None;
    }
    let digest = sha256_hex(token);
    let mut matched: Option<String> = None;
    for key in keys {
        if ct_eq(digest.as_bytes(), key.verifier.as_bytes()) && matched.is_none() {
            matched = Some(key.name.clone());
        }
    }
    matched
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(name: &str, token: &str) -> KeyVerifier {
        KeyVerifier {
            name: name.to_string(),
            verifier: sha256_hex(token),
        }
    }

    #[test]
    fn matches_a_key_and_refuses_others_or_empty_tokens() {
        let keys = vec![key("hermes", "sbmcp_abc"), key("widget", "sbmcp_def")];
        assert_eq!(verify(&keys, "sbmcp_abc"), Some("hermes".to_string()));
        assert_eq!(verify(&keys, "sbmcp_def"), Some("widget".to_string()));
        assert_eq!(verify(&keys, "sbmcp_ab"), None);
        assert_eq!(verify(&keys, "sbmcp_abcd"), None);
        assert_eq!(verify(&keys, ""), None);
        assert_eq!(verify(&[], "sbmcp_abc"), None);
        assert_eq!(verify(&keys, "  sbmcp_abc  "), Some("hermes".to_string()));
    }

    #[test]
    fn sha256_matches_a_known_vector() {
        assert_eq!(
            sha256_hex("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn constant_time_compare_matches_only_equal_bytes() {
        assert!(ct_eq(b"abc", b"abc"));
        assert!(!ct_eq(b"abc", b"abd"));
        assert!(!ct_eq(b"abc", b"ab"));
        assert!(!ct_eq(b"", b"a"));
        assert!(ct_eq(b"", b""));
    }

    #[test]
    fn verify_checks_every_verifier_and_keeps_the_first_match() {
        let first = key("first", "sbmcp_same");
        let second = key("second", "sbmcp_same");
        assert_eq!(
            verify(&[first, second], "sbmcp_same"),
            Some("first".to_string())
        );
        assert_eq!(verify(&[], "sbmcp_same"), None);
    }

    #[test]
    fn normalize_counts_unicode_names_by_character() {
        let name = "🔑".repeat(64);
        let keys = normalize(vec![RawKey {
            name: Some(name.clone()),
            verifier: "ab".repeat(32),
        }])
        .unwrap();
        assert_eq!(keys[0].name, name);

        let rejected = normalize(vec![RawKey {
            name: Some("🔑".repeat(65)),
            verifier: "ab".repeat(32),
        }])
        .unwrap_err();
        assert!(rejected.contains("longer than 64"), "{rejected}");
    }

    #[test]
    fn normalize_names_defaults_and_validates_verifiers() {
        let keys = normalize(vec![
            RawKey {
                name: None,
                verifier: "AB".repeat(32),
            },
            RawKey {
                name: Some("  hermes ".into()),
                verifier: "cd".repeat(32),
            },
        ])
        .unwrap();
        assert_eq!(keys[0].name, "key-1");
        assert_eq!(keys[0].verifier, "ab".repeat(32));
        assert_eq!(keys[1].name, "hermes");
        assert_eq!(keys[1].verifier, "cd".repeat(32));

        let short = normalize(vec![RawKey {
            name: Some("bad".into()),
            verifier: "abcd".into(),
        }])
        .unwrap_err();
        assert!(short.contains("64 hex digits"), "{short}");

        let non_hex = normalize(vec![RawKey {
            name: Some("bad".into()),
            verifier: "zz".repeat(32),
        }])
        .unwrap_err();
        assert!(non_hex.contains("64 hex digits"), "{non_hex}");

        let long_name = normalize(vec![RawKey {
            name: Some("n".repeat(65)),
            verifier: "ab".repeat(32),
        }])
        .unwrap_err();
        assert!(long_name.contains("longer than 64"), "{long_name}");
    }
}
