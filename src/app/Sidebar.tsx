import type { Inventory, Kind } from "../lib/api";
import { formatCount, KIND_LABEL, KIND_ORDER } from "../lib/format";

export type View =
  | { type: "overview" }
  /** The map, centred on one item (`focus`) or on the whole machine. */
  | { type: "map"; focus: string | null }
  | { type: "kind"; kind: Kind }
  | { type: "trash" };

interface SidebarProps {
  inventory: Inventory | null;
  trashCount: number;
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
  onClick: () => void;
}

function MenuButton({ label, selected, count, onClick }: MenuButtonProps) {
  // The selected entry is inverse video and carries a ">" marker, so it does
  // not depend on colour. Its focus ring is drawn inside, in the background
  // colour, to stay visible on the inverted strip.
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
      {count !== undefined && <span className="shrink-0">{formatCount(count)}</span>}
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
  if (value === "overview" || value === "trash") {
    return { type: value };
  }
  if (value === "map") {
    return { type: "map", focus: null };
  }
  return { type: "kind", kind: value as Kind };
}

/** Section navigation, styled as a terminal menu. */
export function Sidebar({ inventory, trashCount, view, onView }: SidebarProps) {
  return (
    <>
      {/* Wide windows: the menu. */}
      <nav
        aria-label="Sections"
        className="crt-chrome hidden w-52 shrink-0 flex-col overflow-y-auto border-r border-line py-2 text-sm md:flex lg:w-60"
      >
        <MenuButton label="OVERVIEW" selected={view.type === "overview"} onClick={() => onView({ type: "overview" })} />
        <MenuButton label="MAP" selected={view.type === "map"} onClick={() => onView({ type: "map", focus: null })} />
        <Heading>INVENTORY</Heading>
        <ul>
          {KIND_ORDER.map((kind) => (
            <li key={kind}>
              <MenuButton
                label={KIND_LABEL[kind]}
                count={countOf(inventory, kind)}
                selected={view.type === "kind" && view.kind === kind}
                onClick={() => onView({ type: "kind", kind })}
              />
            </li>
          ))}
        </ul>
        <Heading>KEPT COPIES</Heading>
        <MenuButton
          label="TRASH"
          count={trashCount}
          selected={view.type === "trash"}
          onClick={() => onView({ type: "trash" })}
        />
      </nav>

      {/* Narrow windows: the same choices in one native control. */}
      <nav aria-label="Sections" className="crt-chrome shrink-0 border-b border-line px-3 py-1 text-sm md:hidden">
        <label>
          <span className="text-dim">SECTION </span>
          <select
            className="border border-line bg-bg px-1 py-0.5 text-fg"
            value={viewValue(view)}
            onChange={(event) => onView(viewFromValue(event.target.value))}
          >
            <option value="overview">OVERVIEW</option>
            <option value="map">MAP</option>
            {KIND_ORDER.map((kind) => (
              <option key={kind} value={kind}>
                {KIND_LABEL[kind]} ({countOf(inventory, kind)})
              </option>
            ))}
            <option value="trash">TRASH ({trashCount})</option>
          </select>
        </label>
      </nav>
    </>
  );
}
