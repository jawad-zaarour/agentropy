import { useCallback } from "react";
import { type Entity, type Kind, planDelete, type Receipt } from "../../lib/api";
import { PlanDialog } from "./PlanDialog";

interface DeleteDialogProps {
  entity: Entity;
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
};

const PROJECT_WORDING: Wording = {
  title: "Delete project records",
  planning: "Asking Claude Code what it would remove. Nothing is changed yet.",
  working: "Copying to the trash, then removing…",
  confirm: "Delete records",
};

/** What the dialog says, by the kind of item being deleted. */
export function deleteWording(entity: Entity): Wording {
  return WORDING[entity.kind] ?? PROJECT_WORDING;
}

/**
 * Shows exactly what a delete will do, then does it only on an explicit
 * confirmation. Opening the dialog changes nothing: the plan is a dry run.
 */
export function DeleteDialog({ entity, onClose, onDone }: DeleteDialogProps) {
  const wording = deleteWording(entity);
  const runPlan = useCallback(() => planDelete(entity.id), [entity.id]);

  return (
    <PlanDialog
      title={wording.title}
      subject={entity.name}
      subtitle={entity.source.path}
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
