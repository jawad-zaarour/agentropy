// What can be done with an item, and what can be added to a place. One list,
// used by table rows, the detail pane and map nodes, so they never disagree.

import { Compass, Copy, FolderOpen, List, LocateFixed, Pencil, Plus, Power, PowerOff, SquareTerminal, Trash2, Waypoints } from "lucide-react";
import type { Workbench } from "../../app/workbench";
import type { MenuItem } from "../../components/ui/ContextMenu";
import type { Entity, Kind } from "../../lib/api";
import { KIND_LABEL, KIND_ONE } from "../../lib/format";
import { CREATE_KINDS, type CreateKind, type CreateTarget, isEditableMcp, KIND_META } from "../../lib/kinds";
import { revealLabel } from "../../lib/platform";
import { isOpenNow } from "../../lib/sessions";
import { keepersOf, type Tool, toolWord, whyNot } from "../../lib/tools";

interface ActionOptions {
  /** The screen the actions are shown on: it decides which "show in" link is offered. */
  place: "list" | "map";
  /** On the map: put this item at the centre. Absent when it already is. */
  onFocusMap?: () => void;
}

/** The command a session is resumed with, as the scan found it; null for anything that cannot be resumed. */
export function resumeCommandOf(entity: Entity): string | null {
  const command = entity.attrs.resumeCommand;
  return entity.kind === "session" && typeof command === "string" && command !== "" ? command : null;
}

/** The actions for one item, most used first, removal last. */
export function entityActions(entity: Entity, bench: Workbench, { place, onFocusMap }: ActionOptions): MenuItem[] {
  const meta = KIND_META[entity.kind];
  const items: MenuItem[] = [];
  // A session its tool can resume: the scan says with what. Going back into it comes first.
  if (resumeCommandOf(entity) !== null) {
    // Two programs writing one conversation would spoil it: an open one is not resumed again.
    const open = isOpenNow(entity);
    items.push({
      label: "Resume in terminal",
      icon: SquareTerminal,
      unavailable: open,
      hint: open ? "It is open now, in another window" : undefined,
      onSelect: () => {
        if (!open) {
          bench.resume(entity);
        }
      },
    });
  }
  items.push({ label: revealLabel(), icon: FolderOpen, onSelect: () => bench.reveal(entity.id) });

  if (isEditableMcp(entity)) {
    items.push({ label: "Edit server…", icon: Pencil, onSelect: () => bench.editMcp(entity) });
  }
  // A hook of your own: Global, a project's, or a project's local one. Not what a plugin or the organisation provides.
  if (entity.kind === "hook" && (entity.scope === "user" || entity.scope === "project" || entity.scope === "project-local")) {
    items.push({ label: "Edit hook…", icon: Pencil, onSelect: () => bench.editHook(entity) });
  }
  if (meta.copyable) {
    items.push({ label: bench.tools.length > 1 ? "Copy to a place or a tool…" : "Copy to…", icon: Copy, onSelect: () => bench.copy(entity) });
  }
  if (place === "list") {
    items.push({ label: "Show in map", icon: Waypoints, onSelect: () => bench.showInMap(entity) });
  } else {
    if (onFocusMap) {
      items.push({ label: "Focus map here", icon: LocateFixed, hint: "F", onSelect: onFocusMap });
    }
    items.push({ label: "Show in list", icon: List, onSelect: () => bench.showInList(entity) });
  }
  // Only Claude Code has a switch agentropy can turn; the other tools switch their plugins themselves.
  if (entity.kind === "plugin" && entity.provider === "claude" && entity.status !== "broken") {
    const off = entity.status === "disabled";
    items.push({
      label: off ? "Switch on…" : "Switch off…",
      icon: off ? Power : PowerOff,
      separated: true,
      onSelect: () =>
        bench.submitChange(off ? "Switch plugin on" : "Switch plugin off", entity.name, {
          change: "set-enabled",
          entityId: entity.id,
          enabled: off,
        }),
    });
  }
  if (entity.kind === "project") {
    items.push(projectRemoval(entity, bench));
  } else if (meta.remove) {
    const blocked = removalBlocked(entity, bench.tools);
    items.push({
      label: meta.remove.action,
      icon: Trash2,
      tone: "danger",
      separated: true,
      unavailable: blocked !== null,
      hint: blocked ?? (bench.editing ? "Del" : "Asks to switch editing on"),
      onSelect: () => bench.remove(entity),
    });
  }
  return items;
}

