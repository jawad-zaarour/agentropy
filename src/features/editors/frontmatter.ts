/** Pure helpers for splitting and building YAML frontmatter in Markdown files. */

export interface ParsedMarkdown {
  frontmatter: { key: string; value: string }[];
  body: string;
}

/**
 * Extract top-level `--- ... ---` frontmatter pairs and the remaining Markdown body.
 * Pure, safe, and tolerant of CRLF or missing frontmatter.
 */
export function splitFrontmatter(raw: string): ParsedMarkdown {
  const clean = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!clean.startsWith("---\n") && clean !== "---") {
    return { frontmatter: [], body: clean };
  }
  const lines = clean.split("\n");
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trimEnd();
    if (trimmed === "---" || trimmed === "...") {
      end = i;
      break;
    }
  }
  if (end === -1) {
    return { frontmatter: [], body: clean };
  }

  const frontmatter: { key: string; value: string }[] = [];
  for (const line of lines.slice(1, end)) {
    const trimmedEnd = line.trimEnd();
    if (!trimmedEnd || trimmedEnd.startsWith("#")) {
      continue;
    }
    if (/^[\s\t]/.test(trimmedEnd)) {
      const last = frontmatter[frontmatter.length - 1];
      if (last) {
        const part = trimmedEnd.trim();
        last.value = last.value ? `${last.value} ${part}` : part;
      }
      continue;
    }
    const colon = trimmedEnd.indexOf(":");
    if (colon === -1) {
      continue;
    }
    const key = trimmedEnd.slice(0, colon).trim();
    const rest = trimmedEnd.slice(colon + 1).trim();
    if (!key) {
      continue;
    }
    const val = /^[>|][+-]?$/.test(rest) ? "" : unquote(rest);
    frontmatter.push({ key, value: val });
  }

  const body = lines.slice(end + 1).join("\n").replace(/^\n+/, "");
  return { frontmatter, body };
}

/**
 * The text of a scalar: quotes removed, and what they escape undone. YAML
 * escapes with a backslash inside double quotes, and doubles a single quote
 * inside single quotes; a plain scalar is taken as it is. This is the same
 * reading as `unquote` in the core's `frontmatter.rs`.
 */
export function unquote(value: string): string {
  if (value.length < 2) {
    return value;
  }
  const first = value[0];
  const last = value[value.length - 1];
  const inner = value.slice(1, -1);
  if (first === "'" && last === "'") {
    return inner.replace(/''/g, "'");
  }
  if (first !== '"' || last !== '"') {
    return value;
  }
  let text = "";
  for (let i = 0; i < inner.length; i += 1) {
    const char = inner[i];
    if (char !== "\\") {
      text += char;
      continue;
    }
    i += 1;
    if (i >= inner.length) {
      // A lone backslash at the end stays a backslash.
      text += "\\";
      break;
    }
    const escaped = inner[i];
    // An escaped quote, backslash or slash, and anything unknown: the character itself.
    text += escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped === "r" ? "\r" : escaped;
  }
  return text;
}

export function countLines(text: string): number {
  if (!text) {
    return 0;
  }
  return text.replace(/\r\n/g, "\n").split("\n").length;
}
