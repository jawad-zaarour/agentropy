// The AI tools found on this machine, and what belongs to each.
//
// The core reports every tool it knows with whether it is installed. The
// interface only ever offers the installed ones: in the switcher, in the
// dialogs that create or copy, and in the marks on a list.
//
// An item belongs to the tools that READ it (`consumers`), not to the tool
// that happened to list it first (`provider`): a skill in a project's
// `.agents/skills` is Codex's and Antigravity's alike.

import type { CatalogKind, Entity, Inventory, Kind, ProviderReport, Scope } from "./api";

export interface Tool {
  /** The provider's id: `claude`, `codex`, `antigravity`. */
  id: string;
  name: string;
  /** The ids of the programs that make up the tool: what an item's readers are named by. */
  surfaces: string[];
  report: ProviderReport;
}

export type ToolAction = "read" | "create" | "edit" | "delete";

/** The tools that are installed, in the order the core lists them. */
export function installedTools(inventory: Inventory | null): Tool[] {
  return (inventory?.providers ?? [])
    .filter((report) => report.detection.surfaces.some((surface) => surface.installed))
    .map((report) => ({
      id: report.info.id,
      name: report.info.name,
      surfaces: report.info.surfaces.map((surface) => surface.id),
      report,
    }));
}

/** True when the tool reads the item. An item no program is named for belongs to the tool that listed it. */
export function readBy(entity: Entity, tool: Tool): boolean {
  return entity.consumers.length === 0 ? entity.provider === tool.id : entity.consumers.some((surface) => tool.surfaces.includes(surface));
}

/** The tools that read an item, in the order of `tools`. */
export function toolsOf(entity: Entity, tools: Tool[]): Tool[] {
  return tools.filter((tool) => readBy(entity, tool));
}

/**
 * Why the tool cannot do this with this kind of item, or null when it can be
 * tried. Where the tool says nothing, the core has the last word.
 */
export function whyNot(tool: Tool | null | undefined, kind: Kind, action: ToolAction): string | null {
  const support = tool?.report.capabilities.kinds.find((entry) => entry.kind === kind)?.[action];
  return support?.support === "no" ? support.reason : null;
}

/** The tools a new item of a kind can be made for. */
export function toolsThatTake(tools: Tool[], kind: Kind): Tool[] {
  return tools.filter((tool) => whyNot(tool, kind, "create") === null);
}

/**
 * The tools an entry of the community catalog can be installed for. Skills
 * are the same for every tool, and a subagent is written in each tool's own
 * form. Hooks and plugins of the catalog are Claude Code's: its moments, its
 * tool names, its marketplaces.
 */
export function toolsForCatalog(tools: Tool[], kind: CatalogKind): Tool[] {
  return kind === "skill" || kind === "agent" ? toolsThatTake(tools, kind) : tools.filter((tool) => tool.id === "claude");
}

/** Why a new item of this kind cannot go to this scope for this tool, or null when it can. */
export function scopeProblem(tool: Tool | null | undefined, kind: Kind, scope: Scope): string | null {
  if (!tool || tool.id === "claude") {
    return null;
  }
  if (scope === "project-local") {
    return "Only Claude Code has settings of your own inside a project.";
  }
  const entry = tool.report.capabilities.kinds.find((item) => item.kind === kind);
  // The tool names where it writes a new item. A scope it names no place for is one it does not have.
  if (entry && (entry.userPlace !== undefined || entry.projectPlace !== undefined)) {
    if (scope === "project" && entry.projectPlace === undefined) {
      return `${tool.name} keeps these in one place, for every project.`;
    }
    if (scope === "user" && entry.userPlace === undefined) {
      return `${tool.name} keeps these inside a project only.`;
    }
  }
  return null;
}

/**
 * Where a new item of a kind is written for a tool, as a path to show, or
 * undefined when the tool does not say. `slug` is the item's name, for the
 * kinds that are a folder or a file of their own.
 */
export function placeFor(tool: Tool | null | undefined, kind: Kind, scope: "user" | "project", slug = ""): string | undefined {
  const entry = tool?.report.capabilities.kinds.find((item) => item.kind === kind);
  const place = scope === "user" ? entry?.userPlace : entry?.projectPlace;
  if (place === undefined) {
    return undefined;
  }
  const base = scope === "project" ? `<project>/${place}` : place;
  if (kind === "skill") {
    return `${base}/${slug || "<name>"}/`;
  }
  return kind === "agent" || kind === "command" ? `${base}/` : base;
}

/** The tool as it is spoken of in a sentence: the program that reads the files. */
export function toolWord(tool: Tool | null | undefined): string {
  return !tool || tool.id === "claude" ? "Claude Code" : tool.name;
}

/** What one tool keeps of a project, as the core sets it down. */
export interface ProjectShare {
  sessions: number;
  transcriptBytes: number;
  lastActivity: string | null;
}

