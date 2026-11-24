import { describe, expect, it } from "vitest";
import type { Entity, Kind } from "../../lib/api";
import { KIND_META } from "../../lib/kinds";
import { sampleInventory, samplePopularCatalog, sampleSearchCatalog } from "../../lib/sample";
import { deleteWording } from "../changes/DeleteDialog";
import { buildAgentMarkdown, buildRuleMarkdown, buildSkillMarkdown, findExisting, findExistingFile, nameProblem, slugNote, toSlug } from "./builders";

describe("toSlug", () => {
  it("normalises mixed text into lowercase hyphenated slugs", () => {
    expect(toSlug("  My Cool Skill!! ")).toBe("my-cool-skill");
    expect(toSlug("API_v2--Check")).toBe("api-v2-check");
  });

  it("keeps the base letter of an accented Latin letter instead of dropping it", () => {
    expect(toSlug("Über Skill 2")).toBe("uber-skill-2");
    expect(toSlug("Straße")).toBe("strasse");
    expect(toSlug("Crème brûlée")).toBe("creme-brulee");
    expect(toSlug("Señor Æsir Łódź Ørsted")).toBe("senor-aesir-lodz-orsted");
    expect(toSlug("İstanbul ıssız")).toBe("istanbul-issiz");
  });

  it("leaves nothing of a name with no Latin letter or digit", () => {
    expect(toSlug("!!!")).toBe("");
    expect(toSlug("日本語")).toBe("");
    expect(toSlug("Привет")).toBe("");
  });

  it("never ends on a hyphen, even when the name is cut at 64 characters", () => {
    const slug = toSlug(`${"a".repeat(63)} b c`);
    expect(slug).toBe("a".repeat(63));
    expect(toSlug("x".repeat(80))).toHaveLength(64);
  });
});

describe("nameProblem and slugNote", () => {
  it("says why a name cannot be used, and nothing while the field is empty", () => {
    expect(nameProblem("")).toBeNull();
    expect(nameProblem("   ")).toBeNull();
    expect(nameProblem("api-review")).toBeNull();
    expect(nameProblem("Über Skill")).toBeNull();
    expect(nameProblem("!!!")).toMatch(/no letter or digit/);
    expect(nameProblem("日本語")).toMatch(/Latin letters/);
  });

  it("shows the name on disk only when it differs from what was typed", () => {
    expect(slugNote("api-review", "Folder name")).toBeNull();
    expect(slugNote("Über Skill 2", "Folder name")).toBe("Folder name: uber-skill-2");
    expect(slugNote("Sec Audit", "File name", ".md")).toBe("File name: sec-audit.md");
    expect(slugNote("!!!", "Folder name")).toBeNull();
    expect(slugNote("", "Folder name")).toBeNull();
  });
});

