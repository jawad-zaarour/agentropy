import type { Entity, Kind, RuleTarget } from "../../lib/api";
import type { CreateTarget } from "../../lib/kinds";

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

/** True when an item lives exactly where `target` points: Global, or that scope of that project. */
export function livesAt(entity: Entity, target: CreateTarget): boolean {
  if (target.scope === "user") {
    return entity.scope === "user" && entity.project === null;
  }
  return entity.scope === target.scope && entity.project === target.project;
}

/** The item a new one of this kind and name would replace at `target`, if there is one. */
export function findExisting(entities: Entity[], kind: Kind, name: string, target: CreateTarget): Entity | null {
  const wanted = name.trim().toLowerCase();
  if (!wanted) {
    return null;
  }
  return entities.find((entity) => entity.kind === kind && entity.name.toLowerCase() === wanted && livesAt(entity, target)) ?? null;
}

/** A path with either kind of slash, in one spelling, for comparing. */
function comparable(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/**
 * The file a new one would replace: an item of this kind at `target` whose
 * path ends with `relativePath` (`.claude/rules/api.md`, `CLAUDE.md`). Files
 * are matched by where they are, because their names in the lists do not
 * always say (`CLAUDE.local.md` is listed under the project like `CLAUDE.md`).
 */
export function findExistingFile(entities: Entity[], kind: Kind, relativePath: string, target: CreateTarget, projectPath: string | null): Entity | null {
  const wanted = comparable(relativePath);
  if (!wanted) {
    return null;
  }
  const global = target.scope === "user";
  if (!global && projectPath === null) {
    return null;
  }
  return (
    entities.find((entity) => {
      if (entity.kind !== kind) {
        return false;
      }
      const path = comparable(entity.source.path);
      if (global) {
        return entity.scope === "user" && entity.project === null && path.endsWith(`/.claude/${wanted}`);
      }
      return entity.project === target.project && path === `${comparable(projectPath ?? "")}/${wanted}`;
    }) ?? null
  );
}

/** Latin letters that do not come apart into a base letter and an accent. */
const LATIN_SPELLINGS: Record<string, string> = { ß: "ss", æ: "ae", œ: "oe", ø: "o", đ: "d", ð: "d", ł: "l", ı: "i", þ: "th" };

/**
 * A name as a folder or file name: lower-case Latin letters, digits and single
 * hyphens. Accented Latin letters keep their base letter (`Über` is `uber`,
 * `Straße` is `strasse`) instead of being dropped.
 */
export function toSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[ßæœøđðłıþ]/g, (letter) => LATIN_SPELLINGS[letter] ?? letter)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}

/**
 * Why a typed name cannot be used, or null when it can (or nothing is typed
 * yet). A name made only of characters that have no place in a slug, such as
 * `!!!` or a name in a non-Latin script, leaves nothing to name the folder.
 */
export function nameProblem(raw: string): string | null {
  if (raw.trim() === "" || toSlug(raw) !== "") {
    return null;
  }
  return "This name has no letter or digit that can go into a file name. Use Latin letters, digits and hyphens, for example api-review.";
}

/** Why a name cannot be an MCP server's, or null. Claude Code takes letters, digits, `-`, `_` and `.`; the core refuses the rest. */
export function serverNameProblem(raw: string): string | null {
  const name = raw.trim();
  if (name === "") {
    return null;
  }
  if (name.startsWith("-")) {
    return "A server name cannot start with a hyphen: Claude Code would read it as an option.";
  }
  if (!/^[A-Za-z0-9._-]+$/.test(name)) {
    return "A server name holds letters, digits, hyphens, underscores and dots only. No spaces.";
  }
  return null;
}

/**
 * A rule's place under `rules/`, as the core reads what was typed: slashes
 * make subfolders, and a trailing `.md` is not part of the name. Empty when
 * nothing usable was typed.
 */
export function rulePath(raw: string): string {
  return raw
    .trim()
    .replace(/^[\\/]+|[\\/]+$/g, "")
    .replace(/\.md$/, "")
    .replace(/\\/g, "/");
}

/** Why a rule's file name cannot be used, or null. Each part holds letters, digits, `-` and `_`. */
export function ruleNameProblem(raw: string): string | null {
  if (raw.trim() === "") {
    return null;
  }
  const parts = rulePath(raw).split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    return "A folder name is missing: write one name on each side of a slash, for example backend/db.";
  }
  if (parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) {
    return "A rule's file name holds letters, digits, hyphens and underscores only. A slash makes a subfolder.";
  }
  return null;
}

/** Why a name cannot be a skill's or a subagent's as it is typed, or null. Unlike a new item's name, a copy's is taken literally. */
export function slugProblem(raw: string): string | null {
  const name = raw.trim();
  if (name === "" || (name === toSlug(name) && !name.includes("--"))) {
    return null;
  }
  const slug = toSlug(name);
  return slug === ""
    ? "Use lower-case Latin letters, digits and single hyphens, for example api-review."
    : `Use lower-case letters, digits and single hyphens, for example ${slug}.`;
}

/** The last part of a path, with either kind of slash. */
function lastPart(path: string): string {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
}

/**
 * The item a copy would land on. `newName` is what was typed for the copy,
 * empty to keep the name. The copy goes where the core puts it: a skill in
 * its folder, a subagent or a rule in its file, a server under its name.
 * Hooks are merged into the settings file, so they never land on anything.
 */
export function findCopyClash(entities: Entity[], source: Entity, newName: string, target: CreateTarget, projectPath: string | null): Entity | null {
  const typed = newName.trim();
  const inClaude = (relative: string) => (target.scope === "user" ? relative : `.claude/${relative}`);
  switch (source.kind) {
    case "mcp-server":
      return findExisting(entities, "mcp-server", typed || source.name, target);
    case "skill": {
      const folder = typed || lastPart(typeof source.attrs.folder === "string" ? source.attrs.folder : source.source.path.replace(/[\\/][^\\/]*$/, ""));
      return findExistingFile(entities, "skill", inClaude(`skills/${folder}/SKILL.md`), target, projectPath);
    }
    case "agent": {
      const file = typed || lastPart(source.source.path).replace(/\.md$/i, "");
      return findExistingFile(entities, "agent", inClaude(`agents/${file}.md`), target, projectPath);
    }
    case "memory": {
      const file = lastPart(source.source.path);
      if (source.attrs.rule === true) {
        const rule = rulePath(typed || (source.name.startsWith("rules/") ? source.name.slice("rules/".length) : file));
        return findExistingFile(entities, "memory", inClaude(`rules/${rule}.md`), target, projectPath);
      }
      // CLAUDE.md sits in `~/.claude` for Global and at the root of a project.
      const local = file === "CLAUDE.local.md" && target.scope === "project";
      return findExistingFile(entities, "memory", local ? "CLAUDE.local.md" : "CLAUDE.md", target, projectPath);
    }
    default:
      return null;
  }
}

/** What the name will be on disk, when that differs from what was typed. Null when it is the same, or unusable. */
export function slugNote(raw: string, what: string, suffix = ""): string | null {
  const slug = toSlug(raw);
  if (slug === "" || slug === raw) {
    return null;
  }
  return `${what}: ${slug}${suffix}`;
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

/** A YAML double-quoted scalar. `splitFrontmatter` and the core's reader both undo these escapes. */
export function yamlScalar(value: string): string {
  const escaped = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"${escaped}"`;
}
