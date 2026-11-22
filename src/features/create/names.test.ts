import { describe, expect, it } from "vitest";
import type { Entity } from "../../lib/api";
import { findCopyClash, ruleNameProblem, rulePath, serverNameProblem, slugProblem } from "./builders";

describe("serverNameProblem", () => {
  it("accepts what Claude Code accepts", () => {
    for (const name of ["", "  ", "postgres", "my-api", "tool_2", "v1.2-beta"]) {
      expect(serverNameProblem(name)).toBeNull();
    }
  });

  it("says why a name is refused", () => {
    expect(serverNameProblem("-x")).toMatch(/hyphen/);
    expect(serverNameProblem("my server")).toMatch(/No spaces/);
    expect(serverNameProblem("déjà")).toMatch(/letters, digits/);
    expect(serverNameProblem("a/b")).not.toBeNull();
  });
});

describe("rule names", () => {
  it("reads a name the way the core does", () => {
    expect(rulePath("  code-quality ")).toBe("code-quality");
    expect(rulePath("backend\\db.md")).toBe("backend/db");
    expect(rulePath("/api/endpoints/")).toBe("api/endpoints");
    expect(rulePath("")).toBe("");
  });

  it("accepts letters, digits, hyphens and underscores, with slashes for subfolders", () => {
    for (const name of ["", "code-quality", "backend/db", "api_v2.md", "a/b/c"]) {
      expect(ruleNameProblem(name)).toBeNull();
    }
  });

  it("says why a name is refused", () => {
    expect(ruleNameProblem("my rule")).toMatch(/letters, digits/);
    expect(ruleNameProblem("a//b")).toMatch(/folder name is missing/);
    expect(ruleNameProblem("../up")).toMatch(/folder name is missing/);
    expect(ruleNameProblem("règle")).toMatch(/letters, digits/);
    // The core only drops a lower-case `.md`: anything else with a dot is refused.
    expect(ruleNameProblem("notes.MD")).not.toBeNull();
  });
});

describe("slugProblem", () => {
  it("accepts a name that is already a slug, and an empty one", () => {
    for (const name of ["", " ", "api-review", "v2", " padded "]) {
      expect(slugProblem(name)).toBeNull();
    }
  });

  it("offers the slug when the name is close to one", () => {
    expect(slugProblem("My Skill")).toBe("Use lower-case letters, digits and single hyphens, for example my-skill.");
    expect(slugProblem("api--review")).toMatch(/api-review/);
    expect(slugProblem("Über")).toMatch(/uber/);
    expect(slugProblem("!!!")).toMatch(/Latin letters/);
  });
});

describe("findCopyClash", () => {
  const item = (kind: Entity["kind"], name: string, path: string, extra: Partial<Entity> = {}): Entity => ({
    id: `${kind}:${path}`,
    provider: "claude",
    kind,
    scope: "user",
    name,
    description: null,
    source: { path, pointer: null },
    project: null,
    consumers: [],
    status: "active",
    sizeBytes: 1,
    modifiedMs: null,
    sensitive: false,
    attrs: {},
    ...extra,
  });
  const app = { scope: "project" as const, project: "c:/work/app" };
  const global = { scope: "user" as const, project: null };
  const home = "C:\\Users\\me\\.claude";
  const entities = [
    // A skill whose name in its file differs from its folder.
    item("skill", "Review helper", `${home}\\skills\\review\\SKILL.md`, { attrs: { folder: `${home}\\skills\\review` } }),
    item("skill", "review", "C:\\work\\app\\.claude\\skills\\review\\SKILL.md", { ...app, attrs: { folder: "C:\\work\\app\\.claude\\skills\\review" } }),
    item("agent", "auditor", `${home}\\agents\\auditor.md`),
    item("memory", "rules/api.md", `${home}\\rules\\api.md`, { attrs: { rule: true } }),
    item("memory", "CLAUDE.md", `${home}\\CLAUDE.md`),
    item("memory", "CLAUDE.md", "C:\\work\\app\\CLAUDE.md", app),
    item("mcp-server", "db", "C:\\Users\\me\\.claude.json", { source: { path: "C:\\Users\\me\\.claude.json", pointer: "/mcpServers/db" } }),
    item("mcp-server", "db", "C:\\work\\app\\.mcp.json", { ...app, source: { path: "C:\\work\\app\\.mcp.json", pointer: "/mcpServers/db" } }),
    item("hook", "Stop", `${home}\\settings.json`),
  ];
  const [globalSkill, appSkill, agent, rule, globalMemory, , globalServer, , hook] = entities;
  const clash = (source: Entity, newName: string, target: typeof app | typeof global) =>
    findCopyClash(entities, source, newName, target, target.scope === "user" ? null : "C:\\work\\app")?.source.path ?? null;

  it("finds the skill folder a copy would land on, by folder and not by the name in the file", () => {
    expect(clash(globalSkill, "", app)).toBe("C:\\work\\app\\.claude\\skills\\review\\SKILL.md");
    expect(clash(appSkill, "", global)).toBe(`${home}\\skills\\review\\SKILL.md`);
    expect(clash(globalSkill, "review-2", app)).toBeNull();
  });

  it("finds a subagent file, a rule and a CLAUDE.md", () => {
    expect(clash(agent, "", app)).toBeNull();
    expect(clash(agent, "auditor", global)).toBe(`${home}\\agents\\auditor.md`);
    expect(clash(rule, "", app)).toBeNull();
    expect(clash(rule, "api", global)).toBe(`${home}\\rules\\api.md`);
    expect(clash(globalMemory, "", app)).toBe("C:\\work\\app\\CLAUDE.md");
  });

  it("finds a server of the same name in the same place, and never a hook", () => {
    expect(clash(globalServer, "", app)).toBe("C:\\work\\app\\.mcp.json");
    expect(clash(globalServer, "db2", app)).toBeNull();
    expect(clash(globalServer, "", { scope: "project-local" as never, project: "c:/work/app" })).toBeNull();
    expect(clash(hook, "", app)).toBeNull();
  });
});