describe("findExistingFile", () => {
  const file = (path: string, extra: Partial<Entity> = {}): Entity => ({
    id: `memory:${path}`,
    provider: "claude",
    kind: "memory",
    scope: "user",
    name: path.split(/[\\/]/).pop() ?? path,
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
  const inProject = { scope: "project" as const, project: "c:/work/app" };
  const entities = [
    file("C:\\Users\\me\\.claude\\CLAUDE.md"),
    file("C:\\Users\\me\\.claude\\rules\\api.md"),
    file("C:\\work\\app\\CLAUDE.md", inProject),
    // Listed under the project like CLAUDE.md, whatever scope the scan gives it.
    file("C:\\work\\app\\CLAUDE.local.md", { scope: "project-local", project: "c:/work/app" }),
    file("C:\\work\\app\\.claude\\rules\\backend\\db.md", inProject),
    file("C:\\work\\other\\CLAUDE.md", { scope: "project", project: "c:/work/other" }),
  ];
  const find = (relativePath: string, target: typeof inProject | { scope: "user"; project: null }, projectPath: string | null) =>
    findExistingFile(entities, "memory", relativePath, target, projectPath)?.source.path ?? null;

  it("finds the file a new one would replace, by where it is", () => {
    expect(find("CLAUDE.md", { scope: "user", project: null }, null)).toBe("C:\\Users\\me\\.claude\\CLAUDE.md");
    expect(find("rules/api.md", { scope: "user", project: null }, null)).toBe("C:\\Users\\me\\.claude\\rules\\api.md");
    expect(find("CLAUDE.md", inProject, "C:\\work\\app")).toBe("C:\\work\\app\\CLAUDE.md");
    expect(find("CLAUDE.local.md", inProject, "C:\\work\\app")).toBe("C:\\work\\app\\CLAUDE.local.md");
    expect(find(".claude/rules/backend/db.md", inProject, "c:/work/app/")).toBe("C:\\work\\app\\.claude\\rules\\backend\\db.md");
  });

  it("finds nothing where the place is free", () => {
    expect(find("rules/other.md", { scope: "user", project: null }, null)).toBeNull();
    expect(find(".claude/rules/api.md", inProject, "C:\\work\\app")).toBeNull();
    expect(find("CLAUDE.md", { scope: "project", project: "c:/work/new" }, "C:\\work\\new")).toBeNull();
    expect(find("", inProject, "C:\\work\\app")).toBeNull();
    expect(find("CLAUDE.md", inProject, null)).toBeNull();
  });
});

describe("buildSkillMarkdown", () => {
  it("builds valid SKILL.md frontmatter and body", () => {
    const text = buildSkillMarkdown({
      name: "Code Review",
      description: "Reviews diffs for bugs",
      disableModelInvocation: true,
      allowedTools: "Read, Grep",
      paths: ["src/**/*.ts"],
      body: "# Instructions\nCheck edge cases.",
    });
    expect(text).toContain("name: code-review");
    expect(text).toContain('description: "Reviews diffs for bugs"');
    expect(text).toContain("disable-model-invocation: true");
    expect(text).toContain("allowed-tools: Read, Grep");
    expect(text).toContain('  - "src/**/*.ts"');
    expect(text).toContain("# Instructions\nCheck edge cases.");
  });
});

describe("buildAgentMarkdown", () => {
  it("omits inherit/default fields and includes configured ones", () => {
    const text = buildAgentMarkdown({
      name: "Sec Audit",
      description: "Audits IPC boundaries",
      model: "sonnet",
      tools: "Read, Grep, Glob",
      disallowedTools: "Bash",
      permissionMode: "default",
      maxTurns: "12",
      skills: "security-api",
      body: "Inspect carefully.",
    });
    expect(text).toContain("name: sec-audit");
    expect(text).toContain("model: sonnet");
    expect(text).toContain("disallowedTools: Bash");
    expect(text).toContain("maxTurns: 12");
    expect(text).not.toContain("permissionMode");
  });
});

describe("buildRuleMarkdown", () => {
  it("emits paths frontmatter only for modular rules with patterns", () => {
    const scoped = buildRuleMarkdown(["crates/**/*.rs"], "# Rust\nRun cargo test.", true);
    expect(scoped).toContain("---\npaths:\n  - \"crates/**/*.rs\"\n---\n");

    const claudeMd = buildRuleMarkdown(["crates/**/*.rs"], "# Root", false);
    expect(claudeMd).toBe("# Root\n");
  });
});

describe("catalog & hook support", () => {
  it("returns empty results for blank query and matches java skills, agents, and hooks", () => {
    expect(sampleSearchCatalog("skill", "", false).items.length).toBe(0);
    expect(sampleSearchCatalog("skill", "java", false).items[0]?.slug).toBe("java-springboot");
    expect(sampleSearchCatalog("skill", "spring", true).items.some((i) => i.source === "github")).toBe(true);
    expect(sampleSearchCatalog("agent", "java", false).items[0]?.slug).toBe("java-architect");
    expect(sampleSearchCatalog("hook", "build", false).items[0]?.slug).toBe("build-on-change");
  });

  it("provides dedicated delete wording for hooks", () => {
    const hook = sampleInventory().entities.find((e) => e.kind === "hook");
    expect(hook).toBeDefined();
    expect(deleteWording(hook!).confirm).toBe("Remove hook");
  });

  it("names what is removed: only a project's dialog speaks of a project's records", () => {
    const some = sampleInventory().entities[0];
    for (const kind of Object.keys(KIND_META) as Kind[]) {
      if (KIND_META[kind].remove === null) {
        continue;
      }
      const wording = deleteWording({ ...some, kind });
      expect(wording.title === "Delete project records", kind).toBe(kind === "project");
    }
    expect(deleteWording({ ...some, kind: "command" })).toMatchObject({ title: "Delete command", confirm: "Delete command" });
  });

  it("lists the most installed registry entries first when nothing is typed", () => {
    for (const kind of ["skill", "agent", "hook"] as const) {
      const popular = samplePopularCatalog(kind).items;
      expect(popular.length).toBeGreaterThan(2);
      expect(popular.every((item) => item.kind === kind)).toBe(true);
      const installs = popular.map((item) => item.installs ?? 0);
      expect(installs).toEqual(installs.slice().sort((x, y) => y - x));
    }
  });
});

describe("findExisting", () => {
  const entities = sampleInventory().entities;
  const storefront = entities.find((entity) => entity.kind === "project" && entity.name === "storefront")!.project;

  it("finds the item a new one would replace, in the same place only", () => {
    expect(findExisting(entities, "skill", "code-review", { scope: "user", project: null })?.scope).toBe("user");
    expect(findExisting(entities, "skill", "API-Conventions", { scope: "project", project: storefront })?.project).toBe(storefront);
    // The same name in another place is not in the way.
    expect(findExisting(entities, "skill", "api-conventions", { scope: "user", project: null })).toBeNull();
    expect(findExisting(entities, "skill", "code-review", { scope: "project", project: storefront })).toBeNull();
  });

  it("ignores other kinds, plugins and empty names", () => {
    expect(findExisting(entities, "agent", "code-review", { scope: "user", project: null })).toBeNull();
    expect(findExisting(entities, "skill", "figma-to-code", { scope: "user", project: null })).toBeNull();
    expect(findExisting(entities, "skill", "  ", { scope: "user", project: null })).toBeNull();
  });
});
