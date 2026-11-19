import { describe, expect, it } from "vitest";
import { countLines, splitFrontmatter } from "./frontmatter";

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
