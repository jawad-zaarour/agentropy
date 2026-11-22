// The map: a tree you open step by step, built over the inventory's graph.
//
// The data is mostly a tree (machine -> project -> sessions, memory, skills)
// with a few cross-links (a session *uses* a skill; a plugin *provides* one).
// Drawing every link at once gives a hairball, so the map shows one branch at
// a time and turns each cross-link into a node that points at the item. From
// that item you can walk the link the other way ("used in sessions").
//
// This file is pure: no React, no DOM. The diagram draws what `visibleTree`
// returns.

import type { Entity, Inventory, Kind, Scope } from "../../lib/api";
import { formatBytes, formatCount, KIND_LABEL, KIND_ONE, KIND_TAG, plural, surfaceLabel } from "../../lib/format";
import { type CreateTarget, GLOBAL_TARGET, isCreateKind, KIND_META } from "../../lib/kinds";
import { USAGE_KINDS, type Usage, type UseList, usedEntries } from "../../lib/usage";

/** How a node is drawn. The shape carries meaning, not only the colour. */
export type NodeType =
  | "root" // this machine, or the item the map is focused on
  | "section" // a top-level branch: every project / plugins / projects
  | "group" // a set of items of one kind
  | "entity" // an item, in the place where it lives
  | "ref" // a link to an item that lives elsewhere in the map
  | "ghost" // something a session used that has no local file
  | "more" // "+N more" at the end of a long group
  | "note"; // a remark, not an item

export type { UseList };

/**
 * Which skills, subagents, MCP servers and plugins are drawn: all of them,
 * those a transcript shows being used, or those with no recorded use. Older
 * transcripts carry no marks, so "no recorded use" is not "never used".
 */
export type UsageLens = "all" | "used" | "unrecorded";

type Owner =
  | { where: "global" }
  | { where: "other" }
  | { where: "project"; key: string }
  | { where: "plugin"; id: string };

type Spec =
  | { t: "root" }
  | { t: "global" }
  | { t: "plugins" }
  | { t: "projects" }
  | { t: "other" }
  | { t: "group"; owner: Owner; kind: Kind }
  /** `withOwner`: also show the project the item lives in (for links and a focused item). */
  | { t: "entity"; id: string; withOwner: boolean }
  | { t: "uses"; session: string; list: UseList }
  | { t: "used-in"; id: string }
  /** `project`: the key of the project whose inherited items these are. */
  | { t: "inherited"; project: string }
  | { t: "leaf" };

export interface MapNode {
  /** Unique within the map: the path from the root. */
  id: string;
  type: NodeType;
  label: string;
  /** The short word shown in brackets, e.g. SKILL. */
  tag: string | null;
  scope: Scope | null;
  /** Small trailing text: a count, a size. */
  note: string | null;
  /** How much sessions used the item, on an item drawn where it lives, when transcripts record its use. */
  usage: Usage | null;
  /** The item this node stands for (types `entity`, `ref`, and a focused `root`). */
  entityId: string | null;
  /** For a group of items: the list screen that shows them. */
  listKind: Kind | null;
  /** The kind whose icon the node carries. */
  kind: Kind | null;
  /** Where "add here" puts a new item, when something can be added at this node. */
  addTarget: CreateTarget | null;
  /** For a group: the one kind that can be added to it. Null means any kind. */
  addKind: Kind | null;
  expandable: boolean;
  /** Plain-language explanation shown when the node is selected. */
  help: string | null;
  spec: Spec;
}

interface Use {
  target: Entity | null;
  name: string;
  count: number;
  builtIn: boolean;
}

export interface MapIndex {
  inventory: Inventory;
  byId: Map<string, Entity>;
  projects: Entity[];
  projectByKey: Map<string, Entity>;
  plugins: Entity[];
  /** Items that apply in every project: user and managed scope, no project. */
  global: Entity[];
  /** Project key -> the items that belong to it. */
  byProject: Map<string, Entity[]>;
  /** Plugin item id -> what it provides. */
  provided: Map<string, Entity[]>;
  /** Item id -> the plugin item that provides it. */
  providedBy: Map<string, Entity>;
  /** Items that fit nowhere above. Listed so that nothing found is left off the map. */
  other: Entity[];
  /** Item id -> the sessions that used it, most uses first. */
  usedIn: Map<string, { session: Entity; count: number }[]>;
}

