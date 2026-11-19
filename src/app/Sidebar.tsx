import type { Inventory, Kind } from "../lib/api";
import { formatCount, KIND_LABEL, KIND_ORDER } from "../lib/format";

export type View =
  | { type: "overview" }
  /** The map, centred on one item (`focus`) or on the whole machine. */
  | { type: "map"; focus: string | null }
  | { type: "duplicates" }
  | { type: "kind"; kind: Kind }
  | { type: "trash" };

interface SidebarProps {
  inventory: Inventory | null;
  trashCount: number;
  duplicateCount: number;
  view: View;
  onView: (view: View) => void;
}

function countOf(inventory: Inventory | null, kind: Kind): number {
  return inventory?.counts.find((entry) => entry.kind === kind)?.count ?? 0;
}

interface MenuButtonProps {
  label: string;
  selected: boolean;
  count?: number;
  badgeTone?: "plain" | "accent";
  onClick: () => void;
}

function MenuButton({ label, selected, count, badgeTone = "plain", onClick }: MenuButtonProps) {
  const tone = selected
    ? "bg-fg font-semibold text-bg focus-visible:outline-bg"
    : `hover:bg-raised ${count === 0 ? "text-dim" : ""}`;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={selected ? "page" : undefined}
      className={`flex w-full items-center gap-2 px-3 py-0.5 text-left focus-visible:-outline-offset-2 ${tone}`}
    >
      <span aria-hidden="true" className="w-2 shrink-0">
        {selected ? ">" : ""}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined && (
        <span className={`shrink-0 ${!selected && badgeTone === "accent" && count > 0 ? "text-accent font-semibold" : ""}`}>
          {formatCount(count)}
        </span>
      )}
    </button>
  );
}

function Heading({ children }: { children: string }) {
  return (
    <h2 className="mt-3 px-3 pb-1 text-xs tracking-widest text-dim">
      <span aria-hidden="true">── </span>
      {children}
      <span aria-hidden="true"> ──</span>
    </h2>
  );
}

function viewValue(view: View): string {
  return view.type === "kind" ? view.kind : view.type;
}

function viewFromValue(value: string): View {
  if (value === "overview" || value === "trash" || value === "duplicates") {
    return { type: value };
  }
  if (value === "map") {
    return { type: "map", focus: null };
  }
  return { type: "kind", kind: value as Kind };
}

/** Section navigation, styled as a WebTUI menu. */
export function Sidebar({ inventory, trashCount, duplicateCount, view, onView }: SidebarProps) {
  return (
    <>
      {/* Wide windows: persistent vertical sidebar. */}
      <nav
        aria-label="Sections"
        className="hidden w-52 shrink-0 flex-col overflow-y-auto border-r border-line bg-bg py-2 text-sm md:flex lg:w-60"
      >
        <MenuButton label="OVERVIEW" selected={view.type === "overview"} onClick={() => onView({ type: "overview" })} />
        <MenuButton label="MAP" selected={view.type === "map"} onClick={() => onView({ type: "map", focus: null })} />
        <MenuButton
          label="DUPLICATES"
          count={duplicateCount}
          badgeTone="accent"
          selected={view.type === "duplicates"}
          onClick={() => onView({ type: "duplicates" })}
        />
        <Heading>INVENTORY</Heading>
        <ul>
          {KIND_ORDER.map((kind) => (
            <li key={kind}>
              <MenuButton
                label={kind === "memory" ? "MEMORY & RULES" : KIND_LABEL[kind]}
                count={countOf(inventory, kind)}
                selected={view.type === "kind" && view.kind === kind}
                onClick={() => onView({ type: "kind", kind })}
              />
            </li>
          ))}
        </ul>
        <Heading>SAFETY</Heading>
        <MenuButton
          label="TRASH"
          count={trashCount}
          selected={view.type === "trash"}
          onClick={() => onView({ type: "trash" })}
        />
      </nav>

      {/* Narrow windows: native dropdown selector. */}
      <nav aria-label="Sections" className="shrink-0 border-b border-line bg-bg px-3 py-1 text-sm md:hidden">
        <label>
          <span className="text-dim">SECTION </span>
          <select
            className="border border-line bg-bg px-1 py-0.5 text-fg"
            value={viewValue(view)}
            onChange={(event) => onView(viewFromValue(event.target.value))}
          >
            <option value="overview">OVERVIEW</option>
            <option value="map">MAP</option>
            <option value="duplicates">DUPLICATES ({duplicateCount})</option>
            {KIND_ORDER.map((kind) => (
              <option key={kind} value={kind}>
                {kind === "memory" ? "MEMORY & RULES" : KIND_LABEL[kind]} ({countOf(inventory, kind)})
              </option>
            ))}
            <option value="trash">TRASH ({trashCount})</option>
          </select>
        </label>
      </nav>
    </>
  );
}
