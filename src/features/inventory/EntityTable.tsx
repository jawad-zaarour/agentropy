import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Ellipsis, Layers, Search, SearchX, Trash2, X } from "lucide-react";
import { type KeyboardEvent, type RefObject, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useStoredFlag, useWiderThan } from "../../app/hooks";
import { useWorkbench } from "../../app/workbench";
import { Badge, KindTile, ScopeBadge, StatusBadge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState, Kbd } from "../../components/ui/Card";
import { type MenuItem, useMenu } from "../../components/ui/ContextMenu";
import { Segmented, type SegmentOption } from "../../components/ui/Segmented";
import { ToolIcon } from "../../components/ui/ToolIcon";
import type { Entity, Kind, Scope } from "../../lib/api";
import { formatBytes, formatCount, formatRelative, formatTime, KIND_LABEL, plural, SCOPE_LABEL, surfaceLabel } from "../../lib/format";
import { toolsOf } from "../../lib/tools";
import { USAGE_KINDS, type Usage } from "../../lib/usage";
import { hasEveryWord } from "../../lib/words";
import { type Group, type Grouper, groupLines, type Line } from "./grouping";
import {
  compareEntities,
  keepListed,
  lastChange,
  matchesShow,
  parseShow,
  rangeBetween,
  showApplies,
  showChoices,
  showLabel,
  type Sort,
  sortChoices,
  sortId,
  type SortKey,
} from "./shows";

const ROW_HEIGHT = 46;
const GROUP_HEIGHT = 34;
const PAGE = 10;

/** The group every item is in when the list is not grouped. */
const NO_GROUP: Group = { key: "", label: "", detail: null, rank: 0 };

const GRID = "grid items-center gap-x-4 px-4";
/** From this width on, the table has room for every column. */
const WIDE_TABLE = 760;

type ScopeFilter = Scope | "all";

export interface ProjectFilter {
  key: string;
  name: string;
}