/** How many items of a group are shown before "+N more". */
export const GROUP_LIMIT = 12;
const MORE_STEP = 24;

/** Kinds grouped under a project, in reading order. */
const PROJECT_KINDS: Kind[] = ["session", "memory", "skill", "command", "agent", "hook", "mcp-server", "setting"];
/** Kinds grouped under "every project" and "not placed". */
const LOOSE_KINDS: Kind[] = ["memory", "skill", "command", "agent", "hook", "mcp-server", "setting", "session"];
/** Kinds a plugin can provide. */
const PLUGIN_KINDS: Kind[] = ["skill", "command", "agent", "hook", "mcp-server"];

const USE_LISTS: { list: UseList; label: string; kind: Kind }[] = [
  { list: "usedSkills", label: "Skills used", kind: "skill" },
  { list: "usedMcpServers", label: "MCP servers used", kind: "mcp-server" },
  { list: "usedAgents", label: "Subagents used", kind: "agent" },
  { list: "usedPlugins", label: "Plugins used", kind: "plugin" },
];

const HELP = {
  machine:
    "Everything agentropy found on this machine for Claude Code and the Claude desktop app. Open a branch to see what it holds.",
  global: "Items in your user folder (~/.claude). Claude Code loads them in every project.",
  plugins: "Installed plugins. What a plugin provides is loaded in every project, next to your own Global items.",
  projects:
    "Folders where you have used Claude Code. Each has its own sessions, and can add its own memory, skills and MCP servers on top of the Global ones.",
  other: "Items agentropy found but could not tie to a project or a plugin.",
  uses: "What this session used, read from its transcript. Not on this machine means there is no file for it here, for example a claude.ai connector or a built-in subagent.",
  usedIn: "Sessions whose transcripts show this item being used.",
  alsoApplies:
    "A project never stands alone: your Global items and installed plugins are loaded in it too. They are listed once, under Global and Plugins.",
  ghost:
    "A session used this, but there is no file for it on this machine. It may be a claude.ai connector, something built into Claude Code, or an item that was removed since.",
  link: "This is a link. The item itself is listed once, in the place where it lives.",
  more: "Only the first items are drawn. Open this to draw more of them.",
};

/**
 * What a session used from one list, most used first. Two names for the same
 * item (`docs` and `plugin:docs`) are counted together.
 */
function usesOf(index: MapIndex, session: Entity, list: UseList): Use[] {
  const merged = new Map<string, Use>();
  for (const use of usedEntries(session, list)) {
    const target = use.id === null ? null : (index.byId.get(use.id) ?? null);
    const key = target ? `id:${target.id}` : `name:${use.name}`;
    const known = merged.get(key);
    if (known) {
      known.count += use.count;
    } else {
      merged.set(key, { target, name: use.name, count: use.count, builtIn: use.builtIn });
    }
  }
  return [...merged.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function byName(a: Entity, b: Entity): number {
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }) || (a.id < b.id ? -1 : 1);
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) {
    list.push(value);
  } else {
    map.set(key, [value]);
  }
}

