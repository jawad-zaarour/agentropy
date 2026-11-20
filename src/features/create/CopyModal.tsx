import { useMemo, useState } from "react";
import { ActionButton, Dialog } from "../../components/ui/Dialog";
import type { Change, Entity, Scope } from "../../lib/api";
import { KIND_TAG } from "../../lib/format";
import { extractProjects } from "./builders";
import { ScopePicker } from "./ScopePicker";

interface CopyModalProps {
  entity: Entity;
  entities: Entity[];
  onClose: () => void;
  onSubmit: (title: string, subject: string, change: Change) => void;
}

/**
 * Copy a Skill, MCP Server, Agent, or Rule from its current scope/project
 * to another Project or to Global (User) scope.
 */
export function CopyModal({ entity, entities, onClose, onSubmit }: CopyModalProps) {
  const projects = useMemo(
    () => extractProjects(entities).filter((p) => p.key !== entity.project || entity.scope !== "project"),
    [entities, entity],
  );
  const [scope, setScope] = useState<Scope>(entity.scope === "user" ? "project" : "user");
  const [project, setProject] = useState<string>(projects[0]?.key ?? "");
  const [newName, setNewName] = useState("");
  const [overwrite, setOverwrite] = useState(false);

  const isMcp = entity.kind === "mcp-server";
  const isHook = entity.kind === "hook";
  const canSubmit = scope === "user" || project !== "";

  function handleSubmit() {
    if (!canSubmit) {
      return;
    }
    onSubmit(`Copy ${KIND_TAG[entity.kind].toLowerCase()}`, entity.name, {
      change: "copy-item",
      entityId: entity.id,
      targetScope: scope,
      targetProject: scope === "user" ? null : project,
      newName: !isHook && newName.trim() ? newName.trim() : null,
      overwrite,
    });
  }

  return (
    <Dialog title={`Copy ${KIND_TAG[entity.kind]}: ${entity.name}`} onClose={onClose}>
      <div className="space-y-3 text-xs">
        <p className="font-sans text-sm text-dim">
          Copy <strong className="font-mono text-fg">{entity.name}</strong> from{" "}
          <span className="font-mono text-fg">{entity.source.path}</span> to another scope or project.
          {isMcp && " Secret env vars and headers are copied safely inside the core without being shown."}
        </p>

        <ScopePicker
          scope={scope}
          onScope={setScope}
          project={project}
          onProject={setProject}
          projects={projects}
          allowProjectLocal={isMcp || isHook}
          labels={
            isMcp
              ? {
                  user: "ALL PROJECTS (USER ~/.claude.json)",
                  project: "TARGET PROJECT (SHARED .mcp.json)",
                  projectLocal: "TARGET PROJECT (LOCAL PRIVATE)",
                }
              : isHook
                ? {
                    user: "ALL PROJECTS (~/.claude/settings.json)",
                    project: "PROJECT SHARED (.claude/settings.json)",
                    projectLocal: "PROJECT LOCAL (.claude/settings.local.json)",
                  }
                : undefined
          }
        />

        {!isHook && (
          <>
            <label className="block">
              <span className="mb-1 block text-dim">
                NEW NAME AT DESTINATION (OPTIONAL — LEAVE BLANK TO KEEP "{entity.name}")
              </span>
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={entity.name}
                spellCheck={false}
                className="w-full border border-line bg-raised px-2 py-1 text-sm text-fg"
              />
            </label>

            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
              <span>Overwrite if an item with that name already exists at destination (backs up to Trash)</span>
            </label>
          </>
        )}

        <div className="flex justify-end gap-3 pt-2">
          <ActionButton onClick={onClose}>CANCEL</ActionButton>
          <ActionButton disabled={!canSubmit} onClick={handleSubmit}>
            REVIEW &amp; COPY
          </ActionButton>
        </div>
      </div>
    </Dialog>
  );
}
