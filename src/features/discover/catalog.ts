// Helpers for the community catalog: where an entry comes from, whether it is
// already installed, and how results are ordered. Pure: no React, no DOM.

import type { CatalogItem, CatalogKind, Entity, Kind, Scope } from "../../lib/api";
import type { CreateTarget } from "../../lib/kinds";
import { livesAt } from "../create/builders";

/** The local kind a catalog section installs. */
export const LOCAL_KIND: Record<CatalogKind, Kind> = { skill: "skill", agent: "agent", hook: "hook", plugin: "plugin" };

export const CATALOG_LABEL: Record<CatalogKind, { many: string; one: string }> = {
  skill: { many: "Skills", one: "skill" },
  agent: { many: "Subagents", one: "subagent" },
  hook: { many: "Hooks", one: "hook" },
  plugin: { many: "Plugins", one: "plugin" },
};

export const EXAMPLE_TOPICS: Record<CatalogKind, string[]> = {
  skill: ["react", "typescript", "java", "python", "docker", "postgres", "security"],
  agent: ["reviewer", "architect", "security", "python", "performance", "frontend"],
  hook: ["format", "lint", "test", "build", "git", "notification"],
  plugin: ["review", "frontend", "github", "testing", "security", "database"],
};

/** The registry an entry was found in, as shown on its badge. */
export function sourceName(item: CatalogItem): string {
  // A plugin comes from a marketplace, which the entry carries as its author.
  if (item.source === "marketplace") {
    return item.author || "Marketplace";
  }
  if (item.id.startsWith("skillssh:")) {
    return "skills.sh";
  }
  if (item.id.startsWith("aitmpl:")) {
    return "aitmpl.com";
  }
  return item.source === "github" ? "GitHub" : "Registry";
}

/** GitHub entries carry the repository's stars; registry entries carry installs. */
export function countsStars(item: CatalogItem): boolean {
  return item.source === "github";
}

export type CatalogSort = "match" | "installs";

/**
 * The entries of one kind. While the answer for a tab is on its way, the list
 * still holds what the tab before it showed: those are not entries of this
 * tab, and are not listed under it.
 */
export function ofKind(items: CatalogItem[], kind: CatalogKind): CatalogItem[] {
  return items.every((item) => item.kind === kind) ? items : items.filter((item) => item.kind === kind);
}

/** `match` keeps the order the core ranked them in; `installs` puts the most installed first. */
export function sortItems(items: CatalogItem[], sort: CatalogSort): CatalogItem[] {
  if (sort === "match") {
    return items;
  }
  return items
    .map((item, position) => ({ item, position }))
    .sort((a, b) => (b.item.installs ?? -1) - (a.item.installs ?? -1) || a.position - b.position)
    .map(({ item }) => item);
}

/** Local items of a kind by lower-case name, to mark catalog entries that are already installed. */
export function indexInstalled(entities: Entity[], kind: CatalogKind): Map<string, Entity[]> {
  const index = new Map<string, Entity[]>();
  const local = LOCAL_KIND[kind];
  for (const entity of entities) {
    if (entity.kind !== local) {
      continue;
    }
    const key = entity.name.toLowerCase();
    const list = index.get(key);
    if (list) {
      list.push(entity);
    } else {
      index.set(key, [entity]);
    }
  }
  return index;
}

/**
 * The installed copy an install to `target` under `slug` would replace, if
 * there is one. A copy somewhere else (another project, a plugin) is not it.
 */
export function installedAt(installed: Map<string, Entity[]>, slug: string, target: CreateTarget): Entity | null {
  return (installed.get(slug.toLowerCase()) ?? []).find((entity) => livesAt(entity, target)) ?? null;
}

/** Where a new item of this kind is written, in the words a path would use. */
export function destinationPath(kind: CatalogKind, scope: Scope, slug: string): string {
  const base = scope === "user" ? "~/.claude" : "<project>/.claude";
  if (kind === "skill") {
    return `${base}/skills/${slug || "<name>"}/`;
  }
  if (kind === "agent") {
    return `${base}/agents/${slug || "<name>"}.md`;
  }
  if (kind === "plugin") {
    // Claude Code keeps the plugin itself in its own folder; the place decides where it is switched on.
    return scope === "user" ? "~/.claude/settings.json" : scope === "project-local" ? "<project>/.claude/settings.local.json" : "<project>/.claude/settings.json";
  }
  return scope === "project-local" ? `${base}/settings.local.json` : `${base}/settings.json`;
}