export function buildIndex(inventory: Inventory): MapIndex {
  const byId = new Map(inventory.entities.map((entity) => [entity.id, entity]));
  const provided = new Map<string, Entity[]>();
  const providedBy = new Map<string, Entity>();
  for (const edge of inventory.edges) {
    if (edge.rel !== "provides") {
      continue;
    }
    const plugin = byId.get(edge.from);
    const item = byId.get(edge.to);
    if (plugin && item && !providedBy.has(item.id)) {
      push(provided, plugin.id, item);
      providedBy.set(item.id, plugin);
    }
  }

  const projects = inventory.entities.filter((entity) => entity.kind === "project").sort(byName);
  const projectByKey = new Map<string, Entity>();
  for (const project of projects) {
    if (project.project !== null) {
      projectByKey.set(project.project, project);
    }
  }

  const byProject = new Map<string, Entity[]>();
  const global: Entity[] = [];
  const other: Entity[] = [];
  const usedIn = new Map<string, { session: Entity; count: number }[]>();
  for (const entity of inventory.entities) {
    if (entity.kind === "project" || entity.kind === "plugin") {
      continue;
    }
    if (providedBy.has(entity.id)) {
      // Listed under its plugin.
    } else if (entity.project !== null && projectByKey.has(entity.project)) {
      push(byProject, entity.project, entity);
    } else if (entity.project === null && (entity.scope === "user" || entity.scope === "managed")) {
      global.push(entity);
    } else {
      other.push(entity);
    }
    if (entity.kind === "session") {
      const counts = new Map<string, number>();
      for (const { list } of USE_LISTS) {
        for (const use of usedEntries(entity, list)) {
          if (use.id !== null && byId.has(use.id)) {
            counts.set(use.id, (counts.get(use.id) ?? 0) + use.count);
          }
        }
      }
      for (const [id, count] of counts) {
        push(usedIn, id, { session: entity, count });
      }
    }
  }
  for (const sessions of usedIn.values()) {
    sessions.sort((a, b) => b.count - a.count || byName(a.session, b.session));
  }

  return {
    inventory,
    byId,
    projects,
    projectByKey,
    plugins: inventory.entities.filter((entity) => entity.kind === "plugin").sort(byName),
    global,
    byProject,
    provided,
    providedBy,
    other,
    usedIn,
  };
}

function node(partial: Partial<MapNode> & Pick<MapNode, "id" | "type" | "label" | "spec">): MapNode {
  return {
    tag: null,
    scope: null,
    note: null,
    usage: null,
    entityId: null,
    listKind: null,
    kind: null,
    addTarget: null,
    addKind: null,
    expandable: false,
    help: null,
    ...partial,
  };
}

function ownedBy(index: MapIndex, owner: Owner): Entity[] {
  switch (owner.where) {
    case "global":
      return index.global;
    case "other":
      return index.other;
    case "project":
      return index.byProject.get(owner.key) ?? [];
    case "plugin":
      return index.provided.get(owner.id) ?? [];
  }
}

/** The project an item lives in, when the map should say so. */
function ownerProject(index: MapIndex, entity: Entity): Entity | null {
  if (entity.kind === "project" || entity.project === null) {
    return null;
  }
  return index.projectByKey.get(entity.project) ?? null;
}

/** How much sessions used an item, or null when no transcript records a use. */
export function usageOf(index: MapIndex, entityId: string): Usage | null {
  const sessions = index.usedIn.get(entityId);
  if (!sessions || sessions.length === 0) {
    return null;
  }
  return { sessions: sessions.length, uses: sessions.reduce((sum, entry) => sum + entry.count, 0) };
}

/** Whether one item fits the lens. Kinds whose use is not recorded always do. */
function itemPasses(index: MapIndex, entity: Entity, lens: UsageLens): boolean {
  if (lens === "all" || !USAGE_KINDS.has(entity.kind)) {
    return true;
  }
  return index.usedIn.has(entity.id) === (lens === "used");
}

/**
 * A plugin stays when it fits the lens itself, or when it provides an item
 * that does: otherwise that item could not be reached.
 */
function pluginPasses(index: MapIndex, plugin: Entity, lens: UsageLens): boolean {
  return (
    itemPasses(index, plugin, lens) ||
    (index.provided.get(plugin.id) ?? []).some((item) => USAGE_KINDS.has(item.kind) && itemPasses(index, item, lens))
  );
}

/** Whether the lens leaves this item in the list it is drawn in. */
function fitsLens(index: MapIndex, entity: Entity, lens: UsageLens): boolean {
  return entity.kind === "plugin" ? pluginPasses(index, entity, lens) : itemPasses(index, entity, lens);
}

/** Whether an item has a place on the map under this lens: it fits, and so does the plugin it comes with. */
export function passesLens(index: MapIndex, entity: Entity, lens: UsageLens): boolean {
  if (lens === "all") {
    return true;
  }
  const plugin = index.providedBy.get(entity.id);
  return fitsLens(index, entity, lens) && (plugin === undefined || pluginPasses(index, plugin, lens));
}

