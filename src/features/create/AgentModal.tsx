import { useMemo, useState } from "react";
import { Dialog } from "../../components/ui/Dialog";
import { Field, Input, Select } from "../../components/ui/Field";
import type { Entity } from "../../lib/api";
import type { CreateTarget } from "../../lib/kinds";
import { findInTool } from "../../lib/tools";
import { buildAgentMarkdown, extractProjects, findExisting, nameProblem, slugNote, toSlug } from "./builders";
import { CatalogHint, DialogActions, MarkdownDraft, MoreOptions, placesOf, ReplaceNotice, type SubmitChange, ToolPicker, useTarget, useToolChoice } from "./parts";
import { ScopePicker } from "./ScopePicker";

interface AgentModalProps {
  entities: Entity[];
  /** Where the subagent goes by default: the place the dialog was opened from. */
  target?: CreateTarget;
  /** Open the catalog, to install for the tool that is chosen here. */
  onOpenCatalog: (toolId: string) => void;
  onClose: () => void;
  onSubmit: SubmitChange;
}

const STARTER = "You are a focused specialist subagent.\n\n- Inspect only the files relevant to your task.\n- Return concise, evidence-backed findings.";

/** Write a new subagent: a helper with its own instructions and tools that Claude can hand work to. */
export function AgentModal({ entities, target: initial, onOpenCatalog, onClose, onSubmit }: AgentModalProps) {
  const projects = useMemo(() => extractProjects(entities), [entities]);
  const { scope, setScope, project, setProject, target, valid } = useTarget(initial, projects);
  const choice = useToolChoice("agent");
  const { tool, toolId, isClaude, word } = choice;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [model, setModel] = useState("inherit");
  const [tools, setTools] = useState("Read, Grep, Glob");
  const [disallowedTools, setDisallowedTools] = useState("");
  const [permissionMode, setPermissionMode] = useState("default");
  const [maxTurns, setMaxTurns] = useState("");
  const [skills, setSkills] = useState("");
  const [body, setBody] = useState(STARTER);
  const [replaceId, setReplaceId] = useState<string | null>(null);

  const slug = toSlug(name);
  const markdown = useMemo(
    () =>
      // Another tool takes the name, the description and the instructions, and writes them in its own form.
      isClaude
        ? buildAgentMarkdown({ name: name || "new-agent", description, model, tools, disallowedTools, permissionMode, maxTurns, skills, body })
        : buildAgentMarkdown({ name: name || "new-agent", description, model: "inherit", tools: "", disallowedTools: "", permissionMode: "default", maxTurns: "", skills: "", body }),
    [name, description, model, tools, disallowedTools, permissionMode, maxTurns, skills, body, isClaude],
  );
  // Only what the tool reads can be in the way: another tool's subagent of this name is not touched.
  const existing = tool ? findInTool(entities, tool, "agent", slug, target) : findExisting(entities, "agent", slug, target);
  // The agreement to replace is for one item. Change the name or the place, and it has to be given again.
  const replace = existing !== null && replaceId === existing.id;
  const canSubmit = slug.length > 0 && valid && (existing === null || replace);

  function submit() {
    if (!canSubmit) {
      return;
    }
    onSubmit("Create subagent", slug, {
      change: "create-agent",
      scope,
      project: target.project,
      slug,
      content: markdown,
      overwrite: existing !== null,
      provider: toolId,
    });
  }

  return (
    <Dialog
      title="New subagent"
      description={`A subagent is a helper with its own instructions that ${isClaude ? "Claude" : word} can hand work to.`}
      onClose={onClose}
      footer={
        <DialogActions onCancel={onClose} onSubmit={submit} disabled={!canSubmit}>
          Review and create…
        </DialogActions>
      }
    >
      <div className="space-y-4">
        <CatalogHint what="subagent" onOpen={() => onOpenCatalog(toolId)} />
        <ToolPicker choice={choice} />
        <ScopePicker
          scope={scope}
          onScope={setScope}
          project={project}
          onProject={setProject}
          projects={projects}
          paths={isClaude ? { user: `~/.claude/agents/${slug || "<name>"}.md`, project: `.claude/agents/${slug || "<name>"}.md` } : placesOf(tool, "agent")}
        />

        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Name" required className={isClaude ? "sm:col-span-2" : "sm:col-span-3"} error={nameProblem(name)} hint={slugNote(name, "File name", isClaude ? ".md" : "") ?? undefined}>
            {(id, describedBy) => (
              <Input id={id} aria-describedby={describedBy} value={name} onChange={(event) => setName(event.target.value)} placeholder="security-auditor" autoFocus />
            )}
          </Field>
          {isClaude && (
            <Field label="Model">
              {(id) => (
                <Select id={id} value={model} onChange={(event) => setModel(event.target.value)}>
                  <option value="inherit">Same as the session</option>
                  <option value="sonnet">sonnet</option>
                  <option value="opus">opus</option>
                  <option value="haiku">haiku</option>
                </Select>
              )}
            </Field>
          )}
        </div>

        <Field label="Description" hint={`${isClaude ? "Claude" : word} reads this to decide when to hand work to the subagent.`}>
          {(id, describedBy) => (
            <Input
              id={id}
              aria-describedby={describedBy}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Reviews diffs for security, permission and contract problems."
              spellCheck
            />
          )}
        </Field>

        {isClaude && (
          <Field label="Allowed tools" hint="Comma separated. A subagent that only reads cannot break anything.">
            {(id, describedBy) => (
              <Input id={id} aria-describedby={describedBy} value={tools} onChange={(event) => setTools(event.target.value)} placeholder="Read, Grep, Glob, Bash" />
            )}
          </Field>
        )}

        <ReplaceNotice existing={existing} what="subagent" confirmed={replace} onConfirm={(agreed) => setReplaceId(agreed ? (existing?.id ?? null) : null)} />

        <MarkdownDraft label="System prompt" value={body} onChange={setBody} preview={markdown} rows={8} />
        {!isClaude && <p className="text-xs text-dim">{word} gets the name, the description and the prompt, written in its own form. The plan shows the file.</p>}

        {isClaude && (
        <MoreOptions>
          <Field label="Disallowed tools" hint="Comma separated. Removed even when otherwise allowed.">
            {(id, describedBy) => (
              <Input id={id} aria-describedby={describedBy} value={disallowedTools} onChange={(event) => setDisallowedTools(event.target.value)} placeholder="Write, Edit" />
            )}
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Permission mode">
              {(id) => (
                <Select id={id} value={permissionMode} onChange={(event) => setPermissionMode(event.target.value)}>
                  <option value="default">default</option>
                  <option value="acceptEdits">acceptEdits</option>
                  <option value="plan">plan</option>
                  <option value="dontAsk">dontAsk</option>
                </Select>
              )}
            </Field>
            <Field label="Maximum turns">
              {(id) => <Input id={id} value={maxTurns} onChange={(event) => setMaxTurns(event.target.value)} placeholder="No limit" inputMode="numeric" />}
            </Field>
            <Field label="Preloaded skills">
              {(id) => <Input id={id} value={skills} onChange={(event) => setSkills(event.target.value)} placeholder="api-conventions" />}
            </Field>
          </div>
        </MoreOptions>
        )}
      </div>
    </Dialog>
  );
}
