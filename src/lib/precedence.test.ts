import { describe, expect, it } from "vitest";
import type { Entity, Kind, Scope } from "./api";
import { findOverrides, indexOverrides, overrideNotes } from "./precedence";

function item(kind: Kind, name: string, scope: Scope, project: string | null = null, more: Partial<Entity> = {}): Entity {
  const id = `${kind}:${name}:${scope}:${project ?? ""}`;
  return {
    id,
    provider: "claude",
    kind,
    name,
    description: null,
    scope,
    project,
    source: { path: `/x/${id}`, pointer: null },
    status: "active",
    consumers: [],
    sizeBytes: 0,
    modifiedMs: null,
    sensitive: false,
    attrs: {},
    ...more,
  };
}

/** `loser > winner @ project`, sorted, so that a test reads like the rule it checks. */
function pairs(entities: Entity[]): string[] {
  return findOverrides(entities)
    .map((override) => `${override.loserId} < ${override.winnerId} @ ${override.project ?? "everywhere"}`)
    .sort();
}

describe("skills", () => {
  it("the personal skill comes before a project's skill of the same name", () => {
    const personal = item("skill", "review", "user");
    const inApp = item("skill", "review", "project", "app");
    const other = item("skill", "deploy", "project", "app");
    expect(pairs([personal, inApp, other])).toEqual([`${inApp.id} < ${personal.id} @ app`]);
  });

  it("a managed skill comes before both", () => {
    const managed = item("skill", "review", "managed");
    const personal = item("skill", "review", "user");
    const inApp = item("skill", "review", "project", "app");
    expect(pairs([managed, personal, inApp])).toEqual([`${inApp.id} < ${managed.id} @ app`, `${personal.id} < ${managed.id} @ everywhere`].sort());
  });

  it("a plugin's skill never clashes: it is called by the plugin's name", () => {
    expect(pairs([item("skill", "review", "user"), item("skill", "review", "plugin")])).toEqual([]);
  });

  it("the same skill in two projects is no clash: each applies in its own project", () => {
    expect(pairs([item("skill", "review", "project", "app"), item("skill", "review", "project", "web")])).toEqual([]);
  });
});

describe("subagents", () => {
  it("a project's subagent comes before the user's, in that project only", () => {
    const user = item("agent", "reviewer", "user");
    const inApp = item("agent", "reviewer", "project", "app");
    expect(pairs([user, inApp])).toEqual([`${user.id} < ${inApp.id} @ app`]);
  });

  it("the user's comes before a plugin's everywhere, and the project's before both in its project", () => {
    const user = item("agent", "reviewer", "user");
    const plugin = item("agent", "reviewer", "plugin");
    const inApp = item("agent", "reviewer", "project", "app");
    expect(pairs([user, plugin, inApp])).toEqual(
      [`${plugin.id} < ${user.id} @ everywhere`, `${plugin.id} < ${inApp.id} @ app`, `${user.id} < ${inApp.id} @ app`].sort(),
    );
  });
});

describe("MCP servers", () => {
  it("local comes before project, and both before user and plugin, per project", () => {
    const user = item("mcp-server", "db", "user");
    const plugin = item("mcp-server", "db", "plugin");
    const shared = item("mcp-server", "db", "project", "app");
    const local = item("mcp-server", "db", "project-local", "app");
    const webShared = item("mcp-server", "db", "project", "web");
    expect(pairs([user, plugin, shared, local, webShared])).toEqual(
      [
        `${shared.id} < ${local.id} @ app`,
        `${user.id} < ${local.id} @ app`,
        `${plugin.id} < ${local.id} @ app`,
        `${user.id} < ${webShared.id} @ web`,
        `${plugin.id} < ${webShared.id} @ web`,
        `${plugin.id} < ${user.id} @ everywhere`,
      ].sort(),
    );
  });

  it("a server of the desktop app competes with nothing", () => {
    const desktop = item("mcp-server", "db", "user", null, { source: { path: "C:/x/Claude/claude_desktop_config.json", pointer: "/mcpServers/db" } });
    expect(pairs([desktop, item("mcp-server", "db", "project", "app")])).toEqual([]);
  });
});