/** Of the items whose use is recorded, how many the lens leaves on the map, and how many there are. */
export function usageTally(index: MapIndex, lens: UsageLens): { shown: number; total: number } {
  let shown = 0;
  let total = 0;
  for (const entity of index.inventory.entities) {
    if (USAGE_KINDS.has(entity.kind)) {
      total += 1;
      if (passesLens(index, entity, lens)) {
        shown += 1;
      }
    }
  }
  return { shown, total };
}

/** A count under a lens: `3 of 9` when the lens narrows this kind of item, the plain count otherwise. */
function lensCount(shown: number, total: number, narrowed: boolean): string {
  return narrowed ? `${formatCount(shown)} of ${formatCount(total)}` : formatCount(total);
}

/**
 * The usual explanation, followed by what the lens leaves out here. `only`
 * finishes the sentence, given the words for what the lens keeps.
 */
function lensHelp(help: string, lens: UsageLens, shown: number, total: number, only: (kept: string) => string): string {
  const caveat = lens === "unrecorded" ? " Older transcripts carry no marks, so this is not the same as never used." : "";
  const kept = lens === "used" ? "recorded use" : "no recorded use";
  return `${help} Showing ${formatCount(shown)} of ${formatCount(total)}: ${only(kept)}.${caveat}`;
}

function entityHasChildren(index: MapIndex, entity: Entity, withOwner: boolean): boolean {
  if (entity.kind === "project") {
    return true;
  }
  if (withOwner && ownerProject(index, entity) !== null) {
    return true;
  }
  if (entity.kind === "session") {
    return USE_LISTS.some(({ list }) => usedEntries(entity, list).length > 0);
  }
  if (entity.kind === "plugin" && (index.provided.get(entity.id)?.length ?? 0) > 0) {
    return true;
  }
  return index.usedIn.has(entity.id) || index.providedBy.has(entity.id);
}

function entityNote(entity: Entity): string | null {
  if (entity.kind === "project") {
    const sessions = typeof entity.attrs.sessions === "number" ? entity.attrs.sessions : 0;
    return plural(sessions, "session");
  }
  if (entity.kind === "session" || entity.kind === "plugin") {
    return formatBytes(entity.sizeBytes);
  }
  return null;
}

/** Where new items go when they are added to a project. Null for anything else, and for a project whose folder is gone. */
function projectTarget(entity: Entity): CreateTarget | null {
  if (entity.kind !== "project" || entity.project === null || entity.attrs.folderExists === false) {
    return null;
  }
  return { scope: "project", project: entity.project };
}

/** Where new items go when they are added to an owner's group. */
function ownerTarget(index: MapIndex, owner: Owner): CreateTarget | null {
  if (owner.where === "global") {
    return GLOBAL_TARGET;
  }
  if (owner.where === "project") {
    const project = index.projectByKey.get(owner.key);
    return project ? projectTarget(project) : null;
  }
  return null;
}

function entityNode(index: MapIndex, parentId: string, entity: Entity, type: "entity" | "ref", note?: string): MapNode {
  const withOwner = type === "ref";
  return node({
    id: `${parentId}/e:${entity.id}`,
    type,
    label: entity.name,
    tag: KIND_TAG[entity.kind],
    scope: entity.scope,
    note: note ?? entityNote(entity),
    // A link's note says why it is there; an item's own use is written where the item lives.
    usage: type === "entity" && USAGE_KINDS.has(entity.kind) ? usageOf(index, entity.id) : null,
    entityId: entity.id,
    kind: entity.kind,
    // Things are added where an item lives, not through a link to it.
    addTarget: type === "entity" ? projectTarget(entity) : null,
    expandable: entityHasChildren(index, entity, withOwner),
    help: type === "ref" ? `${HELP.link} ${KIND_META[entity.kind].help}` : KIND_META[entity.kind].help,
    spec: { t: "entity", id: entity.id, withOwner },
  });
}

