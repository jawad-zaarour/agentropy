import { describe, expect, it } from "vitest";
import type { CatalogItem, Entity } from "../../lib/api";
import { destinationPath, indexInstalled, installedAt, ofKind, sortItems, sourceName } from "./catalog";

function item(id: string, installs: number | null, source: CatalogItem["source"] = "web-registry"): CatalogItem {
  return {
    id,
    kind: "skill",
    name: id,
    slug: id,
    description: "",
    author: "owner/repo",
    category: "x",
    installs,
    tags: [],
    source,
    sourceUrl: null,
    downloadUrl: null,
    content: null,
    hookPreset: null,
    provider: "claude",
    version: null,
  };
}

function skill(name: string, scope: Entity["scope"], project: string | null): Entity {
  return {
    id: `skill:${scope}:${project}:${name}`,
    provider: "claude",
    kind: "skill",
    scope,
    name,
    description: null,
    source: { path: name, pointer: null },
    project,
    consumers: [],
    status: "active",
    sizeBytes: 0,
    modifiedMs: null,
    sensitive: false,
    attrs: {},
  };
}

describe("sourceName", () => {
  it("names the registry from the id", () => {
    expect(sourceName(item("skillssh:a/b:c", 1))).toBe("skills.sh");
    expect(sourceName(item("aitmpl:skills:x", 1))).toBe("aitmpl.com");
    expect(sourceName(item("gh:a/b:SKILL.md", 1, "github"))).toBe("GitHub");
  });
});

describe("ofKind", () => {
  it("lists only entries of the tab that is open: what the tab before it listed is not shown under another name", () => {
    const hooks = [{ ...item("h1", 1), kind: "hook" as const }, { ...item("h2", 1), kind: "hook" as const }];
    // The answer for the new tab has not arrived: the list is empty, not the hooks under "Subagents".
    expect(ofKind(hooks, "agent")).toEqual([]);
    // Nothing is copied when every entry fits.
    expect(ofKind(hooks, "hook")).toBe(hooks);
    expect(ofKind([...hooks, item("s1", 1)], "skill").map((entry) => entry.id)).toEqual(["s1"]);
  });
});

describe("sortItems", () => {
  const items = [item("a", 5), item("b", null), item("c", 900), item("d", 5)];

  it("keeps the core's ranking for best match", () => {
    expect(sortItems(items, "match")).toBe(items);
  });

  it("puts the most installed first, unknown counts last, ties in ranked order", () => {
    expect(sortItems(items, "installs").map((entry) => entry.id)).toEqual(["c", "a", "d", "b"]);
    // The list it was given is left alone.
    expect(items.map((entry) => entry.id)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("installedAt", () => {
  const installed = indexInstalled(
    [skill("Code-Review", "user", null), skill("code-review", "project", "c:/work/app"), skill("other", "plugin", null)],
    "skill",
  );

  it("finds the copy an install would replace, whatever the case of the name", () => {
    expect(installedAt(installed, "code-review", { scope: "user", project: null })?.scope).toBe("user");
    expect(installedAt(installed, "CODE-REVIEW", { scope: "project", project: "c:/work/app" })?.project).toBe("c:/work/app");
  });

  it("does not count a copy somewhere else", () => {
    expect(installedAt(installed, "code-review", { scope: "project", project: "c:/work/web" })).toBeNull();
    // A plugin's skill is not in Global.
    expect(installedAt(installed, "other", { scope: "user", project: null })).toBeNull();
    expect(installedAt(installed, "missing", { scope: "user", project: null })).toBeNull();
  });

  it("only indexes the kind that was asked for", () => {
    expect(indexInstalled([skill("x", "user", null)], "agent").size).toBe(0);
  });
});

describe("destinationPath", () => {
  it("shows where each kind is written", () => {
    expect(destinationPath("skill", "user", "api-review")).toBe("~/.claude/skills/api-review/");
    expect(destinationPath("agent", "project", "reviewer")).toBe("<project>/.claude/agents/reviewer.md");
    expect(destinationPath("hook", "project-local", "")).toBe("<project>/.claude/settings.local.json");
    expect(destinationPath("hook", "user", "")).toBe("~/.claude/settings.json");
  });
});
