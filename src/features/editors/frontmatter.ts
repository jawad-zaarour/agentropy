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

function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1);
    }
  }
  return value;
}

export function countLines(text: string): number {
  if (!text) {
    return 0;
  }
  return text.replace(/\r\n/g, "\n").split("\n").length;
}