function groupNode(index: MapIndex, parentId: string, owner: Owner, kind: Kind, lens: UsageLens): MapNode | null {
  const all = ownedBy(index, owner).filter((entity) => entity.kind === kind);
  if (all.length === 0) {
    return null;
  }
  // The group stays under a lens even when nothing in it fits: it still says how many there are.
  const narrowed = lens !== "all" && USAGE_KINDS.has(kind);
  const shown = narrowed ? all.filter((entity) => itemPasses(index, entity, lens)).length : all.length;
  return node({
    id: `${parentId}/g:${kind}`,
    type: "group",
    label: KIND_LABEL[kind],
    note: lensCount(shown, all.length, narrowed),
    listKind: kind,
    kind,
    addTarget: isCreateKind(kind) ? ownerTarget(index, owner) : null,
    addKind: kind,
    expandable: shown > 0,
    help: narrowed
      ? lensHelp(KIND_META[kind].help, lens, shown, all.length, (kept) => `only ${KIND_ONE[kind]}s with ${kept}`)
      : KIND_META[kind].help,
    spec: { t: "group", owner, kind },
  });
}

function moreNode(parentId: string, hiddenCount: number): MapNode {
  return node({
    id: `${parentId}/more`,
    type: "more",
    label: `+${formatCount(hiddenCount)} more`,
    help: HELP.more,
    spec: { t: "leaf" },
  });
}

/** The branch that lists installed plugins. Under a lens it counts the plugins that are still drawn. */
function pluginsNode(index: MapIndex, parentId: string, lens: UsageLens): MapNode {
  const narrowed = lens !== "all";
  const total = index.plugins.length;
  const shown = narrowed ? index.plugins.filter((plugin) => pluginPasses(index, plugin, lens)).length : total;
  return node({
    id: `${parentId}/plugins`,
    type: "section",
    label: "Plugins",
    tag: "Installed",
    scope: "plugin",
    note: lensCount(shown, total, narrowed),
    listKind: "plugin",
    kind: "plugin",
    expandable: shown > 0,
    // A plugin is kept for what it provides too, and the sentence says so.
    help: narrowed
      ? lensHelp(HELP.plugins, lens, shown, total, (kept) => `only plugins with ${kept}, or that provide something with ${kept}`)
      : HELP.plugins,
    spec: { t: "plugins" },
  });
}

/** What every project also loads: Global items and installed plugins, as far as the lens shows them. */
function inheritedItems(index: MapIndex, lens: UsageLens): Entity[] {
  return [...index.global, ...index.plugins].filter((entity) => fitsLens(index, entity, lens));
}

/** Whether a session of this project used the item, by the transcripts. */
function usedInProject(index: MapIndex, entityId: string, project: string): boolean {
  return (index.usedIn.get(entityId) ?? []).some(({ session }) => session.project === project);
}

/** The root of the map: this machine, or one item the user focused on. */
export function rootNode(index: MapIndex, focusId: string | null): MapNode {
  const focused = focusId === null ? undefined : index.byId.get(focusId);
  if (focused) {
    return node({
      id: `focus:${focused.id}`,
      type: "root",
      label: focused.name,
      tag: KIND_TAG[focused.kind],
      scope: focused.scope,
      note: entityNote(focused),
      usage: USAGE_KINDS.has(focused.kind) ? usageOf(index, focused.id) : null,
      entityId: focused.id,
      kind: focused.kind,
      addTarget: projectTarget(focused),
      expandable: entityHasChildren(index, focused, true),
      help: KIND_META[focused.kind].help,
      spec: { t: "entity", id: focused.id, withOwner: true },
    });
  }
  const tools = index.inventory.providers.flatMap((report) =>
    report.detection.surfaces.filter((surface) => surface.installed).map((surface) => surfaceLabel(surface.surface)),
  );
  return node({
    id: "root",
    type: "root",
    label: "This machine",
    note: tools.length > 0 ? tools.join(" + ") : null,
    expandable: true,
    help: HELP.machine,
    spec: { t: "root" },
  });
}

/**
 * The children of a node. `limit` caps a group of items; the rest hide behind
 * "+N more". `lens` leaves out skills, subagents, MCP servers and plugins by
 * their recorded use; every count it narrows reads "3 of 9".
 */
