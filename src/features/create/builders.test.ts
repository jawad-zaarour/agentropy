import { describe, expect, it } from "vitest";
import { sampleInventory, sampleSearchCatalog } from "../../lib/sample";
import { deleteWording } from "../changes/DeleteDialog";
import { buildAgentMarkdown, buildRuleMarkdown, buildSkillMarkdown, toSlug } from "./builders";

describe("toSlug", () => {
  it("normalises mixed text into lowercase hyphenated slugs", () => {
    expect(toSlug("  My Cool Skill!! ")).toBe("my-cool-skill");
    expect(toSlug("API_v2--Check")).toBe("api-v2-check");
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
    expect(deleteWording(hook!).confirm).toBe("REMOVE HOOK");
  });
});
