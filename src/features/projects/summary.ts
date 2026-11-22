// What each project holds, worked out once from the inventory. Pure: no React, no DOM.

import type { Entity, Inventory, Kind } from "../../lib/api";

export interface ProjectSummary {
  entity: Entity;
  /** The project key its items carry, or null when the scan could not give one. */
  key: string | null;
  /** How many items of each kind belong to the project itself (not Global, not plugins). */
  counts: Partial<Record<Kind, number>>;
  sessions: number;
  lastActivityMs: number | null;
  /** False when the folder is gone and only Claude Code's records remain. */
  folderExists: boolean;
  /** True while one of its sessions is open in Claude Code. */
  openNow: boolean;
}

/** The kinds a project can hold configuration of, in reading order. */
export const OWNED_KINDS: Kind[] = ["skill", "agent", "command", "hook", "mcp-server", "memory", "setting"];

function activityOf(entity: Entity): number | null {
  const raw = entity.attrs.lastActivity;
  const parsed = typeof raw === "string" ? Date.parse(raw) : Number.NaN;
  return Number.isNaN(parsed) ? entity.modifiedMs : parsed;
}

export function summariseProjects(inventory: Inventory): ProjectSummary[] {
  const byKey = new Map<string, { counts: Partial<Record<Kind, number>>; openNow: boolean }>();
  for (const entity of inventory.entities) {
    if (entity.kind === "project" || entity.project === null) {
      continue;
    }
    let bucket = byKey.get(entity.project);
    if (!bucket) {
      bucket = { counts: {}, openNow: false };
      byKey.set(entity.project, bucket);
    }
    bucket.counts[entity.kind] = (bucket.counts[entity.kind] ?? 0) + 1;
    if (entity.kind === "session" && (entity.attrs.openNow === true || entity.attrs.stillBeingWritten === true)) {
      bucket.openNow = true;
    }
  }

  return inventory.entities
    .filter((entity) => entity.kind === "project")
    .map((entity) => {
      const bucket = entity.project === null ? undefined : byKey.get(entity.project);
      const counts = bucket?.counts ?? {};
      const recorded = entity.attrs.sessions;
      return {
        entity,
        key: entity.project,
        counts,
        sessions: typeof recorded === "number" ? recorded : (counts.session ?? 0),
        lastActivityMs: activityOf(entity),
        folderExists: entity.attrs.folderExists !== false,
        openNow: bucket?.openNow ?? false,
      };
    });
}

export type ProjectSort = "recent" | "name" | "size";

export function sortProjects(projects: ProjectSummary[], sort: ProjectSort): ProjectSummary[] {
  const byName = (a: ProjectSummary, b: ProjectSummary) =>
    a.entity.name.localeCompare(b.entity.name, undefined, { sensitivity: "base", numeric: true }) || (a.entity.id < b.entity.id ? -1 : 1);
  const order: Record<ProjectSort, (a: ProjectSummary, b: ProjectSummary) => number> = {
    recent: (a, b) => (b.lastActivityMs ?? 0) - (a.lastActivityMs ?? 0) || byName(a, b),
    name: byName,
    size: (a, b) => b.entity.sizeBytes - a.entity.sizeBytes || byName(a, b),
  };
  return projects.slice().sort(order[sort]);
}
