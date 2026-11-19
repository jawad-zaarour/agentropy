import { useMemo, useState } from "react";
import { ActionButton, Dialog } from "../../components/ui/Dialog";
import type { Change, Entity, RuleTarget, Scope } from "../../lib/api";
import { countLines } from "../editors/frontmatter";
import { MarkdownView } from "../editors/MarkdownView";
import { buildRuleMarkdown, extractProjects, RULE_TEMPLATES, type RuleTemplateId } from "./builders";
import { ScopePicker } from "./ScopePicker";

interface RuleModalProps {
  entities: Entity[];
  initialProject?: string | null;
  onClose: () => void;
  onSubmit: (title: string, subject: string, change: Change) => void;
}

/**
 * Guided creation of Claude Code best-practice instruction files:
 * - `.claude/rules/<name>.md` (modular, supports `paths:` glob frontmatter)
 * - `CLAUDE.md` (project root or user global)
 * - `CLAUDE.local.md` (personal gitignored project overrides)
 */
export function RuleModal({ entities, initialProject = null, onClose, onSubmit }: RuleModalProps) {
  const projects = useMemo(() => extractProjects(entities), [entities]);
  const [templateId, setTemplateId] = useState<RuleTemplateId>("code-quality");
  const [scope, setScope] = useState<Scope>(initialProject || projects.length > 0 ? "project" : "user");
  const [project, setProject] = useState<string>(initialProject ?? projects[0]?.key ?? "");
  const [target, setTarget] = useState<RuleTarget>("modular-rule");
  const [relativeName, setRelativeName] = useState("code-quality");
  const [pathsText, setPathsText] = useState("src/**/*.ts, src/**/*.tsx");
  const [body, setBody] = useState(RULE_TEMPLATES[1].body);
  const [overwrite, setOverwrite] = useState(false);
  const [tab, setTab] = useState<"write" | "preview">("write");

  function applyTemplate(id: RuleTemplateId) {
    const tpl = RULE_TEMPLATES.find((t) => t.id === id);
    if (!tpl) {
      return;
    }
    setTemplateId(id);
    setTarget(scope === "user" && tpl.recommendedTarget === "claude-local-md" ? "modular-rule" : tpl.recommendedTarget);
    if (tpl.recommendedTarget === "modular-rule") {
      setRelativeName(tpl.defaultName);
    }
    setPathsText(tpl.defaultPaths.join(", "));
    setBody(tpl.body);
  }

  const effectiveTarget: RuleTarget = scope === "user" && target === "claude-local-md" ? "modular-rule" : target;
  const allowFrontmatter = effectiveTarget === "modular-rule";
  const markdown = useMemo(
    () =>
      buildRuleMarkdown(
        pathsText
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        body,
        allowFrontmatter,
      ),
    [pathsText, body, allowFrontmatter],
  );
  const lines = countLines(markdown);
  const overBudget = lines > 200;

  const canSubmit =
    (scope === "user" || project !== "") && (effectiveTarget !== "modular-rule" || relativeName.trim().length > 0);

  function handleSubmit() {
    if (!canSubmit) {
      return;
    }
    const subject =
      effectiveTarget === "modular-rule"
        ? `rules/${relativeName.trim().replace(/\.md$/i, "")}.md`
        : effectiveTarget === "claude-local-md"
          ? "CLAUDE.local.md"
          : "CLAUDE.md";

    onSubmit("Add best-practices rule", subject, {
      change: "create-rule",
      scope,
      project: scope === "user" ? null : project,
      target: effectiveTarget,
      relativeName: relativeName.trim(),
      content: markdown,
      overwrite,
    });
  }

  return (
    <Dialog title="Add Best-Practices Rule / CLAUDE.md" onClose={onClose}>
      <div className="space-y-3 text-xs">
        <div className="border border-line bg-raised p-2.5">
          <span className="mb-1.5 block text-dim">CLAUDE CODE BEST-PRACTICES TEMPLATE</span>
          <div className="flex flex-wrap gap-1.5">
            {RULE_TEMPLATES.map((tpl) => {
              const active = tpl.id === templateId;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => applyTemplate(tpl.id)}
                  className={`border px-2 py-1 ${
                    active ? "border-fg bg-fg font-semibold text-bg" : "border-line bg-bg text-dim hover:text-fg"
                  }`}
                >
                  {tpl.label}
                </button>
              );
            })}
          </div>
          <p className="mt-1.5 font-sans text-xs text-dim">
            {RULE_TEMPLATES.find((t) => t.id === templateId)?.summary} Keep files under 200 lines, prefer concrete
            verifiable rules, and use <code className="text-fg">@path/to/doc.md</code> imports for deep specs.
          </p>
        </div>

        <ScopePicker
          scope={scope}
          onScope={setScope}
          project={project}
          onProject={setProject}
          projects={projects}
          labels={{
            user: "ALL PROJECTS (GLOBAL ~/.claude)",
            project: "SPECIFIC PROJECT",
          }}
        />

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-dim">FILE TYPE</span>
            <select
              value={effectiveTarget}
              onChange={(e) => setTarget(e.target.value as RuleTarget)}
              className="w-full border border-line bg-raised px-2 py-1.5 text-xs text-fg"
            >
              <option value="modular-rule">.claude/rules/*.md (Modular Rule — Recommended)</option>
              <option value="claude-md">CLAUDE.md (Shared Root Instructions)</option>
              {scope === "project" && (
                <option value="claude-local-md">CLAUDE.local.md (Personal Gitignored Overrides)</option>
              )}
            </select>
          </label>

          {effectiveTarget === "modular-rule" && (
            <label className="block">
              <span className="mb-1 block text-dim">RULE FILE NAME (e.g. api-design or backend/db)</span>
              <input
                value={relativeName}
                onChange={(e) => setRelativeName(e.target.value)}
                placeholder="code-quality"
                spellCheck={false}
                className="w-full border border-line bg-raised px-2 py-1 text-sm text-fg"
              />
            </label>
          )}
        </div>

        {allowFrontmatter && (
          <label className="block">
            <span className="mb-1 block text-dim">
              PATH SCOPING GLOBS (OPTIONAL — LOADS ONLY WHEN CLAUDE READS/EDITS MATCHING FILES)
            </span>
            <input
              value={pathsText}
              onChange={(e) => setPathsText(e.target.value)}
              placeholder='Leave empty to load always, or enter e.g. src/api/**/*.ts, tests/**/*'
              spellCheck={false}
              className="w-full border border-line bg-raised px-2 py-1 text-xs text-fg"
            />
          </label>
        )}

        <label className="flex cursor-pointer items-center gap-2">
          <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
          <span>Overwrite if this file already exists (keeps backup in Trash)</span>
        </label>

        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className={overBudget ? "text-accent font-semibold" : "text-dim"}>
              RULE CONTENT ({lines} / 200 LINES RECOMMENDED)
            </span>
            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => setTab("write")}
                className={`border px-2 py-0.5 ${tab === "write" ? "border-fg bg-fg text-bg font-semibold" : "border-line text-dim"}`}
              >
                EDITOR
              </button>
              <button
                type="button"
                onClick={() => setTab("preview")}
                className={`border px-2 py-0.5 ${tab === "preview" ? "border-fg bg-fg text-bg font-semibold" : "border-line text-dim"}`}
              >
                PREVIEW
              </button>
            </div>
          </div>

          {tab === "write" ? (
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={9}
              spellCheck={false}
              className="w-full border border-line bg-raised p-2 font-mono text-[13px] text-fg"
            />
          ) : (
            <div className="max-h-60 overflow-auto border border-line bg-raised p-3">
              <MarkdownView text={markdown} />
            </div>
          )}
        </div>

        <div className="flex justify-end gap-3 pt-2">
          <ActionButton onClick={onClose}>CANCEL</ActionButton>
          <ActionButton disabled={!canSubmit} onClick={handleSubmit}>
            REVIEW &amp; SAVE RULE
          </ActionButton>
        </div>
      </div>
    </Dialog>
  );
}
