import { useCallback } from "react";
import { type Entity, planDelete, type Receipt } from "../../lib/api";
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

/** What the dialog says, by the kind of item being deleted. */
export function deleteWording(entity: Entity): Wording {
  const planning = "WORKING OUT WHAT WILL BE MOVED. NOTHING IS CHANGED YET.";
  if (entity.kind === "session") {
    return { title: "Delete session", planning, working: "MOVING TO THE TRASH", confirm: "DELETE SESSION" };
  }
  if (entity.kind === "skill") {
    return { title: "Delete skill", planning, working: "MOVING TO THE TRASH", confirm: "DELETE SKILL" };
  }
  if (entity.kind === "agent") {
    return { title: "Delete subagent", planning, working: "MOVING TO THE TRASH", confirm: "DELETE AGENT" };
  }
  if (entity.kind === "memory") {
    return { title: "Delete memory file", planning, working: "MOVING TO THE TRASH", confirm: "DELETE FILE" };
  }
  if (entity.kind === "hook") {
    return {
      title: "Remove hook",
      planning: "WORKING OUT WHAT SETTINGS WILL CHANGE. NOTHING IS CHANGED YET.",
      working: "BACKING UP SETTINGS TO TRASH, THEN REMOVING HOOK",
      confirm: "REMOVE HOOK",
    };
  }
  if (entity.kind === "mcp-server") {
    return {
      title: "Remove MCP server",
      planning: "WORKING OUT HOW CLAUDE CODE REMOVES THIS SERVER. NOTHING IS CHANGED YET.",
      working: "KEEPING A COPY, THEN ASKING CLAUDE CODE TO REMOVE IT",
      confirm: "REMOVE SERVER",
    };
  }
  return {
    title: "Delete project records",
    planning: "ASKING CLAUDE CODE WHAT IT WOULD REMOVE. NOTHING IS CHANGED YET.",
    working: "COPYING TO THE TRASH, THEN REMOVING",
    confirm: "DELETE RECORDS",
  };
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
