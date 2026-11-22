// Which screen is showing, and how that is written in the address. Keeping it
// in the address gives a working Back button and links to a screen.

import type { CatalogKind, Kind } from "../lib/api";
import { KIND_ORDER } from "../lib/format";
import { CATALOG_KINDS } from "../lib/kinds";

export type View =
  | { type: "overview" }
  /** The map, centred on one item (`focus`) or on the whole machine. */
  | { type: "map"; focus: string | null }
  /** The community catalog. */
  | { type: "discover"; kind: CatalogKind }
  /**
   * The list of one kind, optionally narrowed to one project, with one item
   * selected. `show` is a ready-made narrowing such as `unused` or
   * `day-2026-11-03` (see `features/inventory/shows.ts`).
   */
  | { type: "kind"; kind: Kind; project: string | null; selected: string | null; show?: string | null; sort?: string | null }
  | { type: "duplicates" }
  | { type: "trash" };

export const HOME: View = { type: "overview" };

export type ListView = Extract<View, { type: "kind" }>;

/** The list of a kind, with nothing narrowed, and one item selected when given. */
export function listOf(kind: Kind, selected: string | null = null): ListView {
  return { type: "kind", kind, project: null, selected };
}

/** The list of a kind, narrowed the ready-made way `show` names. */
export function listShowing(kind: Kind, show: string): ListView {
  return { type: "kind", kind, project: null, selected: null, show };
}

/** The sessions of one project, or of all of them, largest first: where the disk space goes. */
export function largestSessions(project: string | null = null): ListView {
  return { type: "kind", kind: "session", project, selected: null, sort: "size-desc" };
}

function query(pairs: [string, string | null][]): string {
  const present = pairs.filter((pair): pair is [string, string] => pair[1] !== null);
  return present.length === 0 ? "" : `?${present.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&")}`;
}

export function formatHash(view: View): string {
  switch (view.type) {
    case "overview":
      return "#/";
    case "map":
      return view.focus === null ? "#/map" : `#/map/${encodeURIComponent(view.focus)}`;
    case "discover":
      return `#/discover/${view.kind}`;
    case "kind":
      return `#/list/${view.kind}${query([
        ["project", view.project],
        ["show", view.show ?? null],
        ["sort", view.sort ?? null],
        ["item", view.selected],
      ])}`;
    case "duplicates":
      return "#/duplicates";
    case "trash":
      return "#/trash";
  }
}

function decode(value: string | undefined): string | null {
  if (!value) {
    return null;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** Read a view from an address. Anything not understood is the overview. */
export function parseHash(hash: string): View {
  const [path, search = ""] = hash.replace(/^#\/?/, "").split("?");
  const [head, tail] = path.split("/");
  const params = new URLSearchParams(search);
  switch (head) {
    case "map":
      return { type: "map", focus: decode(tail) };
    case "discover":
      return { type: "discover", kind: (CATALOG_KINDS as string[]).includes(tail) ? (tail as CatalogKind) : "skill" };
    case "list":
      return (KIND_ORDER as string[]).includes(tail)
        ? {
            type: "kind",
            kind: tail as Kind,
            project: params.get("project"),
            selected: params.get("item"),
            ...(params.get("show") ? { show: params.get("show") } : {}),
            ...(params.get("sort") ? { sort: params.get("sort") } : {}),
          }
        : HOME;
    case "duplicates":
      return { type: "duplicates" };
    case "trash":
      return { type: "trash" };
    default:
      return HOME;
  }
}

/**
 * The screen that is showing right now. Code that finishes later (after a
 * scan, after a change was applied) asks this instead of trusting the view it
 * started with: the user may have moved on meanwhile.
 */
export function currentView(): View {
  return parseHash(window.location.hash);
}

/** True when two views are the same screen, whatever is selected on it. */
export function sameScreen(a: View, b: View): boolean {
  if (a.type !== b.type) {
    return false;
  }
  if (a.type === "kind" && b.type === "kind") {
    return a.kind === b.kind;
  }
  if (a.type === "discover" && b.type === "discover") {
    return a.kind === b.kind;
  }
  return true;
}
