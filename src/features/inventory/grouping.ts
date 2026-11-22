// Grouping a list by where its items belong: one group for what is Global
// (applies in every project), one per project, one per plugin. Pure: no React, no DOM.

import type { Entity, Inventory } from "../../lib/api";

export interface Group {
  /** Stable across scans, so a closed group stays closed. */
  key: string;
  label: string;
  /** A second, quieter line of text: the project's path, a plugin's id. */
  detail: string | null;
  /** Groups are listed by rank, then by label. */
  rank: number;
}

export type Grouper = (entity: Entity) => Group;

const GLOBAL: Group = { key: "user", label: "Global", detail: "applies in every project", rank: 0 };
const UNPLACED: Group = { key: "other", label: "Not in a project", detail: null, rank: 3 };

/** Work out the group of any item of this inventory. */
export function makeGrouper(inventory: Inventory): Grouper {
  const byId = new Map(inventory.entities.map((entity) => [entity.id, entity]));
  const projects = new Map<string, Group>();
  for (const entity of inventory.entities) {
    if (entity.kind === "project" && entity.project !== null) {
      projects.set(entity.project, { key: `project:${entity.project}`, label: entity.name, detail: entity.source.path, rank: 1 });
    }
  }
  const plugins = new Map<string, Group>();
  for (const edge of inventory.edges) {
    const plugin = edge.rel === "provides" ? byId.get(edge.from) : undefined;
    if (plugin) {
      const id = typeof plugin.attrs.pluginId === "string" ? plugin.attrs.pluginId : null;
      plugins.set(edge.to, { key: `plugin:${plugin.id}`, label: `Plugin: ${plugin.name}`, detail: id, rank: 2 });
    }
  }

  return (entity) => {
    if (entity.project !== null) {
      // A project the scan has no item for still gets its own group.
      return (
        projects.get(entity.project) ?? { key: `project:${entity.project}`, label: entity.project, detail: null, rank: 1 }
      );
    }
    const plugin = plugins.get(entity.id);
    if (plugin) {
      return plugin;
    }
    if (entity.scope === "plugin") {
      const id = typeof entity.attrs.plugin === "string" ? entity.attrs.plugin : null;
      return { key: `plugin:${id ?? "?"}`, label: id ? `Plugin: ${id}` : "Plugins", detail: null, rank: 2 };
    }
    return entity.scope === "user" || entity.scope === "managed" ? GLOBAL : UNPLACED;
  };
}

/** One row of a grouped list: a group's header, or an item. */
export type Line =
  | { type: "group"; group: Group; count: number; bytes: number; collapsed: boolean }
  | { type: "item"; entity: Entity; group: Group };

/**
 * Turn items into the rows of a grouped list. The items keep the order they
 * come in (the list's own sort) within each group. A collapsed group shows
 * its header only.
 */
export function groupLines(entities: Entity[], grouper: Grouper, collapsed: ReadonlySet<string>): Line[] {
  const groups = new Map<string, { group: Group; items: Entity[]; bytes: number }>();
  for (const entity of entities) {
    const group = grouper(entity);
    let bucket = groups.get(group.key);
    if (!bucket) {
      bucket = { group, items: [], bytes: 0 };
      groups.set(group.key, bucket);
    }
    bucket.items.push(entity);
    bucket.bytes += entity.sizeBytes;
  }
  const ordered = [...groups.values()].sort(
    (a, b) =>
      a.group.rank - b.group.rank ||
      a.group.label.localeCompare(b.group.label, undefined, { sensitivity: "base", numeric: true }) ||
      (a.group.key < b.group.key ? -1 : 1),
  );
  const lines: Line[] = [];
  for (const { group, items, bytes } of ordered) {
    const closed = collapsed.has(group.key);
    lines.push({ type: "group", group, count: items.length, bytes, collapsed: closed });
    if (!closed) {
      for (const entity of items) {
        lines.push({ type: "item", entity, group });
      }
    }
  }
  return lines;
}
