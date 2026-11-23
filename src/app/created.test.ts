import { describe, expect, it } from "vitest";
import type { Change, Entity, Kind, Scope } from "../lib/api";
import { findCreated } from "./created";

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

  it("returns nothing for changes that create nothing", () => {
    expect(findCreated({ change: "delete", entityIds: ["x"] }, [], [])).toBeNull();
  });
});
