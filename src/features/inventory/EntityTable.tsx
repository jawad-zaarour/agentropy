import { useVirtualizer } from "@tanstack/react-virtual";
import { type KeyboardEvent, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ContextMenu, type MenuItem } from "../../components/ui/ContextMenu";
import { ScopeTag, StatusTag } from "../../components/ui/Tag";
import type { Entity } from "../../lib/api";
import { formatBytes, formatCount, formatTime } from "../../lib/format";

const ROW_HEIGHT = 28;
const PAGE = 12;

// Two layouts: the essential columns, and (when the table itself is wide) project and time too.
const GRID =
  "grid items-center gap-x-3 px-3 grid-cols-[minmax(8rem,1fr)_5.5rem_5.5rem_6.5rem] @4xl:grid-cols-[minmax(12rem,2fr)_5.5rem_minmax(7rem,1.2fr)_5.5rem_10rem_6.5rem]";
const WIDE_ONLY = "hidden @4xl:block";

type SortKey = "name" | "size" | "modified";
interface Sort {
  key: SortKey;
  descending: boolean;
}

interface EntityTableProps {
  label: string;
  entities: Entity[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  filter: string;
  onFilter: (value: string) => void;
  filterRef: RefObject<HTMLInputElement | null>;
  /** Project key -> display name. */
  projectNames: Map<string, string>;
  /** Actions offered for a row: on right-click, the Menu key or Shift+F10. */
  rowActions?: (entity: Entity) => MenuItem[];
  /** Called when Delete is pressed on the selected row. */
  onDeleteKey?: (entity: Entity) => void;
}

function matches(entity: Entity, needle: string, projectName: string): boolean {
  return [entity.name, entity.description ?? "", entity.source.path, projectName, entity.scope, entity.status]
    .join("\n")
    .toLowerCase()
    .includes(needle);
}

function compare(a: Entity, b: Entity, sort: Sort): number {
  let order: number;
  switch (sort.key) {
    case "size":
      order = a.sizeBytes - b.sizeBytes;
      break;
    case "modified":
      order = (lastChange(a) ?? 0) - (lastChange(b) ?? 0);
      break;
    default:
      order = a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
  }
  if (order === 0) {
    order = a.id < b.id ? -1 : 1;
  }
  return sort.descending ? -order : order;
}

const rowDomId = (entityId: string) => `row-${entityId.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

/** When the item last changed. A project has no file of its own, so its last session counts. */
function lastChange(entity: Entity): number | null {
  if (entity.modifiedMs !== null) {
    return entity.modifiedMs;
  }
  const lastActivity = entity.attrs.lastActivity;
  const parsed = typeof lastActivity === "string" ? Date.parse(lastActivity) : Number.NaN;
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * The item list. Only the rows on screen are in the page, so thousands of
 * sessions stay smooth. It is one tab stop: arrow keys move the selection.
 */
export function EntityTable({
  label,
  entities,
  selectedId,
  onSelect,
  filter,
  onFilter,
  filterRef,
  projectNames,
  rowActions,
  onDeleteKey,
}: EntityTableProps) {
  const [sort, setSort] = useState<Sort>({ key: "name", descending: false });
  const [menu, setMenu] = useState<{ x: number; y: number; entity: Entity } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  const closeMenu = useCallback(() => {
    setMenu(null);
    gridRef.current?.focus();
  }, []);

  function openMenu(entity: Entity, x: number, y: number) {
    if (rowActions && rowActions(entity).length > 0) {
      onSelect(entity.id);
      setMenu({ x, y, entity });
    }
  }

  const rows = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const visible = needle
      ? entities.filter((entity) => matches(entity, needle, projectNames.get(entity.project ?? "") ?? ""))
      : entities.slice();
    return visible.sort((a, b) => compare(a, b, sort));
  }, [entities, filter, sort, projectNames]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  });

  const selectedIndex = rows.findIndex((row) => row.id === selectedId);

  // A selection made elsewhere (for example SHOW IN LIST on the map) may be far down the list.
  useEffect(() => {
    if (selectedIndex >= 0) {
      virtualizer.scrollToIndex(selectedIndex);
    }
  }, [selectedIndex, virtualizer]);
  const showsProjects = entities.length > 0 && entities.every((entity) => entity.kind === "project");

  function moveTo(index: number) {
    if (rows.length === 0) {
      return;
    }
    const clamped = Math.min(rows.length - 1, Math.max(0, index));
    onSelect(rows[clamped].id);
    virtualizer.scrollToIndex(clamped);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const current = selectedIndex < 0 ? -1 : selectedIndex;
    const targets: Record<string, number> = {
      ArrowDown: current + 1,
      ArrowUp: current < 0 ? 0 : current - 1,
      PageDown: current + PAGE,
      PageUp: current - PAGE,
      Home: 0,
      End: rows.length - 1,
    };
    if (event.key in targets) {
      event.preventDefault();
      moveTo(targets[event.key]);
      return;
    }
    const selected = selectedIndex >= 0 ? rows[selectedIndex] : null;
    if (!selected) {
      return;
    }
    if (event.key === "Delete" && onDeleteKey) {
      event.preventDefault();
      onDeleteKey(selected);
    } else if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      // The keyboard way to open the row menu: place it at the selected row.
      event.preventDefault();
      const box = document.getElementById(rowDomId(selected.id))?.getBoundingClientRect();
      if (box) {
        openMenu(selected, box.left + 24, box.bottom);
      }
    }
  }

  function toggleSort(key: SortKey) {
    setSort((current) =>
      current.key === key ? { key, descending: !current.descending } : { key, descending: key !== "name" },
    );
  }

  function SortHeader({ column, text, className = "" }: { column: SortKey; text: string; className?: string }) {
    const active = sort.key === column;
    return (
      <div
        role="columnheader"
        aria-sort={active ? (sort.descending ? "descending" : "ascending") : "none"}
        className={className}
      >
        <button type="button" onClick={() => toggleSort(column)} className={active ? "text-fg" : "hover:text-fg"}>
          {text}
          <span aria-hidden="true">{active ? (sort.descending ? " ▼" : " ▲") : ""}</span>
        </button>
      </div>
    );
  }

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-3 border-b border-line px-3 py-1 text-sm">
        <label className="flex min-w-0 flex-1 items-center gap-2">
          <span className="shrink-0 text-dim">
            FILTER<span aria-hidden="true">&gt;</span>
          </span>
          <input
            ref={filterRef}
            type="search"
            value={filter}
            onChange={(event) => onFilter(event.target.value)}
            placeholder="type to narrow the list"
            spellCheck={false}
            autoComplete="off"
            className="min-w-0 flex-1 border-b border-line bg-transparent px-1 text-fg placeholder:text-dim focus-visible:outline-offset-2"
          />
        </label>
        <p className="shrink-0 text-xs text-dim" aria-live="polite">
          {filter.trim() ? `${formatCount(rows.length)} OF ${formatCount(entities.length)}` : `${formatCount(rows.length)} ITEMS`}
        </p>
      </div>

      <div
        ref={gridRef}
        role="grid"
        aria-label={label}
        aria-rowcount={rows.length + 1}
        aria-activedescendant={selectedIndex >= 0 ? rowDomId(rows[selectedIndex].id) : undefined}
        tabIndex={0}
        onKeyDown={onKeyDown}
        className="relative flex min-h-0 flex-1 flex-col text-sm focus-visible:-outline-offset-2 focus-visible:after:pointer-events-none focus-visible:after:absolute focus-visible:after:inset-0 focus-visible:after:border-2 focus-visible:after:border-accent"
      >
        <div role="row" aria-rowindex={1} className={`${GRID} shrink-0 border-b border-line py-1 text-xs text-dim`}>
          <SortHeader column="name" text="NAME" />
          <div role="columnheader">SCOPE</div>
          <div role="columnheader" className={WIDE_ONLY}>
            {showsProjects ? "PATH" : "PROJECT"}
          </div>
          <SortHeader column="size" text="SIZE" className="text-right" />
          <SortHeader column="modified" text="MODIFIED" className={WIDE_ONLY} />
          <div role="columnheader">STATE</div>
        </div>

        <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
          {rows.length === 0 ? (
            <p className="p-3 text-dim">
              [--] {filter.trim() ? `NOTHING MATCHES "${filter.trim()}". PRESS ESC TO CLEAR.` : "NOTHING OF THIS KIND WAS FOUND."}
            </p>
          ) : (
            <div role="rowgroup" style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
              {virtualizer.getVirtualItems().map((item) => {
                const entity = rows[item.index];
                const selected = entity.id === selectedId;
                const isProject = entity.kind === "project";
                return (
                  <div
                    key={entity.id}
                    id={rowDomId(entity.id)}
                    role="row"
                    aria-rowindex={item.index + 2}
                    aria-selected={selected}
                    onClick={() => onSelect(entity.id)}
                    onContextMenu={(event) => {
                      if (rowActions) {
                        event.preventDefault();
                        openMenu(entity, event.clientX, event.clientY);
                      }
                    }}
                    className={`${GRID} absolute top-0 left-0 w-full cursor-pointer ${selected ? "bg-raised font-semibold" : "hover:bg-raised"}`}
                    style={{ height: ROW_HEIGHT, transform: `translateY(${item.start}px)` }}
                  >
                    <div role="gridcell" className="truncate" title={isProject ? entity.source.path : entity.name}>
                      <span aria-hidden="true" className="inline-block w-3 text-accent">
                        {selected ? ">" : ""}
                      </span>
                      {entity.name}
                      {/* Two projects can share a name; when there is no path column, show the path here. */}
                      {isProject && <span className="pl-3 text-xs font-normal text-dim @4xl:hidden">{entity.source.path}</span>}
                    </div>
                    <div role="gridcell">
                      <ScopeTag scope={entity.scope} />
                    </div>
                    <div role="gridcell" className={`${WIDE_ONLY} truncate text-dim`} title={isProject ? entity.source.path : undefined}>
                      {isProject ? entity.source.path : (projectNames.get(entity.project ?? "") ?? "—")}
                    </div>
                    <div role="gridcell" className="text-right whitespace-nowrap">
                      {formatBytes(entity.sizeBytes)}
                    </div>
                    <div role="gridcell" className={`${WIDE_ONLY} whitespace-nowrap text-dim`}>
                      {formatTime(lastChange(entity))}
                    </div>
                    <div role="gridcell">
                      <StatusTag status={entity.status} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {menu && rowActions && (
        <ContextMenu
          label={`Actions for ${menu.entity.name}`}
          x={menu.x}
          y={menu.y}
          items={rowActions(menu.entity)}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}
