import { useMemo, useState } from "react";
import { Dialog } from "../../components/ui/Dialog";
import { Field, Input } from "../../components/ui/Field";
import type { Entity } from "../../lib/api";
import { KIND_ONE } from "../../lib/format";
import { extractProjects, findCopyClash, ruleNameProblem, serverNameProblem, slugProblem } from "./builders";
import { DialogActions, ReplaceNotice, type SubmitChange, useTarget } from "./parts";
import { ScopePicker } from "./ScopePicker";

interface CopyModalProps {
  entity: Entity;
  entities: Entity[];
  onClose: () => void;
  onSubmit: SubmitChange;
}

const SETTINGS_PATHS = { user: "~/.claude/settings.json", project: ".claude/settings.json", "project-local": ".claude/settings.local.json" };
const MCP_PATHS = { user: "~/.claude.json", project: ".mcp.json", "project-local": "~/.claude.json (this project's entry)" };

/** Copy a skill, subagent, hook, rule or MCP server to another project, or to Global. */
export function CopyModal({ entity, entities, onClose, onSubmit }: CopyModalProps) {
  // A project item cannot be copied onto itself.
  const projects = useMemo(
    () => extractProjects(entities).filter((option) => option.key !== entity.project || entity.scope !== "project"),
    [entities, entity],
  );
  // The usual direction: Global items go to a project, project items go Global.
  const { scope, setScope, project, setProject, target, valid } = useTarget(
    entity.scope === "user" ? { scope: "project", project: projects[0]?.key ?? null } : { scope: "user", project: null },
    projects,
  );
  const [newName, setNewName] = useState("");
  const [replaceId, setReplaceId] = useState<string | null>(null);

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
  const existing = badName === null ? findCopyClash(entities, entity, newName, target, projectPath) : null;
  // The agreement to replace is for one item. Change the name or the place, and it has to be given again.
  const replace = existing !== null && replaceId === existing.id;
  const canSubmit = valid && badName === null && (existing === null || replace);

  function submit() {
    if (!canSubmit) {
      return;
    }
    onSubmit(`Copy ${one}`, entity.name, {
      change: "copy-item",
      entityId: entity.id,
      targetScope: scope,
      targetProject: target.project,
      newName: !isHook && newName.trim() ? newName.trim() : null,
      overwrite: existing !== null,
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
        <ScopePicker
          label="Copy to"
          scope={scope}
          onScope={setScope}
          project={project}
          onProject={setProject}
          projects={projects}
          allowProjectLocal={isMcp || isHook}
          paths={isMcp ? MCP_PATHS : isHook ? SETTINGS_PATHS : undefined}
        />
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
