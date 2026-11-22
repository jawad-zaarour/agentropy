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
                        } else {
                            // An address can carry a password or a key of its own.
                            let masked = mask_url(text);
                            if masked != *text {
                                *text = masked;
                                changed = true;
                            }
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
    mask_url(arg)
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

/// Put back the arguments that [`mask_args`] hid. `edited` is what came back
/// from a form that was filled with the masked arguments of `on_disk`: an
/// argument that still holds the mask stands for the one it hid. The form may
/// have added, removed or reordered arguments around it. `None` when a masked
/// argument matches nothing on disk, so its value is not known.
pub fn unmask_args(edited: &[String], on_disk: &[String]) -> Option<Vec<String>> {
    let masked = mask_args(on_disk);
    let mut taken = vec![false; on_disk.len()];
    let mut restored = Vec::with_capacity(edited.len());
    for arg in edited {
        if !arg.contains(MASK) {
            restored.push(arg.clone());
            continue;
        }
        let hidden =
            (0..on_disk.len()).find(|&i| !taken[i] && masked[i] == *arg && on_disk[i] != *arg)?;
        taken[hidden] = true;
        restored.push(on_disk[hidden].clone());
    }
    Some(restored)
}

/// The parts of an address that can hold a secret, and the rest around them.
struct Address<'a> {
    /// The scheme with its `://`.
    head: &'a str,
    /// The user and password before the host.
    user: Option<&'a str>,
    /// The host, the port and the path.
    place: String,
    query: Option<&'a str>,
    fragment: Option<&'a str>,
}

fn parse_address(text: &str) -> Option<Address<'_>> {
    let (head, rest) = text.split_at(text.find("://")? + 3);
    let (rest, fragment) = match rest.split_once('#') {
        Some((before, fragment)) => (before, Some(fragment)),
        None => (rest, None),
    };
    let (rest, query) = match rest.split_once('?') {
        Some((before, query)) => (before, Some(query)),
        None => (rest, None),
    };
    let (authority, path) = match rest.find('/') {
        Some(slash) => rest.split_at(slash),
        None => (rest, ""),
    };
    let (user, host) = match authority.rsplit_once('@') {
        Some((user, host)) => (Some(user), host),
        None => (None, authority),
    };
    Some(Address {
        head,
        user,
        place: format!("{host}{path}"),
        query,
        fragment,
    })
}

/// One `name=value` of a query string. A part without `=` has no name.
fn query_pairs(query: &str) -> Vec<(Option<&str>, &str)> {
    query
        .split('&')
        .map(|pair| match pair.split_once('=') {
            Some((name, value)) => (Some(name), value),
            None => (None, pair),
        })
        .collect()
}

fn join_pairs(pairs: &[(Option<&str>, &str)]) -> String {
    pairs
        .iter()
        .map(|(name, value)| match name {
            Some(name) => format!("{name}={value}"),
            None => (*value).to_string(),
        })
        .collect::<Vec<_>>()
        .join("&")
}

fn mask_address(token: &str) -> String {
    let Some(address) = parse_address(token) else {
        return token.to_string();
    };
    let mut out = address.head.to_string();
    if address.user.is_some() {
        out.push_str(MASK);
        out.push('@');
    }
    out.push_str(&address.place);
    if let Some(query) = address.query {
        let pairs: Vec<(Option<&str>, &str)> = query_pairs(query)
            .into_iter()
            .map(|(name, value)| (name, if value.is_empty() { value } else { MASK }))
            .collect();
        out.push('?');
        out.push_str(&join_pairs(&pairs));
    }
    if let Some(fragment) = address.fragment {
        out.push('#');
        if !fragment.is_empty() {
            out.push_str(MASK);
        }
    }
    out
}

/// Hide what an address can carry: the user and password before the host, and
/// the values after `?` and `#`. The host and the path stay readable. In text
/// that holds more than an address, such as a command line, each address is
/// treated; text without an address comes back unchanged.
pub fn mask_url(text: &str) -> String {
    if !text.contains("://") {
        return text.to_string();
    }
    text.split_inclusive(char::is_whitespace)
        .map(|piece| {
            let token = piece.trim_end_matches(char::is_whitespace);
            format!("{}{}", mask_address(token), &piece[token.len()..])
        })
        .collect()
}

