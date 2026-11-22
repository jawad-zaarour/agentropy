// Ready-made ways to narrow a list: "no recorded use", "needs attention",
// "older than 30 days", "duplicated", or the sessions of one day. They are
// what the overview's counts and the activity calendar link to, and they are
// kept in the address, so such a link opens the list already narrowed.
// Pure: no React, no DOM.

import type { Entity, Kind } from "../../lib/api";
import { formatCount } from "../../lib/format";
import { PRECEDENCE_KINDS } from "../../lib/precedence";
import { USAGE_KINDS, type Usage } from "../../lib/usage";
import { dayKey, sessionSpan } from "../overview/activity";

export type ShowId = "unused" | "attention" | "overridden" | "old" | "duplicated";
/** A narrowing of a list. The sessions of one local calendar day are written `day-2026-11-03`. */
export type Show = ShowId | `day-${string}`;

/** A session with no activity for this many days is "old". Claude Code's own cleanup uses the same span by default. */
export const OLD_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const SHOW_IDS: ShowId[] = ["unused", "attention", "overridden", "old", "duplicated"];

export interface ShowContext {
  /** Item id -> how much sessions used it. */
  usage: ReadonlyMap<string, Usage>;
  /** The skills that exist more than once. */
  duplicateIds: ReadonlySet<string>;
  /** Items that another item of the same name is used instead of, somewhere. */
  overriddenIds: ReadonlySet<string>;
  nowMs: number;
}

/** Read a narrowing from the address. Anything not understood is no narrowing. */
export function parseShow(text: string | null | undefined): Show | null {
  if (!text) {
    return null;
  }
  if ((SHOW_IDS as string[]).includes(text)) {
    return text as ShowId;
  }
  return /^day-\d{4}-\d{2}-\d{2}$/.test(text) ? (text as Show) : null;
}

function dayOf(show: Show): string | null {
  return show.startsWith("day-") ? show.slice(4) : null;
}

/** When the item last changed. A project has no file of its own, so its last session counts. */
export function lastChange(entity: Entity): number | null {
  if (entity.modifiedMs !== null) {
    return entity.modifiedMs;
  }
  const lastActivity = entity.attrs.lastActivity;
  const parsed = typeof lastActivity === "string" ? Date.parse(lastActivity) : Number.NaN;
  return Number.isNaN(parsed) ? null : parsed;
}

/** Whether a narrowing means anything for a kind of item. */
export function showApplies(kind: Kind, show: Show): boolean {
  if (dayOf(show) !== null || show === "old") {
    return kind === "session";
  }
  if (show === "unused") {
    return USAGE_KINDS.has(kind);
  }
  if (show === "duplicated") {
    return kind === "skill";
  }
  if (show === "overridden") {
    return PRECEDENCE_KINDS.has(kind);
  }
  return true;
}

export function matchesShow(entity: Entity, show: Show, context: ShowContext): boolean {
  const day = dayOf(show);
  if (day !== null) {
    const span = entity.kind === "session" ? sessionSpan(entity) : null;
    return span !== null && (dayKey(span.startMs) === day || dayKey(span.endMs) === day);
  }
  switch (show) {
    case "unused":
      return USAGE_KINDS.has(entity.kind) && !context.usage.has(entity.id);
    case "attention":
      return entity.status !== "active";
    case "old": {
      const changed = lastChange(entity);
      return entity.kind === "session" && changed !== null && context.nowMs - changed > OLD_DAYS * DAY_MS;
    }
    case "duplicated":
      return context.duplicateIds.has(entity.id);
    case "overridden":
      return context.overriddenIds.has(entity.id);
    default:
      return true;
  }
}

