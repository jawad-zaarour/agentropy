import { useMemo, useState } from "react";
import { Dialog } from "../../components/ui/Dialog";
import { Field, Input, Select } from "../../components/ui/Field";
import type { Entity, RuleTarget } from "../../lib/api";
import { plural } from "../../lib/format";
import type { CreateTarget } from "../../lib/kinds";
import { countLines } from "../editors/frontmatter";
import { LINE_BUDGET } from "../editors/MarkdownEditor";
import { buildRuleMarkdown, extractProjects, findExistingFile, RULE_TEMPLATES, ruleNameProblem, rulePath, type RuleTemplateId } from "./builders";
import { DialogActions, MarkdownDraft, ReplaceNotice, type SubmitChange, useTarget } from "./parts";
import { ScopePicker } from "./ScopePicker";

interface RuleModalProps {
  entities: Entity[];
  /** Where the file goes by default: the place the dialog was opened from. */
  target?: CreateTarget;
  onClose: () => void;
  onSubmit: SubmitChange;
}

const START = RULE_TEMPLATES.find((template) => template.id === "code-quality") ?? RULE_TEMPLATES[0];

/** The file a choice of type and name writes, as shown in the plan. */
function fileName(target: RuleTarget, relativeName: string): string {
  if (target === "modular-rule") {
    return `rules/${rulePath(relativeName)}.md`;
  }
  return target === "claude-local-md" ? "CLAUDE.local.md" : "CLAUDE.md";
}

/**
 * Write an instruction file Claude Code reads at the start of a session:
 * a rule under `.claude/rules/`, a `CLAUDE.md`, or a personal `CLAUDE.local.md`.
 */
export function RuleModal({ entities, target: initial, onClose, onSubmit }: RuleModalProps) {
  const projects = useMemo(() => extractProjects(entities), [entities]);
  // Rules mostly belong to a project: start there when there is one.
  const { scope, setScope, project, setProject, target, valid } = useTarget(
    initial ?? (projects.length > 0 ? { scope: "project", project: projects[0].key } : undefined),
    projects,
  );
  const [templateId, setTemplateId] = useState<RuleTemplateId>(START.id);
  const [fileType, setFileType] = useState<RuleTarget>(START.recommendedTarget);
  const [relativeName, setRelativeName] = useState(START.defaultName);
  const [pathsText, setPathsText] = useState(START.defaultPaths.join(", "));
  const [body, setBody] = useState(START.body);
  const [replaceId, setReplaceId] = useState<string | null>(null);

  const template = RULE_TEMPLATES.find((item) => item.id === templateId) ?? START;
  // CLAUDE.local.md only exists inside a project.
  const effectiveType: RuleTarget = scope === "user" && fileType === "claude-local-md" ? "modular-rule" : fileType;
  const isRule = effectiveType === "modular-rule";

  function applyTemplate(id: RuleTemplateId) {
    const next = RULE_TEMPLATES.find((item) => item.id === id);
    if (!next) {
      return;
    }
    setTemplateId(id);
    setFileType(next.recommendedTarget);
    if (next.recommendedTarget === "modular-rule") {
      setRelativeName(next.defaultName);
    }
    setPathsText(next.defaultPaths.join(", "));
    setBody(next.body);
  }

  const markdown = useMemo(() => buildRuleMarkdown(pathsText.split(","), body, isRule), [pathsText, body, isRule]);
  const lines = countLines(markdown);
  const overBudget = lines > LINE_BUDGET;
  const badName = isRule ? ruleNameProblem(relativeName) : null;
  // Where the file lands: under `.claude` for a rule and for Global, at the root of a project for its CLAUDE.md.
  const landsAt = isRule || scope === "user" ? `${scope === "user" ? "" : ".claude/"}${fileName(effectiveType, relativeName)}` : fileName(effectiveType, relativeName);
  const projectPath = projects.find((option) => option.key === project)?.path ?? null;
  const existing = isRule && rulePath(relativeName) === "" ? null : findExistingFile(entities, "memory", landsAt, target, projectPath);
  // The agreement to replace is for one item. Change the name or the place, and it has to be given again.
  const replace = existing !== null && replaceId === existing.id;
  const canSubmit = valid && (!isRule || (rulePath(relativeName).length > 0 && badName === null)) && (existing === null || replace);

  function submit() {
    if (!canSubmit) {
      return;
    }
    onSubmit("Add rule", fileName(effectiveType, relativeName), {
      change: "create-rule",
      scope,
      project: target.project,
      target: effectiveType,
      relativeName: relativeName.trim(),
      content: markdown,
      overwrite: existing !== null,
    });
  }

  const base = scope === "user" ? "~/.claude/" : "";
  return (
    <Dialog
      title="New rule or CLAUDE.md"
      description="Instructions Claude Code reads when a session starts. Short, concrete rules work best."
      onClose={onClose}
      footer={
        <DialogActions onCancel={onClose} onSubmit={submit} disabled={!canSubmit}>
          Review and save…
        </DialogActions>
      }
    >
      <div className="space-y-4">
        <Field label="Start from" hint={template.summary}>
          {(id, describedBy) => (
            <Select id={id} aria-describedby={describedBy} value={templateId} onChange={(event) => applyTemplate(event.target.value as RuleTemplateId)}>
              {RULE_TEMPLATES.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </Select>
          )}
        </Field>

        <ScopePicker
          scope={scope}
          onScope={setScope}
          project={project}
          onProject={setProject}
          projects={projects}
          paths={{
            user: `~/.claude/${isRule ? fileName(effectiveType, relativeName || "<name>") : "CLAUDE.md"}`,
            project: isRule ? `.claude/${fileName(effectiveType, relativeName || "<name>")}` : fileName(effectiveType, relativeName),
          }}
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Kind of file">
            {(id) => (
              <Select id={id} value={effectiveType} onChange={(event) => setFileType(event.target.value as RuleTarget)}>
                <option value="modular-rule">Rule in {base}.claude/rules (recommended)</option>
                <option value="claude-md">CLAUDE.md, the shared instructions</option>
                {scope !== "user" && <option value="claude-local-md">CLAUDE.local.md, yours alone (not in git)</option>}
              </Select>
            )}
          </Field>
          {isRule && (
            <Field label="File name" required error={badName} hint="Without .md. A slash makes a subfolder: backend/db.">
              {(id, describedBy) => (
                <Input id={id} aria-describedby={describedBy} value={relativeName} onChange={(event) => setRelativeName(event.target.value)} placeholder="code-quality" />
              )}
            </Field>
          )}
        </div>

        <ReplaceNotice existing={existing} what="file" confirmed={replace} onConfirm={(agreed) => setReplaceId(agreed ? (existing?.id ?? null) : null)} />

        {isRule && (
          <Field label="Only for these paths" hint="Comma separated globs. The rule loads when Claude works on a matching file. Empty means always.">
            {(id, describedBy) => (
              <Input id={id} aria-describedby={describedBy} value={pathsText} onChange={(event) => setPathsText(event.target.value)} placeholder="src/api/**/*.ts, tests/**/*" />
            )}
          </Field>
        )}

        <MarkdownDraft
          label="Content"
          value={body}
          onChange={setBody}
          preview={markdown}
          note={
            <span className={overBudget ? "font-medium text-warn" : undefined}>
              {plural(lines, "line")} of {LINE_BUDGET} recommended
            </span>
          }
        />
      </div>
    </Dialog>
  );
}
