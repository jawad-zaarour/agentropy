import { describe, expect, it } from "vitest";
import type { Change, Entity, Kind, Scope } from "../lib/api";
import type { Tool } from "../lib/tools";
import { findCreated, toolNamedBy } from "./created";

const APP = "c:/work/app";

function item(kind: Kind, name: string, scope: Scope, project: string | null, extra: Partial<Entity> = {}): Entity {
  return {
    id: `${kind}:${scope}:${project}:${name}`,
    provider: "claude",
    kind,
    scope,
    name,
    description: null,
    source: { path: `C:\\x\\${name}`, pointer: null },
    project,
    consumers: [],
    status: "active",
    sizeBytes: 0,
    modifiedMs: null,
    sensitive: false,
    attrs: {},
    ...extra,
  };
}

describe("findCreated", () => {
  it("finds a new skill in the scope and project it was created in, not a namesake elsewhere", () => {
    const global = item("skill", "api-review", "user", null);
    const inApp = item("skill", "api-review", "project", APP);
    const change: Extract<Change, { change: "create-skill" }> = {
      change: "create-skill",
      scope: "project",
      project: APP,
      slug: "API-Review",
      content: "",
      extraFiles: [],
      overwrite: false,
    };
    expect(findCreated(change, [global], [global, inApp])).toBe(inApp);
    expect(findCreated({ ...change, scope: "user", project: null }, [], [global, inApp])).toBe(global);
    expect(findCreated({ ...change, project: "c:/work/web" }, [], [global, inApp])).toBeNull();
  });

  it("finds a new subagent and a new MCP server by name", () => {
    const agent = item("agent", "reviewer", "user", null);
    const server = item("mcp-server", "postgres", "project-local", APP);
    expect(findCreated({ change: "create-agent", scope: "user", project: null, slug: "reviewer", content: "", overwrite: false }, [], [agent, server])).toBe(agent);
    expect(
      findCreated(
        {
          change: "upsert-mcp",
          input: { name: "postgres", scope: "project-local", project: APP, transport: "stdio", command: "uvx", args: [], url: null, env: [], headers: [], sourceEntityId: null },
        },
        [],
        [agent, server],
      ),
    ).toBe(server);
  });

  it("prefers the hook that was not there before when several share an event and matcher", () => {
    const old = item("hook", "PreToolUse [Bash]", "user", null, { id: "hook:old", attrs: { event: "PreToolUse", matcher: "Bash", action: "a" } });
    const fresh = item("hook", "PreToolUse [Bash]", "user", null, { id: "hook:new", attrs: { event: "PreToolUse", matcher: "Bash", action: "b" } });
    const change: Extract<Change, { change: "create-hook" }> = {
      change: "create-hook",
      input: { scope: "user", project: null, event: "PreToolUse", matcher: "Bash", handlerType: "command", action: "b", timeout: null },
      files: [],
    };
    expect(findCreated(change, [old], [old, fresh])).toBe(fresh);
    // A hook with no matcher is recorded with no matcher attribute at all.
    const stop = item("hook", "Stop", "user", null, { attrs: { event: "Stop" } });
    expect(findCreated({ change: "create-hook", input: { ...change.input, event: "Stop", matcher: "" }, files: [] }, [], [stop])).toBe(stop);
  });

  it("finds a rule by the file it writes", () => {
    const rule = item("memory", "code-quality.md", "project", APP, { source: { path: "C:\\work\\app\\.claude\\rules\\code-quality.md", pointer: null } });
    const root = item("memory", "CLAUDE.md", "project", APP, { source: { path: "C:\\work\\app\\CLAUDE.md", pointer: null } });
    const base = { change: "create-rule" as const, scope: "project" as const, project: APP, content: "", overwrite: false };
    expect(findCreated({ ...base, target: "modular-rule", relativeName: "code-quality" }, [], [root, rule])).toBe(rule);
    expect(findCreated({ ...base, target: "claude-md", relativeName: "" }, [], [root, rule])).toBe(root);
    expect(findCreated({ ...base, target: "claude-local-md", relativeName: "" }, [], [root, rule])).toBeNull();
  });

  it("finds the copy of an item at its destination, under its new name when one was given", () => {
    const source = item("skill", "deploy", "project", APP);
    const copy = item("skill", "deploy", "user", null);
    const renamed = item("skill", "ship", "user", null);
    const change: Extract<Change, { change: "copy-item" }> = {
      change: "copy-item",
      entityId: source.id,
      targetScope: "user",
      targetProject: null,
      newName: null,
      overwrite: false,
    };
    expect(findCreated(change, [source], [source, copy])).toBe(copy);
    expect(findCreated({ ...change, newName: "ship" }, [source], [source, renamed])).toBe(renamed);
    expect(findCreated({ ...change, entityId: "skill:gone" }, [source], [source, copy])).toBeNull();
  });

  describe("with several tools", () => {
    const tool = (id: string, surfaces: string[]): Tool => ({
      id,
      name: id,
      surfaces,
      report: { info: { id, name: id, surfaces: [], docsUrl: "" }, detection: { surfaces: [] }, capabilities: { kinds: [], hookEvents: [], hookHandlers: [] } },
    });
    const tools = [tool("claude", ["claude-code"]), tool("codex", ["codex"]), tool("antigravity", ["antigravity"])];
    const of = (provider: string, consumers: string[], entity: Entity): Entity => ({ ...entity, id: `${provider}:${entity.id}`, provider, consumers });

    it("finds the skill of the tool it was made for, not a namesake of another tool in the same place", () => {
      const claudes = of("claude", ["claude-code"], item("skill", "notes", "user", null));
      const codexes = of("codex", ["codex"], item("skill", "notes", "user", null));
      const change: Change = { change: "create-skill", scope: "user", project: null, slug: "notes", content: "", extraFiles: [], overwrite: false, provider: "codex" };
      expect(findCreated(change, [claudes], [claudes, codexes], tools)).toBe(codexes);
      expect(findCreated({ ...change, provider: "claude" }, [codexes], [claudes, codexes], tools)).toBe(claudes);
      // A change that names no tool is Claude Code's.
      expect(findCreated({ ...change, provider: undefined }, [], [codexes, claudes], tools)).toBe(claudes);
      // The scan did not show it for that tool: nothing is picked in its place.
      expect(findCreated({ ...change, provider: "antigravity" }, [], [claudes, codexes], tools)).toBeNull();
    });

    it("finds an item in a place two tools read, whichever of them listed it", () => {
      // Made for Antigravity in a project's `.agents/skills`, which Codex lists first.
      const shared = of("codex", ["codex", "antigravity"], item("skill", "notes", "project", APP));
      const change: Change = { change: "create-skill", scope: "project", project: APP, slug: "notes", content: "", extraFiles: [], overwrite: false, provider: "antigravity" };
      expect(findCreated(change, [], [shared], tools)).toBe(shared);
    });

    it("finds a memory file by the name its tool has for it", () => {
      const file = (provider: string, name: string, scope: Scope, project: string | null) =>
        of(provider, [provider === "claude" ? "claude-code" : provider], item("memory", name, scope, project, { source: { path: `C:\\x\\${name}`, pointer: null } }));
      const agents = file("codex", "AGENTS.md", "user", null);
      const gemini = file("antigravity", "GEMINI.md", "user", null);
      const claudeMd = file("claude", "CLAUDE.md", "user", null);
      const all = [claudeMd, agents, gemini];
      const change: Change = { change: "create-rule", scope: "user", project: null, target: "claude-md", relativeName: "", content: "", overwrite: false };
      expect(findCreated({ ...change, provider: "codex" }, [], all, tools)).toBe(agents);
      expect(findCreated({ ...change, provider: "antigravity" }, [], all, tools)).toBe(gemini);
      expect(findCreated(change, [], all, tools)).toBe(claudeMd);
      // Copied to another tool, a memory file is found under that tool's name for it.
      const copy: Change = { change: "copy-item", entityId: claudeMd.id, targetScope: "user", targetProject: null, newName: null, overwrite: true, targetProvider: "codex" };
      expect(findCreated(copy, all, all, tools)).toBe(agents);
    });

    it("finds a copied hook by its command, under the name the moment has in the other tool", () => {
      const hook = (provider: string, event: string, id: string) =>
        of(provider, [provider === "claude" ? "claude-code" : provider], item("hook", event, "user", null, { id, attrs: { event, matcher: "", action: "./check.sh" } }));
      const source = hook("claude", "Stop", "h1");
      const copied = hook("antigravity", "PostInvocation", "h2");
      const change: Change = { change: "copy-item", entityId: source.id, targetScope: "user", targetProject: null, newName: null, overwrite: false, targetProvider: "antigravity" };
      expect(findCreated(change, [source], [source, copied], tools)).toBe(copied);
    });
  });

  it("knows the tool a change names", () => {
    expect(toolNamedBy({ change: "create-skill", scope: "user", project: null, slug: "a", content: "", extraFiles: [], overwrite: false, provider: "codex" })).toBe("codex");
    expect(toolNamedBy({ change: "create-skill", scope: "user", project: null, slug: "a", content: "", extraFiles: [], overwrite: false })).toBeNull();
    expect(toolNamedBy({ change: "copy-item", entityId: "x", targetScope: "user", targetProject: null, newName: null, overwrite: false, targetProvider: "antigravity" })).toBe("antigravity");
    expect(toolNamedBy({ change: "delete", entityIds: ["x"] })).toBeNull();
  });

  it("returns nothing for changes that create nothing", () => {
    expect(findCreated({ change: "delete", entityIds: ["x"] }, [], [])).toBeNull();
  });
});
