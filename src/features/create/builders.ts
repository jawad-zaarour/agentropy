import type { Entity, RuleTarget } from "../../lib/api";

export interface ProjectOption {
  key: string;
  name: string;
  path: string;
  exists: boolean;
}

export function extractProjects(entities: Entity[]): ProjectOption[] {
  return entities
    .filter((e) => e.kind === "project" && e.project !== null && e.attrs.folderExists !== false)
    .map((e) => ({
      key: e.project as string,
      name: e.name,
      path: e.source.path,
      exists: e.attrs.folderExists !== false,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
}

export function toSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export interface SkillDraftInput {
  name: string;
  description: string;
  disableModelInvocation: boolean;
  allowedTools: string;
  paths: string[];
  body: string;
}

export function buildSkillMarkdown(input: SkillDraftInput): string {
  const fm: string[] = ["---", `name: ${toSlug(input.name) || "new-skill"}`];
  if (input.description.trim()) {
    fm.push(`description: ${yamlScalar(input.description.trim())}`);
  }
  if (input.disableModelInvocation) {
    fm.push("disable-model-invocation: true");
  }
  if (input.allowedTools.trim()) {
    fm.push(`allowed-tools: ${input.allowedTools.trim()}`);
  }
  const cleanPaths = input.paths.map((p) => p.trim()).filter(Boolean);
  if (cleanPaths.length > 0) {
    fm.push("paths:");
    for (const pattern of cleanPaths) {
      fm.push(`  - ${yamlScalar(pattern)}`);
    }
  }
  fm.push("---", "");
  return `${fm.join("\n")}${input.body.trimEnd()}\n`;
}

export interface AgentDraftInput {
  name: string;
  description: string;
  model: string;
  tools: string;
  disallowedTools: string;
  permissionMode: string;
  maxTurns: string;
  skills: string;
  body: string;
}

export function buildAgentMarkdown(input: AgentDraftInput): string {
  const fm: string[] = ["---", `name: ${toSlug(input.name) || "new-agent"}`];
  if (input.description.trim()) {
    fm.push(`description: ${yamlScalar(input.description.trim())}`);
  }
  if (input.model.trim() && input.model !== "inherit") {
    fm.push(`model: ${input.model.trim()}`);
  }
  if (input.tools.trim()) {
    fm.push(`tools: ${input.tools.trim()}`);
  }
  if (input.disallowedTools.trim()) {
    fm.push(`disallowedTools: ${input.disallowedTools.trim()}`);
  }
  if (input.permissionMode.trim() && input.permissionMode !== "default") {
    fm.push(`permissionMode: ${input.permissionMode.trim()}`);
  }
  if (input.maxTurns.trim()) {
    const n = Number.parseInt(input.maxTurns.trim(), 10);
    if (Number.isFinite(n) && n > 0) {
      fm.push(`maxTurns: ${n}`);
    }
  }
  if (input.skills.trim()) {
    fm.push(`skills: ${input.skills.trim()}`);
  }
  fm.push("---", "");
  return `${fm.join("\n")}${input.body.trimEnd()}\n`;
}

export type RuleTemplateId = "project-starter" | "code-quality" | "testing" | "security-api" | "git-workflow" | "blank";

export interface RuleTemplate {
  id: RuleTemplateId;
  label: string;
  defaultName: string;
  recommendedTarget: RuleTarget;
  defaultPaths: string[];
  summary: string;
  body: string;
}

export const RULE_TEMPLATES: RuleTemplate[] = [
  {
    id: "project-starter",
    label: "Project CLAUDE.md Starter",
    defaultName: "CLAUDE",
    recommendedTarget: "claude-md",
    defaultPaths: [],
    summary: "Concise root CLAUDE.md (< 200 lines) with commands, architecture & conventions.",
    body: `# Project Instructions

## Commands
- Build: \`npm run build\`
- Test: \`npm test\`
- Lint / Typecheck: \`npm run lint && npm run typecheck\`

## Architecture
- Keep modules single-purpose; reuse shared helpers instead of duplicating logic.
- Reference deeper documentation using \`@docs/architecture.md\` rather than pasting long specs here.

## Verification
- Run the relevant test suite after edits and confirm zero type or lint errors before finishing.`,
  },
  {
    id: "code-quality",
    label: "Code Quality & Clean Architecture",
    defaultName: "code-quality",
    recommendedTarget: "modular-rule",
    defaultPaths: ["src/**/*.ts", "src/**/*.tsx"],
    summary: "Path-scoped modular rule enforcing clean boundaries, shallow nesting, and error handling.",
    body: `# Code Quality Rules

- Keep functions small and single-purpose with early returns and shallow nesting.
- Handle variants through mappings or shared helpers rather than repeated if/else chains.
- Never silently swallow errors; surface actionable context to callers or UI status regions.
- Preserve existing public contracts and docstrings unless a breaking change is explicitly intended.`,
  },
  {
    id: "testing",
    label: "Testing & Verification Standards",
    defaultName: "testing",
    recommendedTarget: "modular-rule",
    defaultPaths: ["**/*.test.*", "tests/**/*"],
    summary: "Concrete testing guidelines loaded automatically when editing tests.",
    body: `# Testing Standards

- Test observable behaviour and edge cases rather than private implementation details.
- Isolate filesystem or network dependencies using temp sandboxes or fixtures.
- Never relax assertions or skip failing tests to make a suite pass.
- Include regression tests for every bug fix.`,
  },
  {
    id: "security-api",
    label: "Security & API Contracts",
    defaultName: "security-api",
    recommendedTarget: "modular-rule",
    defaultPaths: ["src/api/**/*", "src-tauri/**/*"],
    summary: "Path-scoped rule for API endpoints, IPC boundaries, and secret hygiene.",
    body: `# Security & API Rules

- Validate all external and IPC inputs at the boundary before acting on them.
- Never log, serialize, or return raw secrets, API tokens, or credentials to UI layers.
- Enforce path confinement on file operations; reject \`..\` traversal segments.
- Keep API response schemas backward-compatible and explicitly typed.`,
  },
  {
    id: "git-workflow",
    label: "Git & PR Workflow",
    defaultName: "git-workflow",
    recommendedTarget: "modular-rule",
    defaultPaths: [],
    summary: "Branching, commit hygiene, and pre-PR verification checklist.",
    body: `# Git & PR Workflow

- Use concise imperative commit messages focused on why the change was made.
- Keep diffs focused on the requested scope; avoid unrelated formatting churn.
- Verify all unit, integration, and lint checks pass locally before opening or updating a PR.`,
  },
  {
    id: "blank",
    label: "Blank Rule",
    defaultName: "custom-rule",
    recommendedTarget: "modular-rule",
    defaultPaths: [],
    summary: "Start from an empty Markdown file with optional path scoping.",
    body: `# Rule Title

- Add concrete, verifiable instructions here.`,
  },
];

export function buildRuleMarkdown(paths: string[], body: string, allowFrontmatter: boolean): string {
  const cleanPaths = paths.map((p) => p.trim()).filter(Boolean);
  if (!allowFrontmatter || cleanPaths.length === 0) {
    return `${body.trimEnd()}\n`;
  }
  const fm = ["---", "paths:"];
  for (const pattern of cleanPaths) {
    fm.push(`  - ${yamlScalar(pattern)}`);
  }
  fm.push("---", "");
  return `${fm.join("\n")}${body.trimEnd()}\n`;
}

function yamlScalar(value: string): string {
  const escaped = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"${escaped}"`;
}