/** The words for a narrowing, as a choice in a menu and as a chip. */
export function showLabel(show: Show): string {
  const day = dayOf(show);
  if (day !== null) {
    const [year, month, date] = day.split("-").map(Number);
    const when = new Date(year, month - 1, date);
    return `Active on ${when.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
  }
  switch (show) {
    case "unused":
      return "No recorded use";
    case "attention":
      return "Needs attention";
    case "old":
      return `Older than ${OLD_DAYS} days`;
    case "overridden":
      return "Overridden by another";
    default:
      return "Duplicated";
  }
}

export interface ShowChoice {
  show: Show;
  label: string;
  count: number;
}

/**
 * The narrowings worth offering for a list: those that apply to its kind and
 * match at least one item, each with how many it matches. The one in use is
 * always offered, so it can be seen and switched off even when it matches nothing.
 */
export function showChoices(kind: Kind, entities: Entity[], context: ShowContext, active: Show | null): ShowChoice[] {
  const choices: ShowChoice[] = [];
  const candidates: Show[] = [...SHOW_IDS];
  if (active !== null && !candidates.includes(active)) {
    candidates.push(active);
  }
  for (const show of candidates) {
    if (!showApplies(kind, show)) {
      continue;
    }
    const count = entities.reduce((total, entity) => total + (matchesShow(entity, show, context) ? 1 : 0), 0);
    if (count > 0 || show === active) {
      choices.push({ show, label: `${showLabel(show)} (${formatCount(count)})`, count });
    }
  }
  return choices;
}

// ---- sorting ---------------------------------------------------------------

export type SortKey = "name" | "size" | "modified" | "used";
export interface Sort {
  key: SortKey;
  descending: boolean;
}

/** A sort order as one choice in a menu, so it can be picked at any window width. */
export interface SortChoice {
  id: string;
  label: string;
  sort: Sort;
}

export function sortChoices(kind: Kind): SortChoice[] {
  const choices: SortChoice[] = [
    { id: "name", label: "Name, A to Z", sort: { key: "name", descending: false } },
    { id: "name-desc", label: "Name, Z to A", sort: { key: "name", descending: true } },
    { id: "modified-desc", label: "Newest first", sort: { key: "modified", descending: true } },
    { id: "modified", label: "Oldest first", sort: { key: "modified", descending: false } },
    { id: "size-desc", label: "Largest first", sort: { key: "size", descending: true } },
    { id: "size", label: "Smallest first", sort: { key: "size", descending: false } },
  ];
  if (USAGE_KINDS.has(kind)) {
    choices.push(
      { id: "used-desc", label: "Most used first", sort: { key: "used", descending: true } },
      { id: "used", label: "Least used first", sort: { key: "used", descending: false } },
    );
  }
  return choices;
}

export function sortId(sort: Sort): string {
  return sort.descending ? `${sort.key}-desc` : sort.key;
}

export function compareEntities(a: Entity, b: Entity, sort: Sort, usage: ReadonlyMap<string, Usage>): number {
  let order: number;
  switch (sort.key) {
    case "size":
      order = a.sizeBytes - b.sizeBytes;
      break;
    case "modified":
      order = (lastChange(a) ?? 0) - (lastChange(b) ?? 0);
      break;
    case "used":
      order = (usage.get(a.id)?.sessions ?? 0) - (usage.get(b.id)?.sessions ?? 0);
      break;
    default:
      order = a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
  }
  if (order === 0) {
    order = a.id < b.id ? -1 : 1;
  }
  return sort.descending ? -order : order;
}

// ---- selecting several rows ---------------------------------------------------

/**
 * The ids between two rows of a list, both included, in list order. Used for
 * Shift+click: everything from the row ticked last to the row clicked now.
 */
export function rangeBetween(ids: string[], from: string, to: string): string[] {
  const start = ids.indexOf(from);
  const end = ids.indexOf(to);
  if (start < 0 || end < 0) {
    return end < 0 ? [] : [to];
  }
  return ids.slice(Math.min(start, end), Math.max(start, end) + 1);
}

/**
 * The ticked ids whose rows are still listed. A row that a filter or a rescan
 * took out of the list loses its tick. The same set comes back when no tick
 * was lost, so nothing is drawn again for it.
 */
export function keepListed(ticked: ReadonlySet<string>, listed: readonly { id: string }[]): ReadonlySet<string> {
  if (ticked.size === 0) {
    return ticked;
  }
  const present = new Set(listed.map((row) => row.id));
  const still = [...ticked].filter((id) => present.has(id));
  return still.length === ticked.size ? ticked : new Set(still);
}