describe("commands and skills", () => {
  it("a skill is used instead of a command file of the same name", () => {
    const skill = item("skill", "ship", "user");
    const userCommand = item("command", "ship", "user");
    const projectCommand = item("command", "ship", "project", "app");
    expect(pairs([skill, userCommand, projectCommand])).toEqual(
      [`${userCommand.id} < ${skill.id} @ everywhere`, `${projectCommand.id} < ${skill.id} @ app`].sort(),
    );
  });

  it("a project's skill hides the commands of that name in its project", () => {
    const skill = item("skill", "ship", "project", "app");
    const userCommand = item("command", "ship", "user");
    const projectCommand = item("command", "ship", "project", "app");
    expect(pairs([skill, userCommand, projectCommand])).toEqual([`${projectCommand.id} < ${skill.id} @ app`, `${userCommand.id} < ${skill.id} @ app`].sort());
  });
});

describe("what does not count", () => {
  it("an item that is switched off or unreadable hides nothing and is hidden by nothing", () => {
    const off = item("agent", "reviewer", "project", "app", { status: "disabled" });
    const broken = item("agent", "reviewer", "plugin", null, { status: "broken" });
    expect(pairs([item("agent", "reviewer", "user"), off, broken])).toEqual([]);
  });

  it("hooks and memory files all apply together", () => {
    expect(pairs([item("hook", "Stop", "user"), item("hook", "Stop", "project", "app"), item("memory", "CLAUDE.md", "user"), item("memory", "CLAUDE.md", "project", "app")])).toEqual([]);
  });
});

describe("the index and the sentences", () => {
  const user = item("agent", "reviewer", "user");
  const inApp = item("agent", "reviewer", "project", "app");
  const personalSkill = item("skill", "review", "user");
  const projectSkill = item("skill", "review", "project", "app");
  const entities = [user, inApp, personalSkill, projectSkill];
  const overrides = indexOverrides(entities);

  it("tells apart what is ignored everywhere it applies from what is ignored in one project", () => {
    // The project's skill loses in its own project: it is never used.
    expect(overrides.never.has(projectSkill.id)).toBe(true);
    // The user's subagent loses in one project and still applies in the others.
    expect(overrides.never.has(user.id)).toBe(false);
    expect(overrides.byLoser.get(user.id)).toHaveLength(1);
    expect(overrides.byWinner.get(inApp.id)).toHaveLength(1);
  });

  it("says in words where an item is not used, and what it replaces", () => {
    const name = (key: string) => `the ${key} project`;
    expect(overrideNotes(user, overrides, entities, name)).toEqual([
      { text: "Not used in the app project: the project's own of the same name comes first (reviewer).", otherId: inApp.id },
    ]);
    expect(overrideNotes(inApp, overrides, entities, name)).toEqual([{ text: "Used instead of the Global one of the same name.", otherId: user.id }]);
    expect(overrideNotes(projectSkill, overrides, entities, name)).toEqual([
      { text: "Not used: the Global one of the same name comes first (review).", otherId: personalSkill.id },
    ]);
  });
});

describe("other tools", () => {
  it("an item of another tool neither hides one of Claude Code nor is hidden by it", () => {
    const mine = item("skill", "review", "user");
    const inApp = item("skill", "review", "project", "c:/work/app");
    // The same name, for Codex: it reads its own folders, in its own order.
    const codexGlobal = item("skill", "review", "user", null, { id: "codex-global", provider: "codex", consumers: ["codex"] });
    const codexInApp = item("skill", "review", "project", "c:/work/app", { id: "codex-in-app", provider: "codex", consumers: ["codex"] });
    expect(pairs([mine, inApp, codexGlobal, codexInApp])).toEqual([`${inApp.id} < ${mine.id} @ c:/work/app`]);
    // Nothing is claimed about which of Codex's own wins.
    expect(pairs([codexGlobal, codexInApp])).toEqual([]);
  });

  it("a file Claude Code reads beside another tool still follows Claude Code's order", () => {
    const mine = item("skill", "review", "user", null, { consumers: ["claude-code", "claude-desktop"] });
    const shared = item("skill", "review", "project", "c:/work/app", { provider: "codex", consumers: ["codex", "claude-code"] });
    expect(pairs([mine, shared])).toEqual([`${shared.id} < ${mine.id} @ c:/work/app`]);
  });
});