/** What each tool keeps of a project, by the tool's id. Empty for a project of an older scan. */
export function sharesOf(project: Entity): Record<string, ProjectShare> {
  const raw: unknown = project.attrs.byTool;
  const out: Record<string, ProjectShare> = {};
  if (raw && typeof raw === "object") {
    for (const [tool, share] of Object.entries(raw as Record<string, Record<string, unknown>>)) {
      out[tool] = {
        sessions: Number(share?.sessions) || 0,
        transcriptBytes: Number(share?.transcriptBytes) || 0,
        lastActivity: typeof share?.lastActivity === "string" ? share.lastActivity : null,
      };
    }
  }
  return out;
}

/**
 * The tools that keep records of a project which can be removed: Claude Code
 * and Antigravity whenever they know the project (they keep workspace state
 * beside their sessions), any other tool when it has sessions there.
 */
export function keepersOf(project: Entity, tools: Tool[]): Tool[] {
  const shares = sharesOf(project);
  return tools.filter((tool) => {
    const share = shares[tool.id];
    return (
      share !== undefined &&
      (tool.id === "claude" || tool.id === "antigravity" || share.sessions > 0) &&
      whyNot(tool, "project", "delete") === null
    );
  });
}

/**
 * The inventory as one tool sees it: its items, the projects they are in,
 * and what is counted from them. A project says what THIS tool keeps of it,
 * not what every tool does. With no tool, the inventory as it is.
 */
export function scopeInventory(inventory: Inventory, tool: Tool | null): Inventory {
  if (tool === null) {
    return inventory;
  }
  const items = inventory.entities.filter((entity) => entity.kind !== "project" && readBy(entity, tool));
  // A project counts when the tool has worked in it, or keeps something in it.
  const withItems = new Set(items.map((entity) => entity.project).filter((key): key is string => key !== null));
  const entities: Entity[] = [];
  for (const entity of inventory.entities) {
    if (entity.kind !== "project") {
      if (readBy(entity, tool)) {
        entities.push(entity);
      }
      continue;
    }
    const share = sharesOf(entity)[tool.id];
    if (share === undefined && !(entity.project !== null && withItems.has(entity.project))) {
      continue;
    }
    // What only Claude Code records about a project says nothing about another tool.
    const attrs = Object.fromEntries(Object.entries(entity.attrs as Record<string, unknown>).filter(([key]) => key !== "autoMemory" && key !== "openSessions"));
    entities.push({
      ...entity,
      sizeBytes: share?.transcriptBytes ?? 0,
      attrs: {
        ...(tool.id === "claude" ? entity.attrs : attrs),
        sessions: share?.sessions ?? 0,
        transcriptBytes: share?.transcriptBytes ?? 0,
        lastActivity: share?.lastActivity ?? null,
      },
    });
  }
  const kept = new Set(entities.map((entity) => entity.id));
  return {
    ...inventory,
    entities,
    edges: inventory.edges.filter((edge) => kept.has(edge.from) && kept.has(edge.to)),
    diagnostics: inventory.diagnostics.filter((note) => note.provider === tool.id),
    disk: inventory.disk.filter((entry) => tool.surfaces.includes(entry.surface)),
    counts: inventory.counts.map((entry) => ({ kind: entry.kind, count: entities.filter((entity) => entity.kind === entry.kind).length })),
  };
}

/** What each tool calls its memory file, Global and in a project. */
const MEMORY_FILE: Record<string, Record<"user" | "project", string>> = {
  claude: { user: "CLAUDE.md", project: "CLAUDE.md" },
  codex: { user: "AGENTS.md", project: "AGENTS.md" },
  antigravity: { user: "GEMINI.md", project: "AGENTS.md" },
};

/** The memory file a tool reads at a scope, by its name. */
export function memoryFileOf(toolId: string, scope: Scope): string {
  const names = MEMORY_FILE[toolId] ?? MEMORY_FILE.claude;
  return scope === "user" ? names.user : names.project;
}

/** True for the tools that keep rules as files of their own in a folder, beside the one memory file. */
export function hasRuleFolder(toolId: string): boolean {
  return toolId === "claude" || toolId === "antigravity";
}

/**
 * The item of `tool` that already has this name at a place, which a copy or
 * a new item would replace. It is the tool's when the tool reads it, whoever
 * listed it first.
 */
export function findInTool(
  entities: Entity[],
  tool: Tool,
  kind: Kind,
  name: string,
  target: { scope: Scope; project: string | null },
): Entity | null {
  const wanted = name.trim().toLowerCase();
  if (wanted === "") {
    return null;
  }
  const leaf = (path: string) => {
    const parts = path.split(/[\\/]/).filter(Boolean);
    // A skill is its folder; anything else is its file, without the extension.
    const last = kind === "skill" ? parts[parts.length - 2] : parts[parts.length - 1]?.replace(/\.[^.]+$/, "");
    return (last ?? "").toLowerCase();
  };
  return (
    entities.find(
      (entity) =>
        entity.kind === kind &&
        readBy(entity, tool) &&
        entity.scope === target.scope &&
        entity.project === target.project &&
        (entity.name.toLowerCase() === wanted || (entity.source.pointer === null && leaf(entity.source.path) === wanted)),
    ) ?? null
  );
}
