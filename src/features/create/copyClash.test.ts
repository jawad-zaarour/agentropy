import { describe, expect, it } from "vitest";
import type { Entity, Kind, Scope } from "../../lib/api";
import type { Tool } from "../../lib/tools";
import { copyClash, keptName } from "./copyClash";

const APP = "c:/work/app";

function tool(id: string, surfaces: string[]): Tool {
  return {
    id,
    name: id,
    surfaces,
    report: { info: { id, name: id, surfaces: [], docsUrl: "" }, detection: { surfaces: [] }, capabilities: { kinds: [], hookEvents: [], hookHandlers: [] } },
  };
}

function item(provider: string, kind: Kind, name: string, scope: Scope, project: string | null, path: string, pointer: string | null = null): Entity {
  return {
    id: `${provider}:${kind}:${scope}:${project}:${name}`,
    provider,
    kind,
    scope,
    name,
    description: null,
    source: { path, pointer },
    project,
    consumers: [provider === "claude" ? "claude-code" : provider],
    status: "active",
    sizeBytes: 0,
    modifiedMs: null,
    sensitive: false,
    attrs: {},
  };
}

const claude = tool("claude", ["claude-code", "claude-desktop"]);
const codex = tool("codex", ["codex"]);
const inApp = { scope: "project" as const, project: APP };
const global = { scope: "user" as const, project: null };

describe("keptName", () => {
  it("is the folder of a skill, the file of anything else, and the name of an entry of a settings file", () => {
    expect(keptName(item("claude", "skill", "Review", "user", null, "C:\\home\\.claude\\skills\\review\\SKILL.md"))).toBe("review");
    expect(keptName(item("claude", "command", "git:commit", "user", null, "C:\\home\\.claude\\commands\\git\\commit.md"))).toBe("commit");
    expect(keptName(item("claude", "mcp-server", "docs", "user", null, "C:\\home\\.claude.json", "/mcpServers/docs"))).toBe("docs");
  });
});

describe("copyClash", () => {
  it("finds the command a copy inside Claude Code would replace", () => {
    const source = item("claude", "command", "git:commit", "user", null, "C:\\home\\.claude\\commands\\git\\commit.md");
    // The copy is written as commands/commit.md: a command of that name is in the way there.
    const there = item("claude", "command", "commit", "project", APP, "C:\\work\\app\\.claude\\commands\\commit.md");
    const entities = [source, there];
    expect(copyClash(entities, claude, source, "", inApp, "C:\\work\\app")).toBe(there);
    // Under another name it is free; and so is another project.
    expect(copyClash(entities, claude, source, "ship", inApp, "C:\\work\\app")).toBeNull();
    expect(copyClash(entities, claude, source, "", { scope: "project", project: "c:/work/web" }, "C:\\work\\web")).toBeNull();
  });

  it("does not take another tool's item of the same name for one a copy inside Claude Code would replace", () => {
    const source = item("claude", "mcp-server", "docs", "project", APP, "C:\\work\\app\\.mcp.json", "/mcpServers/docs");
    const codexs = item("codex", "mcp-server", "docs", "user", null, "C:\\home\\.codex\\config.toml", "/mcp_servers/docs");
    expect(copyClash([source, codexs], claude, source, "", global, null)).toBeNull();
    // Claude Code's own server of that name is in the way.
    const mine = item("claude", "mcp-server", "docs", "user", null, "C:\\home\\.claude.json", "/mcpServers/docs");
    expect(copyClash([source, codexs, mine], claude, source, "", global, null)).toBe(mine);
  });

  it("looks among what the tool it goes to reads", () => {
    const source = item("claude", "skill", "review", "user", null, "C:\\home\\.claude\\skills\\review\\SKILL.md");
    const codexs = item("codex", "skill", "review", "user", null, "C:\\home\\.agents\\skills\\review\\SKILL.md");
    expect(copyClash([source, codexs], codex, source, "", global, null)).toBe(codexs);
    expect(copyClash([source], codex, source, "", global, null)).toBeNull();
    // Inside one other tool too: Codex's own skill, copied to where it already is under that name.
    const inProject = item("codex", "skill", "review", "project", APP, "C:\\work\\app\\.agents\\skills\\review\\SKILL.md");
    expect(copyClash([codexs, inProject], codex, codexs, "", inApp, "C:\\work\\app")).toBe(inProject);
  });

  it("has nothing to say without a tool to copy to", () => {
    const source = item("claude", "skill", "review", "user", null, "C:\\home\\.claude\\skills\\review\\SKILL.md");
    expect(copyClash([source], null, source, "", global, null)).toBeNull();
  });
});
