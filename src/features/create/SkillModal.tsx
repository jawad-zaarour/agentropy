import { useMemo, useState } from "react";
import { Dialog } from "../../components/ui/Dialog";
import { Checkbox, Field, Input } from "../../components/ui/Field";
import type { Entity } from "../../lib/api";
import type { CreateTarget } from "../../lib/kinds";
import { findInTool } from "../../lib/tools";
import { buildSkillMarkdown, extractProjects, findExisting, nameProblem, slugNote, toSlug } from "./builders";
import { CatalogHint, DialogActions, MarkdownDraft, MoreOptions, placesOf, ReplaceNotice, type SubmitChange, ToolPicker, useTarget, useToolChoice } from "./parts";
import { ScopePicker } from "./ScopePicker";

interface SkillModalProps {
  entities: Entity[];
  /** Where the skill goes by default: the place the dialog was opened from. */
  target?: CreateTarget;
  /** Open the catalog, to install for the tool that is chosen here. */
  onOpenCatalog: (toolId: string) => void;
  onClose: () => void;
  onSubmit: SubmitChange;
}

const STARTER = "# Goal\nDescribe the workflow clearly.\n\n## Steps\n1. Inspect relevant files first.\n2. Apply changes and verify tests pass.";

/** Write a new skill: a folder with a SKILL.md that a tool loads when a task calls for it. Every tool reads the same form. */
export function SkillModal({ entities, target: initial, onOpenCatalog, onClose, onSubmit }: SkillModalProps) {
  const projects = useMemo(() => extractProjects(entities), [entities]);
  const { scope, setScope, project, setProject, target, valid } = useTarget(initial, projects);
  const choice = useToolChoice("skill");
  const { tool, toolId, isClaude, word } = choice;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [manualOnly, setManualOnly] = useState(false);
  const [allowedTools, setAllowedTools] = useState("");
  const [pathsText, setPathsText] = useState("");
  const [body, setBody] = useState(STARTER);
  const [replaceId, setReplaceId] = useState<string | null>(null);

  const slug = toSlug(name);
  const markdown = useMemo(
    () =>
      buildSkillMarkdown({
        name: name || "new-skill",
        description,
        // What only Claude Code understands is left out for the other tools.
        disableModelInvocation: isClaude && manualOnly,
        allowedTools: isClaude ? allowedTools : "",
        paths: isClaude ? pathsText.split(",") : [],
        body,
      }),
    [name, description, manualOnly, allowedTools, pathsText, body, isClaude],
  );
  // Only what the tool reads can be in the way: another tool's skill of this name is not touched.
  const existing = tool ? findInTool(entities, tool, "skill", slug, target) : findExisting(entities, "skill", slug, target);
  // The agreement to replace is for one item. Change the name or the place, and it has to be given again.
  const replace = existing !== null && replaceId === existing.id;
  const canSubmit = slug.length > 0 && valid && (existing === null || replace);

  function submit() {
    if (!canSubmit) {
      return;
    }
    onSubmit("Create skill", slug, {
      change: "create-skill",
      scope,
      project: target.project,
      slug,
      content: markdown,
      extraFiles: [],
      overwrite: existing !== null,
      provider: toolId,
    });
  }

  return (
    <Dialog
      title="New skill"
      description={`A skill is a folder of instructions that ${isClaude ? "Claude" : word} loads when a task calls for it.`}
      onClose={onClose}
      footer={
        <DialogActions onCancel={onClose} onSubmit={submit} disabled={!canSubmit}>
          Review and create…
        </DialogActions>
      }
    >
      <div className="space-y-4">
        <CatalogHint what="skill" onOpen={() => onOpenCatalog(toolId)} />
        <ToolPicker choice={choice} />
        <ScopePicker
          scope={scope}
          onScope={setScope}
          project={project}
          onProject={setProject}
          projects={projects}
          paths={isClaude ? { user: `~/.claude/skills/${slug || "<name>"}/`, project: `.claude/skills/${slug || "<name>"}/` } : placesOf(tool, "skill", slug)}
        />

        <Field label="Name" required error={nameProblem(name)} hint={slugNote(name, "Folder name") ?? "Lower-case words joined by hyphens work best."}>
          {(id, describedBy) => (
            <Input id={id} aria-describedby={describedBy} value={name} onChange={(event) => setName(event.target.value)} placeholder="api-review" autoFocus />
          )}
        </Field>

        <Field label="Description" hint={`${isClaude ? "Claude" : word} reads this to decide when to use the skill, so say what it does and when.`}>
          {(id, describedBy) => (
            <Input
              id={id}
              aria-describedby={describedBy}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Reviews REST endpoints against our conventions. Use when adding or changing an API route."
              spellCheck
            />
          )}
        </Field>

        <ReplaceNotice existing={existing} what="skill" confirmed={replace} onConfirm={(agreed) => setReplaceId(agreed ? (existing?.id ?? null) : null)} />

        <MarkdownDraft label="Instructions (SKILL.md)" value={body} onChange={setBody} preview={markdown} />

        {isClaude && (
        <MoreOptions>
          <Field label="Allowed tools" hint="Comma separated. Leave empty to allow the session's tools.">
            {(id, describedBy) => (
              <Input id={id} aria-describedby={describedBy} value={allowedTools} onChange={(event) => setAllowedTools(event.target.value)} placeholder="Read, Grep, Glob, Bash" />
            )}
          </Field>
          <Field label="Load automatically for these paths" hint="Comma separated globs. Leave empty to let Claude decide from the description.">
            {(id, describedBy) => (
              <Input id={id} aria-describedby={describedBy} value={pathsText} onChange={(event) => setPathsText(event.target.value)} placeholder="src/api/**/*.ts, tests/**/*" />
            )}
          </Field>
          <Checkbox checked={manualOnly} onChange={setManualOnly}>
            Only run when I type <code>/{slug || "name"}</code>. Claude never picks it up by itself.
          </Checkbox>
        </MoreOptions>
        )}
      </div>
    </Dialog>
  );
}