export function childrenOf(index: MapIndex, parent: MapNode, limit: number = GROUP_LIMIT, lens: UsageLens = "all"): MapNode[] {
  const spec = parent.spec;
  const present = (nodes: (MapNode | null)[]) => nodes.filter((item): item is MapNode => item !== null);
  const narrowing = lens !== "all";

  switch (spec.t) {
    case "root":
      return present([
        node({
          id: `${parent.id}/global`,
          type: "section",
          label: "Global",
          tag: "Every project",
          scope: "user",
          note: plural(index.global.length, "item"),
          addTarget: GLOBAL_TARGET,
          expandable: index.global.length > 0,
          help: HELP.global,
          spec: { t: "global" },
        }),
        index.plugins.length > 0 ? pluginsNode(index, parent.id, lens) : null,
        node({
          id: `${parent.id}/projects`,
          type: "section",
          label: "Projects",
          tag: "Folders",
          scope: "project",
          note: formatCount(index.projects.length),
          listKind: "project",
          kind: "project",
          expandable: index.projects.length > 0,
          help: HELP.projects,
          spec: { t: "projects" },
        }),
        index.other.length > 0
          ? node({
              id: `${parent.id}/other`,
              type: "section",
              label: "Not placed",
              note: plural(index.other.length, "item"),
              expandable: true,
              help: HELP.other,
              spec: { t: "other" },
            })
          : null,
      ]);

    case "global":
      return present(LOOSE_KINDS.map((kind) => groupNode(index, parent.id, { where: "global" }, kind, lens)));

    case "other":
      return present(LOOSE_KINDS.map((kind) => groupNode(index, parent.id, { where: "other" }, kind, lens)));

    case "plugins":
      return index.plugins
        .filter((plugin) => pluginPasses(index, plugin, lens))
        .map((plugin) => entityNode(index, parent.id, plugin, "entity"));

    case "projects":
      return index.projects.map((project) => entityNode(index, parent.id, project, "entity"));

    case "group": {
      const all = ownedBy(index, spec.owner).filter((entity) => entity.kind === spec.kind && itemPasses(index, entity, lens));
      const sorted =
        spec.kind === "session"
          ? all.slice().sort((a, b) => (b.modifiedMs ?? 0) - (a.modifiedMs ?? 0) || byName(a, b))
          : all.slice().sort(byName);
      const shown = sorted.slice(0, limit).map((entity) => entityNode(index, parent.id, entity, "entity"));
      if (sorted.length > limit) {
        shown.push(moreNode(parent.id, sorted.length - limit));
      }
      return shown;
    }

    case "entity": {
      const entity = index.byId.get(spec.id);
      if (!entity) {
        return [];
      }
      if (entity.kind === "project") {
        const owner: Owner = { where: "project", key: entity.project ?? "" };
        const inheritedCount = index.global.length + index.plugins.length;
        const inheritedShown = narrowing ? inheritedItems(index, lens).length : inheritedCount;
        return [
          ...present(PROJECT_KINDS.map((kind) => groupNode(index, parent.id, owner, kind, lens))),
          inheritedCount > 0
            ? node({
                id: `${parent.id}/inherited`,
                type: "group",
                label: "Inherited",
                note: lensCount(inheritedShown, inheritedCount, narrowing),
                expandable: inheritedShown > 0,
                help: narrowing
                  ? lensHelp(
                      HELP.alsoApplies,
                      lens,
                      inheritedShown,
                      inheritedCount,
                      (kept) => `of the skills, subagents, MCP servers and plugins, only those with ${kept}`,
                    )
                  : HELP.alsoApplies,
                spec: { t: "inherited", project: entity.project ?? "" },
              })
            : null,
        ].filter((item): item is MapNode => item !== null);
      }
      const children: (MapNode | null)[] = [];
      if (entity.kind === "session") {
        for (const { list, label, kind } of USE_LISTS) {
          const count = usesOf(index, entity, list).length;
          if (count > 0) {
            children.push(
              node({
                id: `${parent.id}/u:${list}`,
                type: "group",
                label,
                kind,
                note: formatCount(count),
                expandable: true,
                help: HELP.uses,
                spec: { t: "uses", session: entity.id, list },
              }),
            );
          }
        }
      }
      if (entity.kind === "plugin") {
        const owner: Owner = { where: "plugin", id: entity.id };
        children.push(...PLUGIN_KINDS.map((kind) => groupNode(index, parent.id, owner, kind, lens)));
      }
      const sessions = index.usedIn.get(entity.id) ?? [];
      if (sessions.length > 0) {
        children.push(
          node({
            id: `${parent.id}/used-in`,
            type: "group",
            label: "Used in sessions",
            kind: "session",
            note: formatCount(sessions.length),
            expandable: true,
            help: HELP.usedIn,
            spec: { t: "used-in", id: entity.id },
          }),
        );
      }
      const plugin = index.providedBy.get(entity.id);
      if (plugin) {
        children.push(entityNode(index, `${parent.id}/from`, plugin, "ref", "provides this"));
      }
      const project = spec.withOwner ? ownerProject(index, entity) : null;
      if (project) {
        children.push(entityNode(index, `${parent.id}/in`, project, "ref", "lives here"));
      }
      return present(children);
    }

    case "uses": {
      const session = index.byId.get(spec.session);
      if (!session) {
        return [];
      }
      const used = USE_LISTS.find((entry) => entry.list === spec.list)?.kind ?? null;
      return usesOf(index, session, spec.list).map((use) => {
        if (use.target) {
          return entityNode(index, parent.id, use.target, "ref", `×${formatCount(use.count)}`);
        }
        return node({
          id: `${parent.id}/ghost:${use.name}`,
          type: "ghost",
          label: use.name,
          tag: used ? KIND_TAG[used] : null,
          kind: used,
          note: use.builtIn ? "built in" : "not on this machine",
          help: HELP.ghost,
          spec: { t: "leaf" },
        });
      });
    }

    case "used-in": {
      const all = index.usedIn.get(spec.id) ?? [];
      const shown = all
        .slice(0, limit)
        .map(({ session, count }) => entityNode(index, parent.id, session, "ref", `×${formatCount(count)}`));
      if (all.length > limit) {
        shown.push(moreNode(parent.id, all.length - limit));
      }
      return shown;
    }

    case "inherited": {
      const all = inheritedItems(index, lens).sort(byName);
      // A link says whether this project's own sessions used the item, not only that it is loaded here.
      const shown = all
        .slice(0, limit)
        .map((entity) => entityNode(index, parent.id, entity, "ref", usedInProject(index, entity.id, spec.project) ? "used here" : "applies here"));
      if (all.length > limit) {
        shown.push(moreNode(parent.id, all.length - limit));
      }
      return shown;
    }

    case "leaf":
      return [];
  }
}