interface EntityTableProps {
  kind: Kind;
  entities: Entity[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  filterRef: RefObject<HTMLInputElement | null>;
  /** Project key -> display name. */
  projectNames: Map<string, string>;
  /** Item id -> how much sessions used it. */
  usage: Map<string, Usage>;
  /** Actions offered for a row: on right-click, the Menu key, Shift+F10 or the row's button. */
  rowActions: (entity: Entity) => MenuItem[];
  /** Called when Delete is pressed on the selected row. */
  onDeleteKey?: (entity: Entity) => void;
  /** When given, the list can be grouped by project (and is, unless switched off). */
  grouper?: Grouper;
  /** Only items of this project are listed. */
  projectFilter: ProjectFilter | null;
  onClearProject: () => void;
  /** The order the list opens in, from the address (a `sortChoices` id such as `size-desc`). */
  initialSort?: string | null;
  /** A ready-made narrowing from the address, such as `unused` (see `shows.ts`). */
  show?: string | null;
  onShow?: (show: string | null) => void;
  /** The skills that exist more than once, for the "Duplicated" narrowing. */
  duplicateIds?: ReadonlySet<string>;
  /** Items that another of the same name is used instead of, somewhere: the "Overridden" narrowing. */
  overriddenIds?: ReadonlySet<string>;
  /** Of those, the ones that are never used at all. They are marked in their row. */
  neverUsedIds?: ReadonlySet<string>;
  /** The moment of the scan: what "older than 30 days" is counted from. */
  nowMs?: number;
  /** When given, rows can be ticked and removed together. Called with the ticked items. */
  onDeleteMany?: (entities: Entity[]) => void;
  /** Items with text that was typed in the editor and not saved. */
  draftIds?: ReadonlySet<string>;
  /** What to show when the list has nothing of this kind at all. */
  empty: React.ReactNode;
}

const NO_IDS: ReadonlySet<string> = new Set();

/** A small menu in the list's toolbar: as wide as its words, as tall as the buttons beside it. */
const TOOL_SELECT =
  "h-7 max-w-52 shrink-0 cursor-pointer rounded-md border bg-surface px-1.5 text-xs text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/** Every word typed has to be somewhere in the row, in any order: `app review` finds the skill code-review of the project app. */
function matches(entity: Entity, needle: string, projectName: string): boolean {
  return hasEveryWord(
    [entity.name, entity.description ?? "", entity.source.path, projectName, SCOPE_LABEL[entity.scope], entity.status, entity.consumers.map(surfaceLabel).join(" ")].join("\n"),
    needle,
  );
}

/** The marks of the tools that read an item, with their names for a pointer and for a screen reader. */
function ToolMarks({ entity }: { entity: Entity }) {
  const { tools } = useWorkbench();
  const readers = toolsOf(entity, tools);
  if (readers.length === 0) {
    return null;
  }
  const names = readers.map((reader) => reader.name).join(", ");
  return (
    <span role="img" aria-label={`Read by ${names}`} title={`Read by ${names}`} className="flex shrink-0 items-center gap-0.5 text-dim">
      {readers.map((reader) => (
        <ToolIcon key={reader.id} tool={reader.id} size={12} />
      ))}
    </span>
  );
}

/** The quieter second line of a row: what tells this item apart from its neighbours. */
function secondLine(entity: Entity): string {
  if (entity.kind === "session") {
    const { gitBranch, userMessages, startedFrom } = entity.attrs;
    const parts = [
      typeof gitBranch === "string" && gitBranch ? gitBranch : null,
      typeof userMessages === "number" ? plural(userMessages, "prompt") : null,
      startedFrom === "claude-desktop" ? "started in Claude desktop" : null,
    ].filter((part): part is string => part !== null);
    if (parts.length > 0) {
      return parts.join(" · ");
    }
  }
  if (entity.kind === "plugin") {
    // One plugin can be installed in several places: the place tells its rows apart.
    const { installScope, projectPath, version, marketplace } = entity.attrs;
    const folder = typeof projectPath === "string" ? (projectPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "") : "";
    const place =
      installScope === "project"
        ? `For the project ${folder}`
        : installScope === "local"
          ? `For you alone, in the project ${folder}`
          : installScope === "synced"
            ? "From your account"
            : installScope === "managed"
              ? "From your organisation"
              : "For every project";
    const parts = [place, typeof version === "string" && version ? `version ${version}` : null, typeof marketplace === "string" && marketplace ? marketplace : null];
    return parts.filter((part): part is string => part !== null).join(" · ");
  }
  return entity.description?.trim() || entity.source.path;
}

function isOpenNow(entity: Entity): boolean {
  return entity.attrs.openNow === true || entity.attrs.stillBeingWritten === true;
}

const domId = (prefix: string, key: string) => `${prefix}-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
const lineDomId = (line: Line) => (line.type === "group" ? domId("group", line.group.key) : domId("row", line.entity.id));

/**
 * The item list. Only the rows on screen are in the page, so thousands of
 * sessions stay smooth. It is one tab stop: arrow keys move the selection.
 *
 * With a `grouper`, items are listed under a header per project. A header can
 * be closed and opened: click it, or move onto it and press Enter.
 */
export function EntityTable({
  kind,
  entities,
  selectedId,
  onSelect,
  filterRef,
  projectNames,
  usage,
  rowActions,
  onDeleteKey,
  grouper,
  projectFilter,
  onClearProject,
  initialSort = null,
  show: showText = null,
  onShow,
  duplicateIds = NO_IDS,
  overriddenIds = NO_IDS,
  neverUsedIds = NO_IDS,
  nowMs,
  onDeleteMany,
  draftIds = NO_IDS,
  empty,
}: EntityTableProps) {
  const { tools, tool } = useWorkbench();
  // With one tool chosen every row is that tool's: the marks would say nothing.
  const showTools = tools.length > 1 && tool === null;
  const label = KIND_LABEL[kind];
  const [tableRef, wide] = useWiderThan<HTMLDivElement>(WIDE_TABLE);

  // Conversations are looked up by recency; everything else by name.
  const [sort, setSort] = useState<Sort>(
    () =>
      sortChoices(kind).find((choice) => choice.id === initialSort)?.sort ??
      (kind === "session" ? { key: "modified", descending: true } : { key: "name", descending: false }),
  );
  const [filter, setFilter] = useState("");
  const [scope, setScope] = useState<ScopeFilter>("all");
  const [grouped, setGrouped] = useStoredFlag("groupLists", true);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  // The keyboard cursor can rest on a group header. It is remembered together
  // with the selection it was set under, so a selection made elsewhere wins.
  const [onHeader, setOnHeader] = useState<{ key: string; selectedId: string | null } | null>(null);
  // Rows ticked for an action on several at once, and where a Shift+click starts from.
  const [checked, setChecked] = useState<ReadonlySet<string>>(NO_IDS);
  const [anchor, setAnchor] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const menu = useMenu();
  const selectable = onDeleteMany !== undefined;

  // Typing stays instant; the list catches up when the browser has time.
  const needle = useDeferredValue(filter).trim().toLowerCase();

  const scopes = useMemo(() => {
    const present = new Set(entities.map((entity) => entity.scope));
    return (Object.keys(SCOPE_LABEL) as Scope[]).filter((value) => present.has(value));
  }, [entities]);
  const activeScope: ScopeFilter = scope !== "all" && scopes.includes(scope) ? scope : "all";

  // The ready-made narrowing, when it means something for this kind of item.
  const parsedShow = parseShow(showText);
  const show = parsedShow !== null && showApplies(kind, parsedShow) ? parsedShow : null;
  const showContext = useMemo(
    () => ({ usage, duplicateIds, overriddenIds, nowMs: nowMs ?? Date.now() }),
    [usage, duplicateIds, overriddenIds, nowMs],
  );
  const shows = useMemo(() => showChoices(kind, entities, showContext, show), [kind, entities, showContext, show]);

  const rows = useMemo(() => {
    const visible = entities.filter(
      (entity) =>
        (activeScope === "all" || entity.scope === activeScope) &&
        (projectFilter === null || entity.project === projectFilter.key) &&
        (show === null || matchesShow(entity, show, showContext)) &&
        (needle === "" || matches(entity, needle, projectNames.get(entity.project ?? "") ?? "")),
    );
    return visible.sort((a, b) => compareEntities(a, b, sort, usage));
  }, [entities, activeScope, projectFilter, show, showContext, needle, sort, projectNames, usage]);

  // A tick belongs to a row that is listed. When a filter, a search or a
  // rescan takes the row out of the list, its tick goes with it: it would
  // otherwise come back, still ticked, once the filter is cleared.
  const [tickedIn, setTickedIn] = useState(rows);
  if (tickedIn !== rows) {
    setTickedIn(rows);
    const still = keepListed(checked, rows);
    if (still !== checked) {
      setChecked(still);
    }
  }

  // Only rows that are listed count as ticked: what an action would touch is
  // what the list shows, never something a filter has put out of sight.
  const picked = useMemo(() => (checked.size === 0 ? [] : rows.filter((entity) => checked.has(entity.id))), [rows, checked]);
  const pickedBytes = picked.reduce((sum, entity) => sum + entity.sizeBytes, 0);
  const allPicked = rows.length > 0 && picked.length === rows.length;

  function tick(entity: Entity, range: boolean) {
    // A range runs over the rows as they are listed: grouped by project, they
    // are not in the order of the sort alone.
    const listed = lines.flatMap((line) => (line.type === "item" ? [line.entity.id] : []));
    const ids = range && anchor !== null ? rangeBetween(listed, anchor, entity.id) : [entity.id];
    setChecked((before) => {
      const next = new Set(before);
      // A range takes the state the clicked row is about to get.
      const on = !before.has(entity.id);
      for (const id of ids) {
        if (on) {
          next.add(id);
        } else {
          next.delete(id);
        }
      }
      return next;
    });
    setAnchor(entity.id);
  }

  function tickAll(on: boolean) {
    setChecked(on ? new Set(rows.map((row) => row.id)) : NO_IDS);
    setAnchor(null);
  }

  // One project selected: its header would only repeat the filter chip.
  const grouping = grouper !== undefined && grouped && projectFilter === null;
  const lines: Line[] = useMemo(
    () =>
      grouper && grouping
        ? groupLines(rows, grouper, collapsed)
        : rows.map((entity) => ({ type: "item", entity, group: NO_GROUP })),
    [rows, grouper, grouping, collapsed],
  );
  const groupCount = grouping ? lines.filter((line) => line.type === "group").length : 0;

  // A column earns its place: no Scope when everything has the same one, no
  // Project when the group headers already say it. Conversations are found by
  // date, so their Modified column stays even when the table is narrow.
  const columnsShown = {
    scope: scopes.length > 1,
    project: wide && !grouping && projectFilter === null && kind !== "plugin",
    used: wide && USAGE_KINDS.has(kind),
    modified: wide || kind === "session",
  };
  const columns = {
    gridTemplateColumns: [
      selectable ? "1rem" : null,
      "minmax(0,1fr)",
      columnsShown.scope ? "4.75rem" : null,
      columnsShown.project ? "minmax(0,9rem)" : null,
      columnsShown.used ? "6rem" : null,
      "5rem",
      columnsShown.modified ? "6.5rem" : null,
      "1.5rem",
    ]
      .filter(Boolean)
      .join(" "),
  };

  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => (lines[index].type === "group" ? GROUP_HEIGHT : ROW_HEIGHT),
    overscan: 10,
  });

  // Row heights differ by type, so a changed list has to be measured again.
  useEffect(() => {
    virtualizer.measure();
  }, [lines, virtualizer]);

  const selectedIndex = lines.findIndex((line) => line.type === "item" && line.entity.id === selectedId);
  const headerKey = onHeader !== null && onHeader.selectedId === selectedId ? onHeader.key : null;
  const headerIndex = headerKey === null ? -1 : lines.findIndex((line) => line.type === "group" && line.group.key === headerKey);
  // Where the keyboard is: a header, or else the selected item.
  const cursor = headerIndex >= 0 ? headerIndex : selectedIndex;

  // A selection made elsewhere (for example "Show in list" on the map) may be far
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

  function select(entity: Entity) {
    setOnHeader(null);
    onSelect(entity.id);
  }

  function openMenu(entity: Entity, x: number, y: number) {
    select(entity);
    menu.openAt(x, y, `Actions for ${entity.name}`, rowActions(entity));
  }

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
    if (Object.hasOwn(targets, event.key)) {
      event.preventDefault();
      moveTo(targets[event.key]);
      return;
    }
    if (selectable && event.key.toLowerCase() === "a" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      tickAll(true);
      return;
    }
    if (event.key === "Escape" && picked.length > 0) {
      event.preventDefault();
      tickAll(false);
      return;
    }
    if (event.key === "Delete" && onDeleteMany && picked.length > 0) {
      event.preventDefault();
      onDeleteMany(picked);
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
    if (event.key === " " && selectable) {
      event.preventDefault();
      tick(selected, event.shiftKey);
    } else if (event.key === "ArrowLeft" && grouping) {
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
        openMenu(selected, box.left + 32, box.bottom - 6);
      }
    }
  }

  function toggleSort(key: SortKey) {
    setSort((current) => (current.key === key ? { key, descending: !current.descending } : { key, descending: key !== "name" }));
  }

  function sortHeader(column: SortKey, text: string, className = "") {
    const active = sort.key === column;
    const Arrow = sort.descending ? ArrowDown : ArrowUp;
    return (
      <div role="columnheader" aria-sort={active ? (sort.descending ? "descending" : "ascending") : "none"} className={className}>
        <button
          type="button"
          onClick={() => toggleSort(column)}
          className={`inline-flex items-center gap-1 rounded-sm ${active ? "text-fg" : "hover:text-fg"}`}
        >
          {text}
          {active && <Arrow size={11} aria-hidden="true" />}
        </button>
      </div>
    );
  }

  const scopeOptions: SegmentOption<ScopeFilter>[] = [
    { value: "all", label: "All" },
    ...scopes.map((value) => ({ value, label: SCOPE_LABEL[value] })),
  ];
  const narrowed = needle !== "" || activeScope !== "all" || projectFilter !== null || show !== null;
  const sorts = sortChoices(kind);
  const summary = narrowed ? `${formatCount(rows.length)} of ${formatCount(entities.length)}` : plural(rows.length, "item");

  function clearFilters() {
    setFilter("");
    setScope("all");
    onShow?.(null);
    onClearProject();
  }

  return (
    <div ref={tableRef} className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-2.5">
        <label className="flex h-8 min-w-0 flex-1 basis-52 items-center gap-2 rounded-md border border-line-strong bg-surface px-2.5 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent">
          <Search size={14} aria-hidden="true" className="shrink-0 text-dim" />
          <input
            ref={filterRef}
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && filter !== "") {
                event.stopPropagation();
                setFilter("");
              }
            }}
            placeholder={`Filter ${label.toLowerCase()}`}
            aria-label={`Filter ${label.toLowerCase()}`}
            spellCheck={false}
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-fg placeholder:text-dim focus:outline-none"
          />
          {filter === "" ? <Kbd>/</Kbd> : null}
        </label>

        {scopes.length > 1 && <Segmented label="Scope" value={activeScope} onChange={setScope} options={scopeOptions} size="sm" />}

        {projectFilter && (
          <button
            type="button"
            onClick={onClearProject}
            title="Show every project again"
            className="inline-flex h-7 max-w-56 shrink-0 items-center gap-1.5 rounded-md bg-accent-soft px-2 text-xs font-medium text-accent"
          >
            <span className="truncate">Project: {projectFilter.name}</span>
            <X size={12} aria-hidden="true" className="shrink-0" />
            <span className="sr-only">Remove this filter</span>
          </button>
        )}

        {grouper && projectFilter === null && (
          <button
            type="button"
            aria-pressed={grouped}
            onClick={() => {
              setGrouped(!grouped);
              setOnHeader(null);
            }}
            title="List items under the project they belong to"
            className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors duration-150 ${
              grouped ? "bg-raised text-fg" : "text-dim hover:bg-raised hover:text-fg"
            }`}
          >
            <Layers size={13} aria-hidden="true" />
            Group by project
          </button>
        )}

        {onShow && shows.length > 0 && (
          <select
            aria-label="Show"
            title="Narrow the list"
            value={show ?? ""}
            onChange={(event) => onShow(event.target.value === "" ? null : event.target.value)}
            className={`${TOOL_SELECT} ${show ? "border-accent" : "border-line-strong"}`}
          >
            <option value="">Show everything</option>
            {shows.map((choice) => (
              <option key={choice.show} value={choice.show}>
                {choice.label}
              </option>
            ))}
          </select>
        )}

        {/* Every order, at any width: the column headers below only sort the columns that fit. */}
        <select
          aria-label="Sort by"
          title="Sort the list"
          value={sortId(sort)}
          onChange={(event) => {
            const choice = sorts.find((other) => other.id === event.target.value);
            if (choice) {
              setSort(choice.sort);
            }
          }}
          className={`${TOOL_SELECT} border-line-strong`}
        >
          {sorts.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.label}
            </option>
          ))}
        </select>

        <p className="ml-auto shrink-0 text-xs text-dim" aria-live="polite">
          {summary}
          {grouping && groupCount > 0 ? ` in ${plural(groupCount, "group")}` : ""}
        </p>
      </div>

      {show !== null && (
        <p className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-accent-soft/40 px-4 py-1.5 text-xs">
          <span>
            Showing only: <strong className="font-medium">{showLabel(show)}</strong>
            {show === "unused" && <span className="text-dim"> (older transcripts carry no marks, so this is a hint, not proof)</span>}
          </span>
          <button type="button" onClick={() => onShow?.(null)} className="text-accent underline underline-offset-2">
            Show everything
          </button>
        </p>
      )}

      {onDeleteMany && picked.length > 0 && (
        <div
          role="toolbar"
          aria-label="Ticked items"
          className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-raised px-4 py-1.5 text-xs"
        >
          <p aria-live="polite" className="font-medium">
            {formatCount(picked.length)} ticked
            {pickedBytes > 0 ? ` · ${formatBytes(pickedBytes)}` : ""}
          </p>
          <Button size="sm" variant="danger" icon={Trash2} onClick={() => onDeleteMany(picked)}>
            Delete {formatCount(picked.length)}…
          </Button>
          <Button size="sm" variant="ghost" onClick={() => tickAll(false)}>
            Clear
          </Button>
          <span className="ml-auto hidden text-dim @2xl:inline">Shift+click ticks a range</span>
        </div>
      )}

      <div
        ref={gridRef}
        role="grid"
        aria-label={label}
        aria-rowcount={lines.length + 1}
        aria-activedescendant={cursor >= 0 ? lineDomId(lines[cursor]) : undefined}
        tabIndex={0}
        onKeyDown={onKeyDown}
        className="flex min-h-0 flex-1 flex-col focus-visible:-outline-offset-2"
      >
        <div role="row" aria-rowindex={1} style={columns} className={`${GRID} shrink-0 border-b border-line py-2 text-xs text-dim`}>
          {selectable && (
            <div role="columnheader" className="flex items-center">
              <input
                type="checkbox"
                tabIndex={-1}
                checked={allPicked}
                ref={(box) => {
                  if (box) {
                    box.indeterminate = picked.length > 0 && !allPicked;
                  }
                }}
                onChange={(event) => tickAll(event.target.checked)}
                aria-label={allPicked ? "Untick every listed item" : `Tick all ${formatCount(rows.length)} listed items`}
                title="Tick every listed item"
                className="h-3.5 w-3.5"
              />
            </div>
          )}
          {sortHeader("name", "Name")}
          {columnsShown.scope && <div role="columnheader">Scope</div>}
          {columnsShown.project && <div role="columnheader">Project</div>}
          {columnsShown.used && sortHeader("used", "Used")}
          {sortHeader("size", "Size", "text-right")}
          {columnsShown.modified && sortHeader("modified", "Modified")}
          <div role="columnheader">
            <span className="sr-only">Actions</span>
          </div>
        </div>

        <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
          {entities.length === 0 ? (
            empty
          ) : lines.length === 0 ? (
            <EmptyState icon={SearchX} title="Nothing matches">
              <p>No {label.toLowerCase()} match the current filters.</p>
              <button type="button" onClick={clearFilters} className="mt-2 text-accent underline underline-offset-2">
                Clear filters
              </button>
            </EmptyState>
          ) : (
            <div role="rowgroup" style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
              {virtualizer.getVirtualItems().map((item) => {
                const line = lines[item.index];
                const position = { height: item.size, transform: `translateY(${item.start}px)` };
                if (line.type === "group") {
                  const { group } = line;
                  const here = item.index === cursor;
                  const Chevron = line.collapsed ? ChevronRight : ChevronDown;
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
                      className={`absolute top-0 left-0 flex w-full cursor-pointer items-center border-b border-line px-4 text-xs ${
                        here ? "bg-raised" : "bg-bg hover:bg-raised"
                      }`}
                      style={position}
                    >
                      <div role="gridcell" className="flex min-w-0 flex-1 items-center gap-x-2">
                        {/* Not a tab stop: the grid is one. With the keyboard, move here and press Enter. */}
                        <button type="button" tabIndex={-1} aria-expanded={!line.collapsed} className="flex min-w-0 items-center gap-x-1.5 font-semibold">
                          <Chevron size={13} aria-hidden="true" className="shrink-0 text-dim" />
                          <span className="truncate text-[13px]">{group.label}</span>
                        </button>
                        {group.detail && <span className="hidden min-w-0 truncate text-dim @2xl:block">{group.detail}</span>}
                        <span className="ml-auto shrink-0 text-dim">
                          {plural(line.count, "item")}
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
                const used = usage.get(entity.id);
                const changed = lastChange(entity);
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
                      event.preventDefault();
                      openMenu(entity, event.clientX, event.clientY);
                    }}
                    className={`group/row ${GRID} absolute top-0 left-0 w-full cursor-pointer border-b border-line/60 ${
                      selected ? "bg-accent-soft/60 shadow-[inset_2px_0_0_var(--accent)]" : "hover:bg-raised/70"
                    }`}
                    style={{ ...position, ...columns }}
                  >
                    {selectable && (
                      <div role="gridcell" className="flex items-center">
                        {/* Not a tab stop: the grid is one. With the keyboard, Space ticks the row. */}
                        <input
                          type="checkbox"
                          tabIndex={-1}
                          checked={checked.has(entity.id)}
                          onClick={(event) => {
                            event.stopPropagation();
                            tick(entity, event.shiftKey);
                          }}
                          onChange={() => undefined}
                          aria-label={`Tick ${entity.name}`}
                          className="h-3.5 w-3.5"
                        />
                      </div>
                    )}
                    <div role="gridcell" className="flex min-w-0 items-center gap-2.5">
                      <KindTile kind={entity.kind} scope={entity.scope} size="sm" />
                      <div className="min-w-0 flex-1 leading-tight">
                        <p className="flex min-w-0 items-center gap-1.5">
                          <span className={`truncate ${selected ? "font-semibold" : "font-medium"}`}>{entity.name}</span>
                          {showTools && <ToolMarks entity={entity} />}
                          {draftIds.has(entity.id) && <Badge tone="warn">Unsaved</Badge>}
                          {neverUsedIds.has(entity.id) && (
                            <span title="Another item of the same name is used instead of this one">
                              <Badge tone="warn">Overridden</Badge>
                            </span>
                          )}
                          <StatusBadge status={entity.status} />
                          {isOpenNow(entity) && <Badge tone="success">Open now</Badge>}
                          {entity.sensitive && <Badge tone="warn">Sensitive</Badge>}
                        </p>
                        <p className="truncate text-xs text-dim" title={secondLine(entity)}>
                          {secondLine(entity)}
                        </p>
                      </div>
                    </div>
                    {columnsShown.scope && (
                      <div role="gridcell">
                        <ScopeBadge scope={entity.scope} />
                      </div>
                    )}
                    {columnsShown.project && (
                      <div role="gridcell" className="truncate text-xs text-dim">
                        {projectNames.get(entity.project ?? "") ?? "—"}
                      </div>
                    )}
                    {columnsShown.used && (
                      <div
                        role="gridcell"
                        className={`text-xs whitespace-nowrap ${used ? "" : "text-dim"}`}
                        title={used ? `${formatCount(used.uses)} uses recorded in session transcripts` : "No use recorded in session transcripts"}
                      >
                        {used ? plural(used.sessions, "session") : "—"}
                      </div>
                    )}
                    <div role="gridcell" className="text-right text-xs whitespace-nowrap">
                      {entity.sizeBytes > 0 ? formatBytes(entity.sizeBytes) : <span className="text-dim">—</span>}
                    </div>
                    {columnsShown.modified && (
                      <div role="gridcell" className="text-xs whitespace-nowrap text-dim" title={formatTime(changed)}>
                        {formatRelative(changed)}
                      </div>
                    )}
                    <div role="gridcell" className="flex justify-end">
                      {/* For the mouse. With the keyboard: Shift+F10, or the buttons in the detail pane. */}
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-hidden="true"
                        title="Actions"
                        onClick={(event) => {
                          event.stopPropagation();
                          const box = event.currentTarget.getBoundingClientRect();
                          openMenu(entity, box.right - 220, box.bottom + 4);
                        }}
                        className={`grid h-6 w-6 place-items-center rounded-md text-dim hover:bg-fg/10 hover:text-fg ${
                          selected ? "opacity-100" : "opacity-0 group-hover/row:opacity-100"
                        }`}
                      >
                        <Ellipsis size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {menu.element}
    </div>
  );
}
