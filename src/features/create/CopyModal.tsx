import { useMemo, useState } from "react";
import { useWorkbench } from "../../app/workbench";
import { Dialog } from "../../components/ui/Dialog";
import { Field, Input } from "../../components/ui/Field";
import type { Entity } from "../../lib/api";
import { KIND_ONE } from "../../lib/format";
import { scopeProblem, toolWord, whyNot } from "../../lib/tools";
import { extractProjects, ruleNameProblem, serverNameProblem, slugProblem } from "./builders";
import { copyClash } from "./copyClash";
import { DialogActions, placesNotOffered, ReplaceNotice, type SubmitChange, ToolPicker, useTarget } from "./parts";
import { ScopePicker } from "./ScopePicker";

interface CopyModalProps {
  entity: Entity;
  entities: Entity[];
  onClose: () => void;
  onSubmit: SubmitChange;
}

const SETTINGS_PATHS = { user: "~/.claude/settings.json", project: ".claude/settings.json", "project-local": ".claude/settings.local.json" };
const MCP_PATHS = { user: "~/.claude.json", project: ".mcp.json", "project-local": "~/.claude.json (this project's entry)" };

/**
 * Copy a skill, subagent, command, hook, memory file or MCP server: to another
 * project or to Global, and to another tool. The tool it goes to writes it in
 * its own form.
 */
export function CopyModal({ entity, entities, onClose, onSubmit }: CopyModalProps) {
  const { tools } = useWorkbench();
  // Its own tool, and every other installed tool that has this kind of item.
  const able = useMemo(
    () => tools.filter((tool) => tool.id === entity.provider || whyNot(tool, entity.kind, "create") === null),
    [tools, entity],
  );
  const [chosenTool, setChosenTool] = useState(entity.provider);
  const tool = able.find((item) => item.id === chosenTool) ?? null;
  const toolId = tool?.id ?? entity.provider;
  const cross = toolId !== entity.provider;
  const toClaude = toolId === "claude";

  // Within one tool, a project item cannot be copied onto itself. Another tool can take it in the same place.
  const projects = useMemo(
    () => extractProjects(entities).filter((option) => cross || option.key !== entity.project || entity.scope !== "project"),
    [entities, entity, cross],
  );
  // The usual direction: Global items go to a project, project items go Global.
  const { scope, setScope, project, setProject, target, valid } = useTarget(
    entity.scope === "user" ? { scope: "project", project: projects[0]?.key ?? null } : { scope: "user", project: null },
    projects,
  );
  const [newName, setNewName] = useState("");
  const [replaceId, setReplaceId] = useState<string | null>(null);

  /** To another tool, the usual place is the one it has now; back to its own, the other one. */
  function chooseTool(next: string) {
    setChosenTool(next);
    const sameTool = next === entity.provider;
    const wanted = sameTool === (entity.scope === "user") ? "project" : "user";
    if (wanted === "user" || scopeProblem(able.find((item) => item.id === next), entity.kind, "project") !== null) {
      setScope("user");
    } else {
      setScope("project");
      const there = entity.project !== null && !sameTool ? entity.project : (projects[0]?.key ?? "");
      if (there !== "") {
        setProject(there);
      }
    }
  }

  const isMcp = entity.kind === "mcp-server";
  const isHook = entity.kind === "hook";
  const one = KIND_ONE[entity.kind];
  // A copy's name is taken as it is typed, so it has to be one the core accepts.
  const badName = isHook
    ? null
    : isMcp
      ? serverNameProblem(newName)
      : entity.kind === "memory"
        ? entity.attrs.rule === true
          ? ruleNameProblem(newName)
          : null
        : slugProblem(newName);
  const projectPath = projects.find((option) => option.key === project)?.path ?? null;
  const notOffered = scopeProblem(tool, entity.kind, scope);
  const existing = badName !== null || isHook ? null : copyClash(entities, tool, entity, newName, target, projectPath);
  // The agreement to replace is for one item. Change the name or the place, and it has to be given again.
  const replace = existing !== null && replaceId === existing.id;
  const canSubmit = valid && notOffered === null && badName === null && (existing === null || replace);

  function submit() {
    if (!canSubmit) {
      return;
    }
    onSubmit(cross ? `Copy ${one} to ${toolWord(tool)}` : `Copy ${one}`, entity.name, {
      change: "copy-item",
      entityId: entity.id,
      targetScope: scope,
      targetProject: target.project,
      newName: !isHook && newName.trim() ? newName.trim() : null,
      overwrite: existing !== null,
      targetProvider: toolId,
    });
  }

  return (
    <Dialog
      title={`Copy ${one} ${entity.name}`}
      description={<span className="break-all">From {entity.source.path}</span>}
      size="sm"
      onClose={onClose}
      footer={
        <DialogActions onCancel={onClose} onSubmit={submit} disabled={!canSubmit}>
          Review and copy…
        </DialogActions>
      }
    >
      <div className="space-y-4">
        <ToolPicker choice={{ able, toolId, setToolId: chooseTool }} label="To" />
        <ScopePicker
          label="Copy to"
          scope={scope}
          onScope={setScope}
          project={project}
          onProject={setProject}
          projects={projects}
          allowProjectLocal={toClaude && (isMcp || isHook)}
          paths={toClaude ? (isMcp ? MCP_PATHS : isHook ? SETTINGS_PATHS : undefined) : undefined}
          unavailable={placesNotOffered(tool, entity.kind)}
        />
        {cross && (
          <p className="text-xs text-dim">
            {entity.kind === "skill"
              ? `${toolWord(tool)} gets the whole folder as it is: every tool reads skills in the same form.`
              : `${toolWord(tool)} gets it in its own form. The plan shows the file it writes, and says what is not carried over.`}
          </p>
        )}
        {isMcp && <p className="text-xs text-dim">Secret values (environment variables, headers) are copied without being shown.</p>}

        {!isHook && (
          <>
            <Field label="Name at the destination" error={badName} hint="Leave empty to keep the name.">
              {(id, describedBy) => (
                <Input id={id} aria-describedby={describedBy} value={newName} onChange={(event) => setNewName(event.target.value)} placeholder={entity.name} />
              )}
            </Field>
            <ReplaceNotice existing={existing} what={one} confirmed={replace} onConfirm={(agreed) => setReplaceId(agreed ? (existing?.id ?? null) : null)} />
          </>
        )}
      </div>
    </Dialog>
  );
}
