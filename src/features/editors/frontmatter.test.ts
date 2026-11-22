import { describe, expect, it } from "vitest";
import { buildSkillMarkdown, yamlScalar } from "../create/builders";
import { countLines, splitFrontmatter, unquote } from "./frontmatter";

describe("splitFrontmatter", () => {
  it("parses frontmatter fields and strips delimiter from body", () => {
    const md = [
      "---",
      "name: code-review",
      'description: "Reviews diffs for bugs"',
      "paths:",
      '  - "src/**/*.ts"',
      "---",
      "",
      "# Title",
      "Body text.",
    ].join("\n");
    const parsed = splitFrontmatter(md);
    expect(parsed.frontmatter).toEqual([
      { key: "name", value: "code-review" },
      { key: "description", value: "Reviews diffs for bugs" },
      { key: "paths", value: '- "src/**/*.ts"' },
    ]);
    expect(parsed.body).toBe("# Title\nBody text.");
  });

  it("handles markdown without frontmatter", () => {
    const parsed = splitFrontmatter("# Plain Heading\nHello");
    expect(parsed.frontmatter).toEqual([]);
    expect(parsed.body).toBe("# Plain Heading\nHello");
  });

  it("handles CRLF and BOM cleanly", () => {
    const parsed = splitFrontmatter("\uFEFF---\r\nname: a\r\n---\r\nBody");
    expect(parsed.frontmatter).toEqual([{ key: "name", value: "a" }]);
    expect(parsed.body).toBe("Body");
  });

  it("counts lines accurately", () => {
    expect(countLines("")).toBe(0);
    expect(countLines("a\r\nb\r\nc")).toBe(3);
  });
});

describe("unquote", () => {
  it("undoes the escapes of a double-quoted scalar", () => {
    expect(unquote(String.raw`"Says \"hi\" and C:\\work"`)).toBe(String.raw`Says "hi" and C:\work`);
    expect(unquote(String.raw`"one\ntwo\tthree\rfour"`)).toBe("one\ntwo\tthree\rfour");
    // An escaped slash and an unknown escape give the character itself.
    expect(unquote(String.raw`"a\/b \x"`)).toBe("a/b x");
    // A lone backslash at the end stays.
    expect(unquote('"end\\"')).toBe("end\\");
    expect(unquote('""')).toBe("");
  });

  it("reads a doubled quote in a single-quoted scalar as one quote", () => {
    expect(unquote("'it''s here'")).toBe("it's here");
    // Backslashes mean nothing inside single quotes.
    expect(unquote(String.raw`'C:\work\n'`)).toBe(String.raw`C:\work\n`);
  });

  it("takes a plain scalar as it is", () => {
    expect(unquote(String.raw`C:\work "as is"`)).toBe(String.raw`C:\work "as is"`);
    expect(unquote('"')).toBe('"');
    expect(unquote("'half")).toBe("'half");
    expect(unquote("")).toBe("");
  });

  it("reads back what the app's own dialogs write", () => {
    const descriptions = ['Says "hi" and C:\\work', "ends with a backslash \\", 'a \\" tricky one', "it's plain", "tabs\tstay"];
    for (const description of descriptions) {
      expect(unquote(yamlScalar(description))).toBe(description);
      const skill = buildSkillMarkdown({ name: "demo", description, disableModelInvocation: false, allowedTools: "", paths: [], body: "Body" });
      expect(splitFrontmatter(skill).frontmatter.find((field) => field.key === "description")?.value).toBe(description);
    }
  });
});
