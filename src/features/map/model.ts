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
import { formatBytes, formatCount, KIND_LABEL, KIND_TAG, surfaceLabel } from "../../lib/format";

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

export type UseList = "usedSkills" | "usedMcpServers" | "usedAgents" | "usedPlugins";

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
  | { t: "inherited" }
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
  /** The item this node stands for (types `entity`, `ref`, and a focused `root`). */
  entityId: string | null;
  /** For a group of items: the list screen that shows them. */
  listKind: Kind | null;
  expandable: boolean;
  /** Plain-language explanation shown when the node is selected. */
  help: string | null;
  spec: Spec;
}

interface UsedEntry {
  name: string;
  count: number;
  id: string | null;
  builtIn: boolean;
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

const USE_LISTS: { list: UseList; label: string; tag: string }[] = [
  { list: "usedSkills", label: "SKILLS USED", tag: "SKILL" },
  { list: "usedMcpServers", label: "MCP SERVERS USED", tag: "MCP" },
  { list: "usedAgents", label: "SUBAGENTS USED", tag: "AGENT" },
  { list: "usedPlugins", label: "PLUGINS USED", tag: "PLUGIN" },
];

/** What each kind of item is, in one plain sentence. */
export const KIND_HELP: Record<Kind, string> = {
  project:
    "A project is a folder where you have used Claude Code. It has its own sessions and can add its own memory, skills and MCP servers.",
  session: "A session is one saved conversation. Open it to see which skills, MCP servers and subagents it used.",
  memory:
    "Memory files are instructions Claude Code reads when a session starts: CLAUDE.md, rules, and the notes it keeps by itself.",
  skill: "A skill is a folder of instructions that Claude loads when a task calls for it.",
  command: "A command is a saved prompt you run by typing /name.",
  agent: "A subagent is a helper with its own instructions and tools that Claude can hand work to.",
  hook: "A hook runs a command of yours at a set moment, for example before a tool is used.",
  "mcp-server": "An MCP server gives Claude extra tools, such as a database, a browser or an issue tracker.",
  plugin: "A plugin is a package that can provide skills, commands, subagents, hooks and MCP servers.",
  setting: "Settings files control permissions, hooks, the model and other behaviour.",
};

const HELP = {
  machine:
    "Everything agentropy found on this machine for Claude Code and the Claude desktop app. Open a branch to see what it holds.",
  global: "Items in your user folder (~/.claude). Claude Code loads them in every project.",
  plugins: "Installed plugins. What a plugin provides is loaded in every project, next to your own every-project items.",
  projects:
    "Folders where you have used Claude Code. Each has its own sessions, and can add its own memory, skills and MCP servers on top of the every-project ones.",
  other: "Items agentropy found but could not tie to a project or a plugin.",
  uses: "What this session used, read from its transcript. NOT A LOCAL ITEM means there is no file for it on this machine, for example a claude.ai connector or a built-in subagent.",
  usedIn: "Sessions whose transcripts show this item being used.",
  alsoApplies:
    "A project never stands alone: your every-project items and installed plugins are loaded in it too. They are listed once, under EVERY PROJECT and PLUGINS.",
  ghost:
    "A session used this, but there is no file for it on this machine. It may be a claude.ai connector, something built into Claude Code, or an item that was removed since.",
  link: "This is a link. The item itself is listed once, in the place where it lives.",
  more: "Only the first items are drawn. Open this to draw more of them.",
};

function usedEntries(entity: Entity, list: UseList): UsedEntry[] {
  const raw = entity.attrs[list];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.flatMap((item): UsedEntry[] => {
    if (typeof item !== "object" || item === null) {
      return [];
    }
    const record = item as Record<string, unknown>;
    if (typeof record.name !== "string") {
      return [];
    }
    return [
      {
        name: record.name,
        count: typeof record.count === "number" ? record.count : 1,
        id: typeof record.id === "string" ? record.id : null,
        builtIn: record.builtIn === true,
      },
    ];
  });
}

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

function plural(count: number, one: string, many: string): string {
  return `${formatCount(count)} ${count === 1 ? one : many}`;
}

function node(partial: Partial<MapNode> & Pick<MapNode, "id" | "type" | "label" | "spec">): MapNode {
  return {
    tag: null,
    scope: null,
    note: null,
    entityId: null,
    listKind: null,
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
    return plural(sessions, "SESSION", "SESSIONS");
  }
  if (entity.kind === "session" || entity.kind === "plugin") {
    return formatBytes(entity.sizeBytes);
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
    entityId: entity.id,
    expandable: entityHasChildren(index, entity, withOwner),
    help: type === "ref" ? `${HELP.link} ${KIND_HELP[entity.kind]}` : KIND_HELP[entity.kind],
    spec: { t: "entity", id: entity.id, withOwner },
  });
}

