import { describe, expect, it } from "vitest";
import type { Entity } from "../../lib/api";
import { sampleInventory } from "../../lib/sample";
import { installedTools, scopeInventory } from "../../lib/tools";
import { groupLines, type Line, makeGrouper } from "./grouping";

const everything = sampleInventory();
// The lists as they are with Claude chosen: one tool's things, grouped.
const inventory = scopeInventory(everything, installedTools(everything)[0]);
const grouper = makeGrouper(inventory);
const ofKind = (kind: Entity["kind"]) => inventory.entities.filter((entity) => entity.kind === kind);

/** A compact picture of the rows: `# label (count)` for a header, `- name` for an item. */
function sketch(lines: Line[]): string[] {
  return lines.map((line) => (line.type === "group" ? `# ${line.group.label} (${line.count})` : `- ${line.entity.name}`));
}

describe("grouping a list by project", () => {
  it("gives sessions one group per project, with the project's path", () => {
    const lines = groupLines(ofKind("session"), grouper, new Set());
    const headers = lines.filter((line) => line.type === "group");
    expect(headers.map((line) => line.group.label)).toEqual([
      "billing-api",
      "docs-site",
      "infra",
      "ml-notebooks",
      "old-prototype",
      "storefront",
    ]);
    expect(headers[0]).toMatchObject({ count: 16, collapsed: false });
    expect(headers[0].group.detail).toBe("C:\\work\\billing-api");
    // Every session is listed once, under its own project.
    const items = lines.filter((line) => line.type === "item");
    expect(items).toHaveLength(64);
    for (const line of items) {
      expect(line.group.key).toBe(`project:${line.entity.project}`);
    }
    // A header's size is the sum of its items.
    const billing = items.filter((line) => line.group.label === "billing-api");
    expect(headers[0].bytes).toBe(billing.reduce((sum, line) => sum + line.entity.sizeBytes, 0));
  });

  it("puts user items first, then projects, then plugins", () => {
    expect(sketch(groupLines(ofKind("skill"), grouper, new Set()))).toEqual([
      "# Global (4)",
      "- code-review",
      "- release-notes",
      "- sql-tuning",
      "- test-writer",
      "# billing-api (1)",
      "- api-conventions",
      "# infra (1)",
      "- deploy-checklist",
      "# storefront (2)",
      "- api-conventions",
      "- deploy-checklist",
      "# Plugin: design (2)",
      "- figma-to-code",
      "- diagram",
    ]);
  });

  it("keeps the order the list is sorted in, inside each group", () => {
    const bySizeDescending = ofKind("skill").sort((a, b) => b.sizeBytes - a.sizeBytes);
    const lines = groupLines(bySizeDescending, grouper, new Set());
    const user = lines.filter((line) => line.type === "item" && line.group.key === "user").map((line) => (line.type === "item" ? line.entity.sizeBytes : 0));
    expect(user).toEqual(user.slice().sort((a, b) => b - a));
  });

  it("shows only the header of a collapsed group", () => {
    const lines = groupLines(ofKind("skill"), grouper, new Set(["user"]));
    expect(sketch(lines).slice(0, 3)).toEqual(["# Global (4)", "# billing-api (1)", "- api-conventions"]);
    expect(lines[0]).toMatchObject({ type: "group", collapsed: true, count: 4 });
  });

  it("leaves out groups with nothing in them, and handles an empty list", () => {
    const onlyPlugin = ofKind("skill").filter((entity) => entity.scope === "plugin");
    expect(sketch(groupLines(onlyPlugin, grouper, new Set()))).toEqual(["# Plugin: design (2)", "- figma-to-code", "- diagram"]);
    expect(groupLines([], grouper, new Set())).toEqual([]);
  });

  it("still groups items whose project or plugin is not in the inventory", () => {
    const stray = { ...ofKind("session")[0], id: "session:x", project: "c:/gone" };
    const loose = { ...ofKind("skill")[0], id: "skill:x", scope: "plugin" as const, attrs: { plugin: "lost@market" } };
    const builtin = { ...ofKind("skill")[0], id: "skill:y", scope: "builtin" as const };
    expect(sketch(groupLines([stray, loose, builtin], grouper, new Set()))).toEqual([
      "# c:/gone (1)",
      `- ${stray.name}`,
      "# Plugin: lost@market (1)",
      `- ${loose.name}`,
      "# Not in a project (1)",
      `- ${builtin.name}`,
    ]);
  });
});
