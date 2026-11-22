//! A small reader for the YAML front matter of skill, agent and command files.
//!
//! Only top-level scalar keys are needed (`name`, `description`, `model`), so
//! this avoids a full YAML dependency. Nested values are kept as flat text.

#[derive(Default, Debug)]
pub struct FrontMatter {
    fields: Vec<(String, String)>,
}

impl FrontMatter {
    pub fn get(&self, key: &str) -> Option<&str> {
        self.fields
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_str())
            .filter(|value| !value.is_empty())
    }
}

pub fn parse(text: &str) -> FrontMatter {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = text.lines();
    if lines.next().map(str::trim_end) != Some("---") {
        return FrontMatter::default();
    }

    let mut fields: Vec<(String, String)> = Vec::new();
    for line in lines {
        let line = line.trim_end();
        if line == "---" || line == "..." {
            break;
        }
        let is_continuation = line.is_empty() || line.starts_with(' ') || line.starts_with('\t');
        if is_continuation {
            // Folded, literal or wrapped value: append to the previous key.
            if let Some((_, value)) = fields.last_mut() {
                let part = line.trim_start();
                if !part.is_empty() {
                    if !value.is_empty() {
                        value.push(' ');
                    }
                    value.push_str(part);
                }
            }
            continue;
        }
        if line.starts_with('#') {
            continue;
        }
        let Some((key, rest)) = line.split_once(':') else {
            continue;
        };
        let key = key.trim();
        if key.is_empty() || key.contains(' ') {
            continue;
        }
        let rest = rest.trim();
        let value = match rest {
            ">" | "|" | ">-" | "|-" | ">+" | "|+" => String::new(),
            other => unquote(other),
        };
        fields.push((key.to_string(), value));
    }
    FrontMatter { fields }
}

/// The text of a scalar: quotes removed, and what they escape undone. YAML
/// escapes with a backslash inside double quotes, and doubles a single quote
/// inside single quotes; a plain scalar is taken as it is.
fn unquote(value: &str) -> String {
    let bytes = value.as_bytes();
    if bytes.len() < 2 {
        return value.to_string();
    }
    let (first, last) = (bytes[0], bytes[bytes.len() - 1]);
    let inner = &value[1..value.len() - 1];
    if first == b'\'' && last == b'\'' {
        return inner.replace("''", "'");
    }
    if first != b'"' || last != b'"' {
        return value.to_string();
    }
    let mut text = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            text.push(c);
            continue;
        }
        match chars.next() {
            Some('n') => text.push('\n'),
            Some('t') => text.push('\t'),
            Some('r') => text.push('\r'),
            // An escaped quote, backslash or slash, and anything unknown: the character itself.
            Some(other) => text.push(other),
            None => text.push('\\'),
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_plain_quoted_and_folded_values() {
        let fm = parse(
            "---\nname: code-review\ndescription: >\n  Reviews a diff\n  for bugs.\nmodel: \"opus\"\nallowed-tools:\n  - Read\n---\n# Body\nname: not-this\n",
        );
        assert_eq!(fm.get("name"), Some("code-review"));
        assert_eq!(fm.get("description"), Some("Reviews a diff for bugs."));
        assert_eq!(fm.get("model"), Some("opus"));
        assert_eq!(fm.get("missing"), None);
    }

    #[test]
    fn quoted_values_have_their_escapes_undone() {
        let fm = parse(concat!(
            "---\n",
            r#"description: "Says \"hi\" and C:\\work""#,
            "\n",
            "single: 'it''s here'\n",
            r#"plain: C:\work "as is""#,
            "\n---\n",
        ));
        assert_eq!(fm.get("description"), Some(r#"Says "hi" and C:\work"#));
        assert_eq!(fm.get("single"), Some("it's here"));
        assert_eq!(fm.get("plain"), Some(r#"C:\work "as is""#));
    }

    #[test]
    fn a_file_without_front_matter_has_no_fields() {
        assert_eq!(parse("# Just markdown\nname: x\n").get("name"), None);
    }

    #[test]
    fn tolerates_a_byte_order_mark_and_crlf() {
        let fm = parse("\u{feff}---\r\nname: a\r\n---\r\n");
        assert_eq!(fm.get("name"), Some("a"));
    }
}