function groupNode(index: MapIndex, parentId: string, owner: Owner, kind: Kind): MapNode | null {
  const count = ownedBy(index, owner).filter((entity) => entity.kind === kind).length;
  if (count === 0) {
    return null;
  }
  return node({
    id: `${parentId}/g:${kind}`,
    type: "group",
    label: KIND_LABEL[kind],
    note: formatCount(count),
    listKind: kind,
    expandable: true,
    help: KIND_HELP[kind],
    spec: { t: "group", owner, kind },
  });
}

function moreNode(parentId: string, hiddenCount: number): MapNode {
  return node({
    id: `${parentId}/more`,
    type: "more",
    label: `+${formatCount(hiddenCount)} MORE`,
    help: HELP.more,
    spec: { t: "leaf" },
  });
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
      entityId: focused.id,
      expandable: entityHasChildren(index, focused, true),
      help: KIND_HELP[focused.kind],
      spec: { t: "entity", id: focused.id, withOwner: true },
    });
  }
  const tools = index.inventory.providers.flatMap((report) =>
    report.detection.surfaces.filter((surface) => surface.installed).map((surface) => surfaceLabel(surface.surface)),
  );
  return node({
    id: "root",
    type: "root",
    label: "THIS MACHINE",
    note: tools.length > 0 ? tools.join(" + ") : null,
    expandable: true,
    help: HELP.machine,
    spec: { t: "root" },
  });
}