/// Put back what [`mask_url`] hid. `edited` is an address that came back from
/// a form filled with the masked form of `on_disk`: each part that is still
/// the mask takes the value on disk, and the rest is kept as it was typed.
/// `None` when a masked part has no counterpart on disk.
pub fn unmask_url(edited: &str, on_disk: Option<&str>) -> Option<String> {
    if !edited.contains(MASK) {
        return Some(edited.to_string());
    }
    let typed = parse_address(edited)?;
    let kept = parse_address(on_disk?)?;
    let mut out = typed.head.to_string();
    if let Some(user) = typed.user {
        out.push_str(if user == MASK { kept.user? } else { user });
        out.push('@');
    }
    out.push_str(&typed.place);
    if let Some(query) = typed.query {
        let kept_pairs = kept.query.map(query_pairs).unwrap_or_default();
        let mut pairs = Vec::new();
        for (index, (name, value)) in query_pairs(query).into_iter().enumerate() {
            let value = if value != MASK {
                value
            } else if name.is_some() {
                kept_pairs.iter().find(|(other, _)| *other == name)?.1
            } else {
                kept_pairs
                    .get(index)
                    .filter(|(other, _)| other.is_none())?
                    .1
            };
            pairs.push((name, value));
        }
        out.push('?');
        out.push_str(&join_pairs(&pairs));
    }
    if let Some(fragment) = typed.fragment {
        out.push('#');
        out.push_str(if fragment == MASK {
            kept.fragment?
        } else {
            fragment
        });
    }
    (!out.contains(MASK)).then_some(out)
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

    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| item.to_string()).collect()
    }

    #[test]
    fn an_address_keeps_its_shape_and_loses_its_secrets() {
        assert_eq!(
            mask_url("https://user:pw@db.example.invalid/mcp?token=abc&region=eu#frag"),
            format!("https://{MASK}@db.example.invalid/mcp?token={MASK}&region={MASK}#{MASK}")
        );
        // Nothing to hide: nothing changes.
        assert_eq!(
            mask_url("https://mcp.example.com/mcp"),
            "https://mcp.example.com/mcp"
        );
        assert_eq!(mask_url("npx -y some-server"), "npx -y some-server");
        // An address inside a command line.
        assert_eq!(
            mask_url("curl -s https://me:pw@host/x -o out.txt"),
            format!("curl -s https://{MASK}@host/x -o out.txt")
        );
    }

    #[test]
    fn a_document_masks_addresses_wherever_they_are() {
        let mut doc = json!({
            "type": "http",
            "url": "https://user:pw@db.example.invalid/mcp?token=abc",
            "args": ["--db", "postgres://me:pw@localhost/app"]
        });
        assert!(mask_json(&mut doc));
        assert_eq!(
            doc["url"],
            format!("https://{MASK}@db.example.invalid/mcp?token={MASK}")
        );
        assert_eq!(doc["args"][1], format!("postgres://{MASK}@localhost/app"));
    }

    #[test]
    fn a_masked_address_takes_back_what_is_on_disk() {
        let on_disk = "https://user:pw@db.example.invalid/mcp?token=abc&region=eu";
        // Sent back untouched.
        assert_eq!(
            unmask_url(&mask_url(on_disk), Some(on_disk)).as_deref(),
            Some(on_disk)
        );
        // The path was changed and the token replaced; the password was left hidden.
        assert_eq!(
            unmask_url(
                &format!("https://{MASK}@db.example.invalid/v2?token=new&region={MASK}"),
                Some(on_disk)
            )
            .as_deref(),
            Some("https://user:pw@db.example.invalid/v2?token=new&region=eu")
        );
        // Nothing masked: taken as typed, whatever is on disk.
        assert_eq!(
            unmask_url("https://other.example/mcp", None).as_deref(),
            Some("https://other.example/mcp")
        );
        // A hidden part with nothing behind it cannot be filled in.
        assert_eq!(
            unmask_url(&format!("https://host/mcp?key={MASK}"), Some(on_disk)),
            None
        );
        assert_eq!(unmask_url(&format!("https://{MASK}@host/mcp"), None), None);
    }

    #[test]
    fn masked_arguments_take_back_what_is_on_disk() {
        let on_disk = strings(&["-y", "server", "--api-key", "abc123", "TOKEN=xyz", "8080"]);
        let masked = mask_args(&on_disk);
        assert_eq!(unmask_args(&masked, &on_disk), Some(on_disk.clone()));

        // An argument was added in front and one removed: the hidden ones still find their value.
        let token = format!("TOKEN={MASK}");
        let edited = strings(&["--verbose", "-y", "server", &token, "--api-key", MASK]);
        assert_eq!(
            unmask_args(&edited, &on_disk),
            Some(strings(&[
                "--verbose",
                "-y",
                "server",
                "TOKEN=xyz",
                "--api-key",
                "abc123"
            ]))
        );

        // A mask that hides nothing on disk is refused rather than written.
        assert_eq!(
            unmask_args(&strings(&["--api-key", MASK, MASK]), &on_disk),
            None
        );
        assert_eq!(unmask_args(&strings(&[MASK]), &[]), None);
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