export interface VisibleNode {
  node: MapNode;
  depth: number;
  parentId: string | null;
  /** Ids of the children that are showing (empty when collapsed). */
  childIds: string[];
  expanded: boolean;
  /** 1-based position among its siblings, and how many siblings there are. */
  position: number;
  setSize: number;
}

/** The nodes that are showing, parents before children. */
export function visibleTree(
  index: MapIndex,
  root: MapNode,
  expanded: ReadonlySet<string>,
  limits: ReadonlyMap<string, number>,
  lens: UsageLens = "all",
): VisibleNode[] {
  const out: VisibleNode[] = [];
  function visit(current: MapNode, depth: number, parentId: string | null, position: number, setSize: number) {
    const open = current.expandable && expanded.has(current.id);
    const children = open ? childrenOf(index, current, limits.get(current.id) ?? GROUP_LIMIT, lens) : [];
    out.push({
      node: current,
      depth,
      parentId,
      childIds: children.map((child) => child.id),
      expanded: open,
      position,
      setSize,
    });
    children.forEach((child, i) => visit(child, depth + 1, current.id, i + 1, children.length));
  }
  visit(root, 0, null, 1, 1);
  return out;
}

/** The limit for a group after "show more" was chosen on it. */
export function nextLimit(current: number | undefined): number {
  return (current ?? GROUP_LIMIT) + MORE_STEP;
}

/** The nodes that are open when the map is first shown for a root. */
export function initialExpanded(root: MapNode): Set<string> {
  const open = new Set<string>([root.id]);
  if (root.spec.t === "root") {
    open.add(`${root.id}/projects`);
  }
  return open;
}

/**
 * The closest node above `id` that is showing, for when `id` itself is not: a
 * lens or a closed branch took it away. Ids are paths, so the id of a node
 * above is the start of it.
 */
export function nearestShowing(visible: VisibleNode[], id: string): string | null {
  let best: string | null = null;
  for (const { node: candidate } of visible) {
    if (id.startsWith(`${candidate.id}/`) && (best === null || candidate.id.length > best.length)) {
      best = candidate.id;
    }
  }
  return best;
}