/** The children of a node. `limit` caps a group of items; the rest hide behind "+N more". */
export function childrenOf(index: MapIndex, parent: MapNode, limit: number = GROUP_LIMIT): MapNode[] {
  const spec = parent.spec;
  const present = (nodes: (MapNode | null)[]) => nodes.filter((item): item is MapNode => item !== null);

  switch (spec.t) {
    case "root":
      return present([
        node({
          id: `${parent.id}/global`,
          type: "section",
          label: "EVERY PROJECT",
          tag: "USER",
          scope: "user",
          note: plural(index.global.length, "ITEM", "ITEMS"),
          expandable: index.global.length > 0,
          help: HELP.global,
          spec: { t: "global" },
        }),
        index.plugins.length > 0
          ? node({
              id: `${parent.id}/plugins`,
              type: "section",
              label: "PLUGINS",
              tag: "PLUGIN",
              scope: "plugin",
              note: formatCount(index.plugins.length),
              listKind: "plugin",
              expandable: true,
              help: HELP.plugins,
              spec: { t: "plugins" },
            })
          : null,
        node({
          id: `${parent.id}/projects`,
          type: "section",
          label: "PROJECTS",
          tag: "PROJECT",
          scope: "project",
          note: formatCount(index.projects.length),
          listKind: "project",
          expandable: index.projects.length > 0,
          help: HELP.projects,
          spec: { t: "projects" },
        }),
        index.other.length > 0
          ? node({
              id: `${parent.id}/other`,
              type: "section",
              label: "NOT PLACED",
              note: plural(index.other.length, "ITEM", "ITEMS"),
              expandable: true,
              help: HELP.other,
              spec: { t: "other" },
            })
          : null,
      ]);

    case "global":
      return present(LOOSE_KINDS.map((kind) => groupNode(index, parent.id, { where: "global" }, kind)));

    case "other":
      return present(LOOSE_KINDS.map((kind) => groupNode(index, parent.id, { where: "other" }, kind)));

    case "plugins":
      return index.plugins.map((plugin) => entityNode(index, parent.id, plugin, "entity"));

    case "projects":
      return index.projects.map((project) => entityNode(index, parent.id, project, "entity"));

    case "group": {
      const all = ownedBy(index, spec.owner).filter((entity) => entity.kind === spec.kind);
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
        return [
          ...present(PROJECT_KINDS.map((kind) => groupNode(index, parent.id, owner, kind))),
          inheritedCount > 0
            ? node({
                id: `${parent.id}/inherited`,
                type: "group",
                label: "INHERITED (GLOBAL & PLUGINS)",
                note: formatCount(inheritedCount),
                expandable: true,
                help: HELP.alsoApplies,
                spec: { t: "inherited" },
              })
            : null,
        ].filter((item): item is MapNode => item !== null);
      }
      const children: (MapNode | null)[] = [];
      if (entity.kind === "session") {
        for (const { list, label } of USE_LISTS) {
          const count = usesOf(index, entity, list).length;
          if (count > 0) {
            children.push(
              node({
                id: `${parent.id}/u:${list}`,
                type: "group",
                label,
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
        children.push(...PLUGIN_KINDS.map((kind) => groupNode(index, parent.id, owner, kind)));
      }
      const sessions = index.usedIn.get(entity.id) ?? [];
      if (sessions.length > 0) {
        children.push(
          node({
            id: `${parent.id}/used-in`,
            type: "group",
            label: "USED IN SESSIONS",
            note: formatCount(sessions.length),
            expandable: true,
            help: HELP.usedIn,
            spec: { t: "used-in", id: entity.id },
          }),
        );
      }
      const plugin = index.providedBy.get(entity.id);
      if (plugin) {
        children.push(entityNode(index, `${parent.id}/from`, plugin, "ref", "PROVIDES THIS"));
      }
      const project = spec.withOwner ? ownerProject(index, entity) : null;
      if (project) {
        children.push(entityNode(index, `${parent.id}/in`, project, "ref", "IT LIVES HERE"));
      }
      return present(children);
    }

    case "uses": {
      const session = index.byId.get(spec.session);
      if (!session) {
        return [];
      }
      const tag = USE_LISTS.find((entry) => entry.list === spec.list)?.tag ?? null;
      return usesOf(index, session, spec.list).map((use) => {
        if (use.target) {
          return entityNode(index, parent.id, use.target, "ref", `×${formatCount(use.count)}`);
        }
        return node({
          id: `${parent.id}/ghost:${use.name}`,
          type: "ghost",
          label: use.name,
          tag,
          note: use.builtIn ? "BUILT IN" : "NOT A LOCAL ITEM",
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
      const all = [...index.global, ...index.plugins].sort(byName);
      const shown = all.slice(0, limit).map((entity) => entityNode(index, parent.id, entity, "ref", "APPLIES HERE"));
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
): VisibleNode[] {
  const out: VisibleNode[] = [];
  function visit(current: MapNode, depth: number, parentId: string | null, position: number, setSize: number) {
    const open = current.expandable && expanded.has(current.id);
    const children = open ? childrenOf(index, current, limits.get(current.id) ?? GROUP_LIMIT) : [];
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

/**
 * Find the ancestor node IDs to expand so the first entity matching `query`
 * becomes visible and selected in the map. Pure and bounded to ownership tree.
 */
export function findJumpTarget(
  index: MapIndex,
  root: MapNode,
  query: string,
): { expandIds: string[]; targetId: string } | null {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return null;
  }
  const match = index.inventory.entities
    .slice()
    .sort(byName)
    .find((e) => e.name.toLowerCase().includes(needle) || (e.description ?? "").toLowerCase().includes(needle));
  if (!match) {
    return null;
  }

  // If focused on a project/item, fall back to building from whole machine root if needed.
  const baseId = root.id;
  if (root.spec.t !== "root") {
    return null;
  }

  const plugin = index.providedBy.get(match.id);
  if (plugin) {
    const pluginId = `${baseId}/plugins/e:${plugin.id}`;
    return {
      expandIds: [baseId, `${baseId}/plugins`, pluginId, `${pluginId}/g:${match.kind}`],
      targetId: `${pluginId}/g:${match.kind}/e:${match.id}`,
    };
  }
  if (match.kind === "plugin") {
    return {
      expandIds: [baseId, `${baseId}/plugins`],
      targetId: `${baseId}/plugins/e:${match.id}`,
    };
  }
  if (match.kind === "project") {
    return {
      expandIds: [baseId, `${baseId}/projects`],
      targetId: `${baseId}/projects/e:${match.id}`,
    };
  }
  if (match.project !== null && index.projectByKey.has(match.project)) {
    const proj = index.projectByKey.get(match.project)!;
    const projNodeId = `${baseId}/projects/e:${proj.id}`;
    const groupNodeId = `${projNodeId}/g:${match.kind}`;
    return {
      expandIds: [baseId, `${baseId}/projects`, projNodeId, groupNodeId],
      targetId: `${groupNodeId}/e:${match.id}`,
    };
  }
  if (match.project === null && (match.scope === "user" || match.scope === "managed")) {
    const groupNodeId = `${baseId}/global/g:${match.kind}`;
    return {
      expandIds: [baseId, `${baseId}/global`, groupNodeId],
      targetId: `${groupNodeId}/e:${match.id}`,
    };
  }
  const groupNodeId = `${baseId}/other/g:${match.kind}`;
  return {
    expandIds: [baseId, `${baseId}/other`, groupNodeId],
    targetId: `${groupNodeId}/e:${match.id}`,
  };
}
