import { useVirtualizer } from "@tanstack/react-virtual";
import { type KeyboardEvent, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ContextMenu, type MenuItem } from "../../components/ui/ContextMenu";
import { ScopeTag, StatusTag } from "../../components/ui/Tag";
import type { Entity } from "../../lib/api";
import { formatBytes, formatCount, formatTime } from "../../lib/format";
import { type Group, type Grouper, groupLines, type Line } from "./grouping";

const ROW_HEIGHT = 28;
const PAGE = 12;
const COLUMNS = 6;

// Two layouts: the essential columns, and (when the table itself is wide) project and time too.
const GRID =
  "grid items-center gap-x-3 px-3 grid-cols-[minmax(8rem,1fr)_5.5rem_5.5rem_6.5rem] @4xl:grid-cols-[minmax(12rem,2fr)_5.5rem_minmax(7rem,1.2fr)_5.5rem_10rem_6.5rem]";
const WIDE_ONLY = "hidden @4xl:block";

const GROUPED_KEY = "agentropy.groupLists";
/** The group every item is in when the list is not grouped. */
const NO_GROUP: Group = { key: "", label: "", detail: null, rank: 0 };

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
  /** When given, the list can be grouped by project (and is, unless switched off). */
  grouper?: Grouper;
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

const domId = (prefix: string, key: string) => `${prefix}-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
const lineDomId = (line: Line) => (line.type === "group" ? domId("group", line.group.key) : domId("row", line.entity.id));

/** When the item last changed. A project has no file of its own, so its last session counts. */
function lastChange(entity: Entity): number | null {
  if (entity.modifiedMs !== null) {
    return entity.modifiedMs;
  }
  const lastActivity = entity.attrs.lastActivity;
  const parsed = typeof lastActivity === "string" ? Date.parse(lastActivity) : Number.NaN;
  return Number.isNaN(parsed) ? null : parsed;
}

function loadGrouped(): boolean {
  try {
    return window.localStorage.getItem(GROUPED_KEY) !== "off";
  } catch {
    return true;
  }
}

function saveGrouped(grouped: boolean) {
  try {
    window.localStorage.setItem(GROUPED_KEY, grouped ? "on" : "off");
  } catch {
    // Not persisted; nothing else to do.
  }
}

/**
 * The item list. Only the rows on screen are in the page, so thousands of
 * sessions stay smooth. It is one tab stop: arrow keys move the selection.
 *
 * With a `grouper`, items are listed under a header per project. A header can
 * be closed and opened: click it, or move onto it and press Enter.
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
  grouper,
}: EntityTableProps) {
  const [sort, setSort] = useState<Sort>({ key: "name", descending: false });
  const [menu, setMenu] = useState<{ x: number; y: number; entity: Entity } | null>(null);
  const [grouped, setGrouped] = useState<boolean>(loadGrouped);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  // The keyboard cursor can rest on a group header. It is remembered together
  // with the selection it was set under, so a selection made elsewhere wins.
  const [onHeader, setOnHeader] = useState<{ key: string; selectedId: string | null } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  const closeMenu = useCallback(() => {
    setMenu(null);
    gridRef.current?.focus();
  }, []);

  function select(entity: Entity) {
    setOnHeader(null);
    onSelect(entity.id);
  }

  function openMenu(entity: Entity, x: number, y: number) {
    if (rowActions && rowActions(entity).length > 0) {
      select(entity);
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

  const grouping = grouper !== undefined && grouped;
  const lines: Line[] = useMemo(
    () =>
      grouper && grouped
        ? groupLines(rows, grouper, collapsed)
        : rows.map((entity) => ({ type: "item", entity, group: NO_GROUP })),
    [rows, grouper, grouped, collapsed],
  );
  const groupCount = grouping ? lines.filter((line) => line.type === "group").length : 0;

  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  });

  const selectedIndex = lines.findIndex((line) => line.type === "item" && line.entity.id === selectedId);
  const headerKey = onHeader !== null && onHeader.selectedId === selectedId ? onHeader.key : null;
  const headerIndex = headerKey === null ? -1 : lines.findIndex((line) => line.type === "group" && line.group.key === headerKey);
  // Where the keyboard is: a header, or else the selected item.
  const cursor = headerIndex >= 0 ? headerIndex : selectedIndex;
  const showsProjects = entities.length > 0 && entities.every((entity) => entity.kind === "project");

  // A selection made elsewhere (for example SHOW IN LIST on the map) may be far
  // down the list: bring it into view, once. Later the row can move (a group
  // above it closes, the sort changes) and the list must not jump after it.
  const broughtIntoView = useRef<string | null>(null);
  useEffect(() => {
    if (broughtIntoView.current === selectedId) {
      return;
    }
    broughtIntoView.current = selectedId;
    if (selectedIndex >= 0) {
      virtualizer.scrollToIndex(selectedIndex);
    }
  }, [selectedId, selectedIndex, virtualizer]);

  function moveTo(index: number) {
    if (lines.length === 0) {
      return;
    }
    const clamped = Math.min(lines.length - 1, Math.max(0, index));
    const line = lines[clamped];
    if (line.type === "group") {
      setOnHeader({ key: line.group.key, selectedId });
    } else {
      select(line.entity);
    }
    virtualizer.scrollToIndex(clamped);
  }

  function setClosed(key: string, closed: boolean) {
    setCollapsed((before) => {
      const next = new Set(before);
      if (closed) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return next;
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const targets: Record<string, number> = {
      ArrowDown: cursor + 1,
      ArrowUp: cursor < 0 ? 0 : cursor - 1,
      PageDown: cursor + PAGE,
      PageUp: cursor - PAGE,
      Home: 0,
      End: lines.length - 1,
    };
    if (event.key in targets) {
      event.preventDefault();
      moveTo(targets[event.key]);
      return;
    }
    const line = cursor >= 0 ? lines[cursor] : null;
    if (!line) {
      return;
    }
    if (line.type === "group") {
      const toggles = event.key === "Enter" || event.key === " ";
      if (toggles || (event.key === "ArrowLeft" && !line.collapsed) || (event.key === "ArrowRight" && line.collapsed)) {
        event.preventDefault();
        setClosed(line.group.key, !line.collapsed);
      }
      return;
    }
    const selected = line.entity;
    if (event.key === "ArrowLeft" && grouping) {
      // From an item to the header of its group.
      event.preventDefault();
      moveTo(lines.findIndex((other) => other.type === "group" && other.group.key === line.group.key));
    } else if (event.key === "Delete" && onDeleteKey) {
      event.preventDefault();
      onDeleteKey(selected);
    } else if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      // The keyboard way to open the row menu: place it at the selected row.
      event.preventDefault();
      const box = document.getElementById(lineDomId(line))?.getBoundingClientRect();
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

  const count = filter.trim() ? `${formatCount(rows.length)} OF ${formatCount(entities.length)}` : `${formatCount(rows.length)} ITEMS`;

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 border-b border-line px-3 py-1 text-sm">
        <label className="flex min-w-0 flex-1 basis-48 items-center gap-2">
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
        {grouper && (
          // The words carry the state; the box is decoration.
          <button
            type="button"
            aria-pressed={grouped}
            onClick={() => {
              saveGrouped(!grouped);
              setGrouped(!grouped);
              setOnHeader(null);
            }}
            className="min-h-6 shrink-0 px-1 text-xs hover:bg-raised"
          >
            <span aria-hidden="true">{grouped ? "[x] " : "[ ] "}</span>GROUP BY PROJECT
          </button>
        )}
        <p className="shrink-0 text-xs text-dim" aria-live="polite">
          {count}
          {grouping && groupCount > 0 ? ` IN ${formatCount(groupCount)} ${groupCount === 1 ? "GROUP" : "GROUPS"}` : ""}
        </p>
      </div>

      <div
        ref={gridRef}
        role="grid"
        aria-label={label}
        aria-rowcount={lines.length + 1}
        aria-activedescendant={cursor >= 0 ? lineDomId(lines[cursor]) : undefined}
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
          {lines.length === 0 ? (
            <p className="p-3 text-dim">
              [--] {filter.trim() ? `NOTHING MATCHES "${filter.trim()}". PRESS ESC TO CLEAR.` : "NOTHING OF THIS KIND WAS FOUND."}
            </p>
          ) : (
            <div role="rowgroup" style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
              {virtualizer.getVirtualItems().map((item) => {
                const line = lines[item.index];
                const position = { height: ROW_HEIGHT, transform: `translateY(${item.start}px)` };
                if (line.type === "group") {
                  const { group } = line;
                  const here = item.index === cursor;
                  return (
                    <div
                      key={`group:${group.key}`}
                      id={lineDomId(line)}
                      role="row"
                      data-line="group"
                      aria-rowindex={item.index + 2}
                      onClick={() => {
                        setOnHeader({ key: group.key, selectedId });
                        setClosed(group.key, !line.collapsed);
                      }}
                      className={`absolute top-0 left-0 flex w-full cursor-pointer items-center border-t border-line px-3 text-xs ${here ? "bg-raised" : "hover:bg-raised"}`}
                      style={position}
                    >
                      <div role="gridcell" aria-colspan={COLUMNS} className="flex min-w-0 flex-1 items-center gap-x-3">
                        <span aria-hidden="true" className="w-3 shrink-0 text-accent">
                          {here ? ">" : ""}
                        </span>
                        {/* Not a tab stop: the grid is one. With the keyboard, move here and press Enter. */}
                        <button type="button" tabIndex={-1} aria-expanded={!line.collapsed} className="flex min-w-0 items-center gap-x-2 font-semibold">
                          <span aria-hidden="true">{line.collapsed ? "+" : "−"}</span>
                          <span className="truncate text-sm">{group.label}</span>
                        </button>
                        {group.detail && <span className="hidden min-w-0 truncate text-dim @2xl:block">{group.detail}</span>}
                        <span className="ml-auto shrink-0 text-dim">
                          {formatCount(line.count)} {line.count === 1 ? "ITEM" : "ITEMS"}
                          {/* Hooks and servers are entries in a file: they have no size of their own. */}
                          {line.bytes > 0 && (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span className="sr-only">, </span>
                              {formatBytes(line.bytes)}
                            </>
                          )}
                        </span>
                      </div>
                    </div>
                  );
                }
                const entity = line.entity;
                const selected = entity.id === selectedId;
                const here = item.index === cursor;
                const isProject = entity.kind === "project";
                return (
                  <div
                    key={entity.id}
                    id={lineDomId(line)}
                    role="row"
                    data-line="item"
                    aria-rowindex={item.index + 2}
                    aria-selected={selected}
                    onClick={() => select(entity)}
                    onContextMenu={(event) => {
                      if (rowActions) {
                        event.preventDefault();
                        openMenu(entity, event.clientX, event.clientY);
                      }
                    }}
                    className={`${GRID} absolute top-0 left-0 w-full cursor-pointer ${selected ? "bg-raised font-semibold" : "hover:bg-raised"}`}
                    style={position}
                  >
                    <div role="gridcell" className={`truncate ${grouping ? "pl-3" : ""}`} title={isProject ? entity.source.path : entity.name}>
                      <span aria-hidden="true" className="inline-block w-3 text-accent">
                        {selected && here ? ">" : ""}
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
