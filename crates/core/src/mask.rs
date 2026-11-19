//! Keeps secrets out of what agentropy shows.
//!
//! Config files routinely hold API keys: in `env` blocks, in HTTP headers, in
//! command-line arguments of MCP servers. Anything that leaves the core for
//! the UI goes through these functions first.

use serde_json::Value;

pub const MASK: &str = "••••••";

const SECRET_WORDS: &[&str] = &[
    "token",
    "secret",
    "password",
    "passwd",
    "apikey",
    "api_key",
    "api-key",
    "authorization",
    "credential",
    "bearer",
    "private_key",
];

/// Object keys whose string values are always masked, whatever they are called.
const SECRET_CONTAINERS: &[&str] = &["env", "headers", "http_headers", "httpheaders"];

fn looks_secret_name(name: &str) -> bool {
    let lower = name.to_lowercase();
    SECRET_WORDS.iter().any(|word| lower.contains(word))
}

/// `8-4-4-4-12` hex: an identifier, not a secret.
fn is_uuid(value: &str) -> bool {
    value.len() == 36
        && value.char_indices().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == '-',
            _ => c.is_ascii_hexdigit(),
        })
}

/// A long run of letters and digits with no spaces: likely a key or token.
fn looks_secret_value(value: &str) -> bool {
    value.len() >= 32
        && !is_uuid(value)
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '+' | '/' | '='))
        && value.chars().any(|c| c.is_ascii_digit())
        && value.chars().any(|c| c.is_ascii_alphabetic())
        && !value.contains("://")
        && !value.contains('\\')
        && value.matches('/').count() < 2
}

/// Mask secrets in a JSON document in place. Returns true if anything changed.
pub fn mask_json(value: &mut Value) -> bool {
    mask_json_inner(value, false)
}

fn mask_json_inner(value: &mut Value, inside_secret_container: bool) -> bool {
    let mut changed = false;
    match value {
        Value::Object(map) => {
            for (key, child) in map.iter_mut() {
                let container = SECRET_CONTAINERS.contains(&key.to_lowercase().as_str());
                let secret_key = inside_secret_container || looks_secret_name(key);
                match child {
                    Value::String(text) => {
                        if secret_key || looks_secret_value(text) {
                            *text = MASK.to_string();
                            changed = true;
                        }
                    }
                    other => changed |= mask_json_inner(other, container),
                }
            }
        }
        Value::Array(items) => {
            let mut previous: Option<String> = None;
            for item in items.iter_mut() {
                match item {
                    Value::String(text) => {
                        let masked = mask_arg(previous.as_deref(), text);
                        previous = Some(text.clone());
                        if masked != *text {
                            *text = masked;
                            changed = true;
                        }
                    }
                    other => {
                        previous = None;
                        changed |= mask_json_inner(other, false);
                    }
                }
            }
        }
        _ => {}
    }
    changed
}

/// Mask one command-line argument, given the argument before it.
pub fn mask_arg(previous: Option<&str>, arg: &str) -> String {
    if previous.is_some_and(|flag| flag.starts_with('-') && looks_secret_name(flag)) {
        return MASK.to_string();
    }
    if let Some((left, right)) = arg.split_once('=')
        && looks_secret_name(left)
        && !right.is_empty()
    {
        return format!("{left}={MASK}");
    }
    if looks_secret_value(arg) {
        return MASK.to_string();
    }
    arg.to_string()
}

pub fn mask_args(args: &[String]) -> Vec<String> {
    let mut previous: Option<&str> = None;
    let mut masked = Vec::with_capacity(args.len());
    for arg in args {
        masked.push(mask_arg(previous, arg));
        previous = Some(arg);
    }
    masked
}

/// Drop user info and the query string from a URL; both often carry keys.
pub fn sanitize_url(url: &str) -> String {
    let without_query = url.split(['?', '#']).next().unwrap_or(url);
    match without_query.split_once("://") {
        Some((scheme, rest)) => {
            let (authority, path) = match rest.split_once('/') {
                Some((authority, path)) => (authority, Some(path)),
                None => (rest, None),
            };
            let host = authority.rsplit('@').next().unwrap_or(authority);
            match path {
                Some(path) => format!("{scheme}://{host}/{path}"),
                None => format!("{scheme}://{host}"),
            }
        }
        None => without_query.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn env_and_header_values_are_always_masked() {
        let mut doc = json!({
            "mcpServers": { "db": {
                "command": "npx",
                "env": { "DATABASE_URL": "postgres://me:pw@host/db", "DEBUG": "1" },
                "headers": { "X-Team": "blue" }
            }}
        });
        assert!(mask_json(&mut doc));
        let server = &doc["mcpServers"]["db"];
        assert_eq!(server["command"], "npx");
        assert_eq!(server["env"]["DATABASE_URL"], MASK);
        assert_eq!(server["env"]["DEBUG"], MASK);
        assert_eq!(server["headers"]["X-Team"], MASK);
    }

    #[test]
    fn secret_named_keys_and_token_like_values_are_masked() {
        let mut doc = json!({
            "githubToken": "ghp_abc",
            "model": "opus",
            "blob": "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8",
            "lastSessionId": "0b92c700-7b9d-4a71-829b-c406fa4d0a11"
        });
        mask_json(&mut doc);
        assert_eq!(doc["githubToken"], MASK);
        assert_eq!(doc["blob"], MASK);
        assert_eq!(doc["model"], "opus");
        assert_eq!(doc["lastSessionId"], "0b92c700-7b9d-4a71-829b-c406fa4d0a11");
    }

    #[test]
    fn arguments_after_secret_flags_are_masked() {
        let args: Vec<String> = [
            "-y",
            "server",
            "--api-key",
            "abc123",
            "TOKEN=xyz",
            "--port",
            "8080",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let token = format!("TOKEN={MASK}");
        let expected: Vec<String> = [
            "-y",
            "server",
            "--api-key",
            MASK,
            token.as_str(),
            "--port",
            "8080",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        assert_eq!(mask_args(&args), expected);
    }

    #[test]
    fn ordinary_paths_and_urls_are_left_alone() {
        assert_eq!(
            mask_arg(
                None,
                "C:\\Users\\me\\tools\\server-with-a-long-name-1234.js"
            ),
            "C:\\Users\\me\\tools\\server-with-a-long-name-1234.js"
        );
        assert_eq!(
            mask_arg(None, "@modelcontextprotocol/server-filesystem"),
            "@modelcontextprotocol/server-filesystem"
        );
    }

    #[test]
    fn urls_lose_credentials_and_query() {
        assert_eq!(
            sanitize_url("https://user:pw@api.example.com/mcp?key=abc"),
            "https://api.example.com/mcp"
        );
        assert_eq!(
            sanitize_url("https://api.example.com"),
            "https://api.example.com"
        );
    }
}