/**
 * Removing a project's records. Several tools can keep some: with the screens
 * narrowed to one tool it is that tool's records and no other's; with every
 * tool shown, the records of all that keep some, each named in the plan.
 */
function projectRemoval(project: Entity, bench: Workbench): MenuItem {
  const keepers = keepersOf(project, bench.tools);
  const ready = bench.editing ? "Del" : "Asks to switch editing on";
  const base = { icon: Trash2, tone: "danger" as const, separated: true };
  if (bench.tool !== null) {
    const keeps = keepers.some((tool) => tool.id === bench.tool?.id);
    const toolId = bench.tool.id;
    return {
      ...base,
      label: `Delete ${toolWord(bench.tool)}'s records…`,
      unavailable: !keeps,
      hint: keeps ? ready : `${toolWord(bench.tool)} keeps no records of it`,
      onSelect: () => bench.remove(project, toolId),
    };
  }
  if (keepers.length === 1) {
    const [only] = keepers;
    return { ...base, label: `Delete ${toolWord(only)}'s records…`, hint: ready, onSelect: () => bench.remove(project, only.id) };
  }
  return {
    ...base,
    label: keepers.length === 0 ? "Delete records…" : `Delete the records of ${keepers.length} tools…`,
    unavailable: keepers.length === 0,
    hint: keepers.length === 0 ? "No tool keeps records of it" : ready,
    onSelect: () => bench.remove(project),
  };
}

/**
 * Why an item can never be removed here, or null when it can be tried. These
 * are the cases the core always refuses: offering the action for them would
 * only lead to a refusal.
 */
export function removalBlocked(entity: Entity, tools: Tool[] = []): string | null {
  if (entity.scope === "plugin") {
    return "Comes with a plugin";
  }
  if (entity.scope === "builtin" && entity.provider !== "claude") {
    return "Comes with the tool";
  }
  if (entity.scope === "managed" || entity.scope === "builtin") {
    return "Set by your organisation";
  }
  // What a tool does not let agentropy remove at all, such as the sessions of the tools that keep an index of them.
  const owner = tools.find((tool) => tool.id === entity.provider);
  if (owner && whyNot(owner, entity.kind, "delete") !== null) {
    return `Removed in ${owner.name} itself`;
  }
  if (entity.attrs.syncedFromAccount === true) {
    return "Synced from your account";
  }
  if (entity.kind === "plugin" && entity.attrs.installScope === "managed") {
    return "Installed by your organisation";
  }
  if (entity.kind === "mcp-server" && entity.source.path.endsWith("claude_desktop_config.json")) {
    return "Belongs to the desktop app";
  }
  return null;
}

/** Where items added "here" go, for an item or a place on the map. Null when nothing can be added there. */
export function targetOf(entity: Entity): CreateTarget | null {
  if (entity.kind === "project" && entity.project !== null && entity.attrs.folderExists !== false) {
    return { scope: "project", project: entity.project };
  }
  return null;
}

/**
 * The ways to add something to a target. With `only`, just the ways to add
 * that one kind (for a group such as a project's skills).
 */
export function addActions(target: CreateTarget, bench: Workbench, only?: Kind): MenuItem[] {
  const kinds: CreateKind[] = only ? CREATE_KINDS.filter((kind) => kind === only) : CREATE_KINDS;
  const items: MenuItem[] = kinds.map((kind) => ({
    label: `${KIND_META[kind].create}…`,
    icon: only ? Plus : KIND_META[kind].icon,
    onSelect: () => bench.create(kind, target),
  }));
  const catalogs = kinds.flatMap((kind) => {
    const catalog = KIND_META[kind].catalog;
    return catalog ? [{ kind, catalog }] : [];
  });
  if (only) {
    for (const { kind, catalog } of catalogs) {
      items.push({
        label: `Install a ${KIND_ONE[kind]} from the catalog…`,
        icon: Compass,
        onSelect: () => bench.discover(catalog, target),
      });
    }
  } else if (catalogs.length > 0) {
    items.push({
      label: "Install from the catalog…",
      icon: Compass,
      separated: true,
      onSelect: () => bench.discover(catalogs[0].catalog, target),
    });
  }
  return items;
}

/** The label of the button that opens `addActions` for one kind, e.g. "Add to skills". */
export function addLabel(kind: Kind): string {
  return `Add to ${KIND_LABEL[kind].toLowerCase()}`;
}
