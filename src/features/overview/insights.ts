// What the overview says about the inventory: what needs a look, what is used
// most, and where the disk space goes. Pure: no React, no DOM.

import { listOf, listShowing, type View } from "../../app/routes";
import type { DiskEntry, DuplicateSkillGroup, Entity, Inventory, Kind, Level, Scope } from "../../lib/api";
import { formatBytes, formatCount, KIND_LABEL, KIND_ORDER, plural, SCOPE_LABEL } from "../../lib/format";
import type { Overrides } from "../../lib/precedence";
import type { Usage } from "../../lib/usage";

export interface Attention {
  id: string;
  level: Level;
  title: string;
  detail: string | null;
  /** Where to go to deal with it. */
  action: { label: string; view: View } | null;
  /** Items that can be removed together to settle it, with the words for the button. */
  cleanup?: { label: string; entityIds: string[] };
}

const LEVEL_RANK: Record<Level, number> = { error: 0, warn: 1, info: 2 };

/** Things worth a look, most serious first. An empty list means all is well. */
export function attentionItems(inventory: Inventory, duplicates: DuplicateSkillGroup[], overrides?: Overrides): Attention[] {
  const items: Attention[] = [];

  // Items that are never used because another of the same name comes first.
  if (overrides && overrides.never.size > 0) {
    const hidden = inventory.entities.filter((entity) => overrides.never.has(entity.id));
    const kind = KIND_ORDER.find((candidate) => hidden.some((entity) => entity.kind === candidate));
    if (kind) {
      const ofKind = hidden.filter((entity) => entity.kind === kind);
      items.push({
        id: "overridden",
        level: "warn",
        title: `${plural(hidden.length, "item")} ${hidden.length === 1 ? "is" : "are"} never used: another of the same name comes first`,
        detail: hidden
          .slice(0, 3)
          .map((entity) => entity.name)
          .join(", "),
        action: {
          label: hidden.length === ofKind.length ? "Show" : `Show the ${KIND_LABEL[kind].toLowerCase()}`,
          view: { ...listShowing(kind, "overridden"), selected: ofKind[0].id },
        },
      });
    }
  }

  const exact = duplicates.filter((group) => group.kind === "exact");
  const conflicts = duplicates.length - exact.length;
  if (exact.length > 0) {
    const wasted = exact.reduce((sum, group) => sum + group.wastedBytes, 0);
    items.push({
      id: "duplicates",
      level: "warn",
      title: `${plural(exact.length, "skill")} exist${exact.length === 1 ? "s" : ""} in more than one project`,
      detail: `Keep one Global copy and reclaim ${formatBytes(wasted)}.`,
      action: { label: "Review duplicates", view: { type: "duplicates" } },
    });
  }
  if (conflicts > 0) {
    items.push({
      id: "conflicts",
      level: "info",
      title: `${plural(conflicts, "skill name")} ${conflicts === 1 ? "is" : "are"} used for different content`,
      detail: "Same name, different instructions. Compare before merging.",
      action: { label: "Compare", view: { type: "duplicates" } },
    });
  }

  const gone = inventory.entities.filter((entity) => entity.kind === "project" && entity.attrs.folderExists === false);
  if (gone.length > 0) {
    const bytes = gone.reduce((sum, entity) => sum + entity.sizeBytes, 0);
    items.push({
      id: "missing-folders",
      level: "warn",
      title: `${plural(gone.length, "project folder")} no longer exist${gone.length === 1 ? "s" : ""}`,
      detail: `${formatBytes(bytes)} of sessions and records of ${gone.length === 1 ? gone[0].name : "them"} are still kept.`,
      action: { label: "Open projects", view: listOf("project", gone[0].id) },
      cleanup: { label: gone.length === 1 ? "Delete its records…" : `Delete the records of all ${gone.length}…`, entityIds: gone.map((entity) => entity.id) },
    });
  }

  const broken = inventory.entities.filter((entity) => entity.status === "broken");
  if (broken.length > 0) {
    items.push({
      id: "broken",
      level: "error",
      title: `${plural(broken.length, "item")} could not be read`,
      detail: broken
        .slice(0, 3)
        .map((entity) => entity.name)
        .join(", "),
      action: { label: "Show", view: { ...listShowing(broken[0].kind, "attention"), selected: broken[0].id } },
    });
  }

  inventory.diagnostics.forEach((diagnostic, index) => {
    items.push({ id: `diagnostic-${index}`, level: diagnostic.level, title: diagnostic.message, detail: diagnostic.path, action: null });
  });

  return items.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level]);
}

