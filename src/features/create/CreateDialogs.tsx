import type { CatalogKind, Entity } from "../../lib/api";
import type { CreateKind, CreateTarget } from "../../lib/kinds";
import { AgentModal } from "./AgentModal";
import { CopyModal } from "./CopyModal";
import { HookModal } from "./HookModal";
import { McpModal } from "./McpModal";
import type { SubmitChange } from "./parts";
import { RuleModal } from "./RuleModal";
import { SkillModal } from "./SkillModal";

/** The dialog that is open, if any: creating one kind of item, editing a server or a hook, or copying an item. */
export type DialogRequest =
  | { type: "create"; kind: CreateKind; target?: CreateTarget }
  | { type: "edit-mcp"; entity: Entity }
  | { type: "edit-hook"; entity: Entity }
  | { type: "copy"; entity: Entity };

interface CreateDialogsProps {
  request: DialogRequest;
  entities: Entity[];
  onClose: () => void;
  onSubmit: SubmitChange;
  /** Leave the dialog for the community catalog, keeping the target it was aimed at and the tool it was for. */
  onDiscover: (kind: CatalogKind, target?: CreateTarget, toolId?: string) => void;
}

/**
 * Every dialog that drafts a change. They are loaded together, the first time
 * one is opened, so the first screen does not pay for forms it may never show.
 */
export default function CreateDialogs({ request, entities, onClose, onSubmit, onDiscover }: CreateDialogsProps) {
  if (request.type === "edit-mcp") {
    return <McpModal entities={entities} editingEntity={request.entity} onClose={onClose} onSubmit={onSubmit} />;
  }
  if (request.type === "edit-hook") {
    // The catalog is for new hooks: an edit has no use for it.
    return <HookModal entities={entities} editingEntity={request.entity} onOpenCatalog={onClose} onClose={onClose} onSubmit={onSubmit} />;
  }
  if (request.type === "copy") {
    return <CopyModal entity={request.entity} entities={entities} onClose={onClose} onSubmit={onSubmit} />;
  }
  const { kind, target } = request;
  const common = { entities, target, onClose, onSubmit };
  switch (kind) {
    case "skill":
      return <SkillModal {...common} onOpenCatalog={(toolId) => onDiscover("skill", target, toolId)} />;
    case "agent":
      return <AgentModal {...common} onOpenCatalog={(toolId) => onDiscover("agent", target, toolId)} />;
    case "hook":
      return <HookModal {...common} editingEntity={null} onOpenCatalog={() => onDiscover("hook", target)} />;
    case "memory":
      return <RuleModal {...common} />;
    case "mcp-server":
      return <McpModal {...common} editingEntity={null} />;
  }
}
