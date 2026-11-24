import { useCallback } from "react";
import { type Entity, type Kind, planDelete, type Receipt } from "../../lib/api";
import { PlanDialog } from "./PlanDialog";

interface DeleteDialogProps {
  entity: Entity;
  /** For a project: the tool whose records to remove. Left out: every tool's. */
  provider?: string;
  onClose: () => void;
  onDone: (entity: Entity, receipt: Receipt) => void;
}

interface Wording {
  title: string;
  planning: string;
  working: string;
  confirm: string;
}

const PLANNING = "Working out what will be moved. Nothing is changed yet.";
const TO_TRASH = "Moving to the trash…";

const WORDING: Partial<Record<Kind, Wording>> = {
  session: { title: "Delete session", planning: PLANNING, working: TO_TRASH, confirm: "Delete session" },
  skill: { title: "Delete skill", planning: PLANNING, working: TO_TRASH, confirm: "Delete skill" },
  agent: { title: "Delete subagent", planning: PLANNING, working: TO_TRASH, confirm: "Delete subagent" },
  command: { title: "Delete command", planning: PLANNING, working: TO_TRASH, confirm: "Delete command" },
  memory: { title: "Delete memory file", planning: PLANNING, working: TO_TRASH, confirm: "Delete file" },
  hook: {
    title: "Remove hook",
    planning: "Working out what changes in the settings file. Nothing is changed yet.",
    working: "Backing up the settings file, then removing the hook…",
    confirm: "Remove hook",
  },
  "mcp-server": {
    title: "Remove MCP server",
    planning: "Working out how Claude Code removes this server. Nothing is changed yet.",
    working: "Keeping a copy, then asking Claude Code to remove it…",
    confirm: "Remove server",
  },
  plugin: {
    title: "Uninstall plugin",
    planning: "Working out how Claude Code uninstalls this plugin. Nothing is changed yet.",
    working: "Asking Claude Code to uninstall it…",
    confirm: "Uninstall plugin",
  },
};

const PROJECT_WORDING: Wording = {
  title: "Delete project records",
  planning: "Working out what the tools keep of this project. Nothing is changed yet.",
  working: "Copying to the trash, then removing…",
  confirm: "Delete records",
};

/** A server of a tool other than Claude Code is an entry of a settings file, removed like a hook. */
const SERVER_IN_FILE: Wording = {
  title: "Remove MCP server",
  planning: "Working out what changes in the settings file. Nothing is changed yet.",
  working: "Backing up the settings file, then removing the server…",
  confirm: "Remove server",
};

/** What the dialog says, by the kind of item being deleted and the tool it belongs to. */
export function deleteWording(entity: Entity): Wording {
  if (entity.kind === "mcp-server" && entity.provider !== "claude") {
    return SERVER_IN_FILE;
  }
  return WORDING[entity.kind] ?? PROJECT_WORDING;
}

/**
 * Shows exactly what a delete will do, then does it only on an explicit
 * confirmation. Opening the dialog changes nothing: the plan is a dry run.
 */
export function DeleteDialog({ entity, provider, onClose, onDone }: DeleteDialogProps) {
  const wording = deleteWording(entity);
  const runPlan = useCallback(() => planDelete(entity.id, provider ?? null), [entity.id, provider]);
  // A plugin is known by the id Claude Code lists it under, not by the folder it is kept in.
  const pluginId = entity.kind === "plugin" && typeof entity.attrs.pluginId === "string" ? entity.attrs.pluginId : null;

  return (
    <PlanDialog
      title={wording.title}
      subject={entity.name}
      subtitle={pluginId ?? entity.source.path}
      planningMessage={wording.planning}
      workingMessage={wording.working}
      confirmLabel={wording.confirm}
      tone="danger"
      plan={runPlan}
      onClose={onClose}
      onDone={(receipt) => onDone(entity, receipt)}
    />
  );
}