export interface UsedItem {
  entity: Entity;
  usage: Usage;
}

/** The items sessions used most, by number of sessions. */
export function topUsed(inventory: Inventory, usage: Map<string, Usage>, limit: number): UsedItem[] {
  return inventory.entities
    .flatMap((entity) => {
      const used = usage.get(entity.id);
      return used ? [{ entity, usage: used }] : [];
    })
    .sort((a, b) => b.usage.sessions - a.usage.sessions || b.usage.uses - a.usage.uses || a.entity.name.localeCompare(b.entity.name))
    .slice(0, limit);
}

/** Every item of a kind that no session transcript shows in use: what the list's "No recorded use" shows. */
export function unusedOf(inventory: Inventory, usage: Map<string, Usage>, kind: Kind): Entity[] {
  return inventory.entities.filter((entity) => entity.kind === kind && !usage.has(entity.id));
}

/** Your own items of a kind (not a plugin's) that no session transcript shows in use. */
export function unusedOwn(inventory: Inventory, usage: Map<string, Usage>, kind: Kind): Entity[] {
  return inventory.entities.filter(
    (entity) => entity.kind === kind && (entity.scope === "user" || entity.scope === "project") && !usage.has(entity.id),
  );
}

/** `["4 global", "2 project", "2 plugin"]`, or nothing when everything is in one scope. */
export function scopeBreakdown(entities: Entity[]): string[] {
  const counts = new Map<Scope, number>();
  for (const entity of entities) {
    counts.set(entity.scope, (counts.get(entity.scope) ?? 0) + 1);
  }
  if (counts.size < 2) {
    return [];
  }
  return (Object.keys(SCOPE_LABEL) as Scope[])
    .filter((scope) => counts.has(scope))
    .map((scope) => `${formatCount(counts.get(scope) ?? 0)} ${SCOPE_LABEL[scope].toLowerCase()}`);
}

export interface DiskSegment {
  label: string;
  bytes: number;
  /** Share of the total, 0 to 1. */
  share: number;
}

/** The largest folders as shares of the total, with the rest folded into "Other". */
export function diskSegments(disk: DiskEntry[], limit: number): DiskSegment[] {
  const total = disk.reduce((sum, entry) => sum + entry.bytes, 0);
  if (total <= 0) {
    return [];
  }
  const sorted = disk.slice().sort((a, b) => b.bytes - a.bytes);
  const head = sorted.slice(0, limit).map((entry) => ({ label: entry.label, bytes: entry.bytes, share: entry.bytes / total }));
  const rest = sorted.slice(limit).reduce((sum, entry) => sum + entry.bytes, 0);
  return rest > 0 ? [...head, { label: "Other", bytes: rest, share: rest / total }] : head;
}

/**
 * Whole-number percentages for parts of one total. They add up to exactly 100
 * (the points lost to rounding down go to the parts that lost most), and a
 * part too small to earn a point reads "<1%" instead of "0%".
 */
export function sharePercents(parts: number[]): string[] {
  const sizes = parts.map((part) => (Number.isFinite(part) && part > 0 ? part : 0));
  const total = sizes.reduce((sum, size) => sum + size, 0);
  if (total <= 0) {
    return sizes.map(() => "0%");
  }
  const exact = sizes.map((size) => (size / total) * 100);
  const points = exact.map(Math.floor);
  let spare = 100 - points.reduce((sum, value) => sum + value, 0);
  const byLoss = exact.map((value, index) => ({ index, lost: value - points[index] })).sort((a, b) => b.lost - a.lost || a.index - b.index);
  for (const { index, lost } of byLoss) {
    if (spare <= 0 || lost <= 0) {
      break;
    }
    points[index] += 1;
    spare -= 1;
  }
  return points.map((value, index) => (value === 0 && sizes[index] > 0 ? "<1%" : `${value}%`));
}

/** One line that sums the machine up. */
export function headline(inventory: Inventory): string {
  const count = (kind: Kind) => inventory.counts.find((entry) => entry.kind === kind)?.count ?? 0;
  const configured = (["skill", "agent", "command", "hook", "mcp-server", "memory"] as Kind[]).reduce((sum, kind) => sum + count(kind), 0);
  return [
    plural(count("project"), "project"),
    plural(count("session"), "session"),
    `${formatCount(configured)} configured ${configured === 1 ? "item" : "items"}`,
  ].join(" · ");
}