/** The chain of nodes from the root down to `id`, root first. */
export function pathTo(visible: VisibleNode[], id: string): VisibleNode[] {
  const byId = new Map(visible.map((item) => [item.node.id, item]));
  const path: VisibleNode[] = [];
  let current = byId.get(id);
  while (current) {
    path.unshift(current);
    current = current.parentId === null ? undefined : byId.get(current.parentId);
  }
  return path;
}

export interface Located {
  /** The nodes to open so the target is drawn. */
  expandIds: string[];
  /** The node of the item, in the place where it lives. */
  targetId: string;
  /** The group the item is listed in. A long group draws only its first items, so it may need to draw more. */
  groupId: string | null;
}

/**
 * Where an item is drawn on the map of the whole machine: the branches to
 * open, and the id of its node. Null on a map centred on one item, where the
 * paths are different.
 */
export function locateEntity(index: MapIndex, root: MapNode, entityId: string): Located | null {
  const entity = index.byId.get(entityId);
  if (!entity || root.spec.t !== "root") {
    return null;
  }
  const base = root.id;

  const plugin = index.providedBy.get(entity.id);
  if (plugin) {
    const pluginId = `${base}/plugins/e:${plugin.id}`;
    const groupId = `${pluginId}/g:${entity.kind}`;
    return { expandIds: [base, `${base}/plugins`, pluginId, groupId], targetId: `${groupId}/e:${entity.id}`, groupId };
  }
  if (entity.kind === "plugin") {
    return { expandIds: [base, `${base}/plugins`], targetId: `${base}/plugins/e:${entity.id}`, groupId: null };
  }
  if (entity.kind === "project") {
    return { expandIds: [base, `${base}/projects`], targetId: `${base}/projects/e:${entity.id}`, groupId: null };
  }
  const project = entity.project === null ? undefined : index.projectByKey.get(entity.project);
  if (project) {
    const projectId = `${base}/projects/e:${project.id}`;
    const groupId = `${projectId}/g:${entity.kind}`;
    return { expandIds: [base, `${base}/projects`, projectId, groupId], targetId: `${groupId}/e:${entity.id}`, groupId };
  }
  const section = entity.project === null && (entity.scope === "user" || entity.scope === "managed") ? "global" : "other";
  const groupId = `${base}/${section}/g:${entity.kind}`;
  return { expandIds: [base, `${base}/${section}`, groupId], targetId: `${groupId}/e:${entity.id}`, groupId };
}

/** How well a name answers a search: an exact name first, then a name that starts with it, then one that contains it. */
function nameRank(entity: Entity, needle: string): number {
  const name = entity.name.toLowerCase();
  if (name === needle) {
    return 0;
  }
  if (name.startsWith(needle)) {
    return 1;
  }
  if (name.includes(needle)) {
    return 2;
  }
  return (entity.description ?? "").toLowerCase().includes(needle) ? 3 : 4;
}

/** Among equally good matches, things you configure come before the many sessions. */
const SEARCH_ORDER: Kind[] = ["project", "skill", "agent", "mcp-server", "command", "hook", "memory", "plugin", "setting", "session"];

/** The item a search most likely means, or null when nothing matches. */
export function findEntity(index: MapIndex, query: string): Entity | null {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return null;
  }
  const NO_MATCH = 4;
  let best: Entity | null = null;
  let bestRank = NO_MATCH;
  for (const entity of index.inventory.entities) {
    const rank = nameRank(entity, needle);
    if (rank === NO_MATCH || rank > bestRank) {
      continue;
    }
    const better =
      best === null ||
      rank < bestRank ||
      SEARCH_ORDER.indexOf(entity.kind) < SEARCH_ORDER.indexOf(best.kind) ||
      (entity.kind === best.kind && byName(entity, best) < 0);
    if (better) {
      best = entity;
      bestRank = rank;
    }
  }
  return best;
}

/** Where the item a search most likely means is drawn. */
export function findJumpTarget(index: MapIndex, root: MapNode, query: string): Located | null {
  const match = findEntity(index, query);
  return match ? locateEntity(index, root, match.id) : null;
}
