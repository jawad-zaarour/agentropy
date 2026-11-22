import { ArrowUpRight, Boxes, ChevronRight, FoldVertical, FolderGit2, Globe, List, Minus, Monitor, Plus, Search } from "lucide-react";
import { type KeyboardEvent, memo, type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listOf } from "../../app/routes";
import { useWorkbench, type Workbench } from "../../app/workbench";
import { IconTile, KindTile, SCOPE_TONE, StatusBadge } from "../../components/ui/Badge";
import { Button, IconButton } from "../../components/ui/Button";
import { Card, Eyebrow } from "../../components/ui/Card";
import { type MenuController, type MenuItem, useMenu } from "../../components/ui/ContextMenu";
import { Segmented, type SegmentOption } from "../../components/ui/Segmented";
import type { Inventory, Scope } from "../../lib/api";
import { formatCount, KIND_LABEL, plural, SCOPE_LABEL } from "../../lib/format";
import { KIND_META } from "../../lib/kinds";
import { USAGE_KINDS, type Usage } from "../../lib/usage";
import { DetailPane } from "../inventory/DetailPane";
import { addActions, entityActions } from "../inventory/entityActions";
import { layoutTree, NODE_HEIGHT, type Placed, stepVertical } from "./layout";
import {
  buildIndex,
  childrenOf,
  findJumpTarget,
  initialExpanded,
  locateEntity,
  type MapIndex,
  type MapNode,
  nearestShowing,
  nextLimit,
  passesLens,
  pathTo,
  rootNode,
  type UsageLens,
  usageTally,
  visibleTree,
} from "./model";

interface MapViewProps {
  inventory: Inventory;
  /** The item the map is centred on, or null for the whole machine. */
  focusId: string | null;
  onFocus: (entityId: string | null) => void;
  usage: Map<string, Usage>;
  reloadToken: number;
  /** An item to bring into view: one that was just created, or one sent here from a list. */
  revealId: string | null;
  onRevealed: () => void;
}

const ZOOMS = [50, 67, 80, 100, 125] as const;

// Scope colours match the badges used in lists: Global is neutral, a project
// is blue, Local is teal, a plugin is violet. The scope is always written out
// as well.
const SCOPE_VAR: Record<Scope, string> = {
  managed: "var(--fg-dim)",
  user: "var(--fg)",
  project: "var(--accent)",
  "project-local": "var(--teal)",
  plugin: "var(--violet)",
  builtin: "var(--fg-dim)",
};

/** What the map looked like the last time each root was shown, so coming back does not start over. */
interface Remembered {
  expanded: Set<string>;
  limits: Map<string, number>;
  selectedId: string;
}
const remembered = new Map<string, Remembered>();
/** The lens is a way of looking at the map, not at one root: it stays when the map is centred elsewhere. */
let rememberedLens: UsageLens = "all";

const LENS_KINDS = "skills, subagents, MCP servers and plugins";

const LENS_OPTIONS: SegmentOption<UsageLens>[] = [
  { value: "all", label: "All", title: "Draw every item" },
  { value: "used", label: "Used", title: `Only the ${LENS_KINDS} that a session transcript shows being used` },
  {
    value: "unrecorded",
    label: "No recorded use",
    title: `Only the ${LENS_KINDS} that no transcript shows being used. Older transcripts carry no marks, so this is not the same as never used.`,
  },
];

/** The shape of a node says what it is: an item, a link to one, or something that is not on this machine. */
function frameOf(node: MapNode): string {
  switch (node.type) {
    case "root":
      return "border-2 border-fg bg-surface shadow-card";
    case "section":
      return "border border-line bg-surface shadow-card";
    case "group":
      return "border border-transparent bg-raised";
    case "entity":
      return "border border-line bg-surface shadow-card";
    case "ref":
      return "border border-dashed border-line-strong bg-surface";
    case "ghost":
      return "border border-dotted border-line-strong bg-bg";
    case "more":
      return "border border-dashed border-accent/60 bg-accent-soft/50";
    case "note":
      return "border border-transparent";
  }
}

/** The menu for a node: what can be done with its item, then what can be added there. */
function nodeMenu(node: MapNode, index: MapIndex, bench: Workbench, focusId: string | null, onFocus: (id: string) => void): MenuItem[] {
  const entity = node.entityId === null ? undefined : index.byId.get(node.entityId);
  const items: MenuItem[] = entity
    ? entityActions(entity, bench, { place: "map", onFocusMap: entity.id === focusId ? undefined : () => onFocus(entity.id) })
    : [];
  if (node.addTarget) {
    const adds = addActions(node.addTarget, bench, node.addKind ?? undefined);
    if (items.length === 0) {
      return adds;
    }
    // Keep removal last: additions go before it.
    const removeAt = items.findIndex((item) => item.tone === "danger");
    const at = removeAt === -1 ? items.length : removeAt;
    return [...items.slice(0, at), ...adds.map((item, i) => (i === 0 ? { ...item, separated: true } : { ...item, separated: false })), ...items.slice(at)];
  }
  return items;
}

interface NodeBoxProps {
  spot: Placed;
  index: MapIndex;
  selected: boolean;
  register: (id: string, element: HTMLDivElement | null) => void;
  onPick: (id: string) => void;
  onToggle: (id: string) => void;
  onAdd: (id: string, anchor: HTMLElement) => void;
  onMenu: (id: string, x: number, y: number) => void;
}

/** One box on the map. Memoised: moving the selection redraws two boxes, not all of them. */
const NodeBox = memo(function NodeBox({ spot, index, selected, register, onPick, onToggle, onAdd, onMenu }: NodeBoxProps) {
  const { node, expanded } = spot.item;
  const entity = node.entityId === null ? undefined : index.byId.get(node.entityId);
  // Projects, sessions and plugins have only one possible scope; the tag says it already.
  const scopeWord =
    entity && entity.kind !== "project" && entity.kind !== "session" && entity.kind !== "plugin" ? SCOPE_LABEL[entity.scope] : null;
  const compact = node.type === "group" || node.type === "more" || node.type === "note";
  const scopeVar = node.scope ? SCOPE_VAR[node.scope] : "var(--line-strong)";

  let icon: React.ReactNode = null;
  if (node.type === "root" && entity === undefined) {
    icon = <IconTile icon={Monitor} size="sm" />;
  } else if (node.type === "ref") {
    icon = <IconTile icon={ArrowUpRight} size="sm" tone={node.scope ? SCOPE_TONE[node.scope] : "neutral"} />;
  } else if (node.kind && !compact) {
    icon = <KindTile kind={node.kind} scope={node.type === "ghost" ? undefined : (node.scope ?? undefined)} size="sm" />;
  } else if (node.kind && node.type === "group") {
    const Icon = KIND_META[node.kind].icon;
    icon = <Icon size={13} aria-hidden="true" className="shrink-0 text-dim" />;
  } else if (node.type === "section") {
    // Global and "not placed" are places, not kinds of item.
    icon = <IconTile icon={node.scope === "user" ? Globe : Boxes} size="sm" />;
  } else if (node.type === "group") {
    icon = <Globe size={13} aria-hidden="true" className="shrink-0 text-dim" />;
  }

  const meta = [node.type === "ref" ? "Link" : null, node.tag, scopeWord].filter(Boolean).join(" · ");

  return (
    <div
      ref={(element) => {
        register(node.id, element);
        return () => register(node.id, null);
      }}
      role="treeitem"
      aria-level={spot.item.depth + 1}
      aria-setsize={spot.item.setSize}
      aria-posinset={spot.item.position}
      aria-expanded={node.expandable ? expanded : undefined}
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      title={entity && entity.kind === "project" ? entity.source.path : node.label}
      onClick={() => onPick(node.id)}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(node.id, event.clientX, event.clientY);
      }}
      data-node={node.type}
      className={`absolute flex scroll-m-8 cursor-pointer items-center gap-2 rounded-lg pr-1 pl-2 transition-[background-color,border-color] duration-150 ${frameOf(
        node,
      )} ${selected ? "bg-accent-soft outline-2 outline-offset-1 outline-accent" : "hover:border-line-strong"}`}
      style={{
        left: spot.x,
        top: spot.y,
        width: spot.width,
        height: NODE_HEIGHT,
        // A branch carries the colour of its scope on its left edge.
        boxShadow: node.type === "section" ? `inset 3px 0 0 ${scopeVar}` : undefined,
      }}
    >
      {icon}
      {compact ? (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            className={`truncate text-xs ${
              node.type === "more" ? "font-medium text-accent" : node.type === "note" ? "text-dim" : "font-semibold"
            }`}
          >
            {node.label}
          </span>
          {node.note && <span className="shrink-0 rounded-[5px] bg-fg/[0.07] px-1.5 text-[11px] leading-[18px] text-dim">{node.note}</span>}
        </div>
      ) : (
        // The name comes first for screen readers and is drawn first.
        <div className="min-w-0 flex-1 leading-tight">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className={`truncate text-[13px] ${node.type === "ghost" ? "text-dim" : "font-semibold"}`}>{node.label}</span>
            {entity && <StatusBadge status={entity.status} />}
          </div>
          <div className="flex min-w-0 items-baseline gap-x-1.5 text-[11px] whitespace-nowrap text-dim">
            {meta && <span className="shrink-0">{meta}</span>}
            {(node.note || node.usage) && (
              <span className="ml-auto truncate pl-1">
                {node.note}
                {node.note && node.usage && " · "}
                {node.usage && (
                  // Written out, as in the lists: the number of sessions whose transcripts show a use.
                  <span
                    data-usage=""
                    title={`Used in ${plural(node.usage.sessions, "session")}, ${formatCount(node.usage.uses)} ${
                      node.usage.uses === 1 ? "time" : "times"
                    } in all. Read from session transcripts.`}
                  >
                    <span className="sr-only">used in </span>
                    {plural(node.usage.sessions, "session")}
                  </span>
                )}
              </span>
            )}
          </div>
        </div>
      )}
      {node.addTarget && (
        // For the mouse. With the keyboard: press A on the node, or use the side panel.
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          title="Add here"
          onClick={(event) => {
            event.stopPropagation();
            onAdd(node.id, event.currentTarget);
          }}
          className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-dim hover:bg-primary hover:text-on-primary"
        >
          <Plus size={14} />
        </button>
      )}
      {node.expandable && (
        // Mouse handle only. With the keyboard: arrow keys or Enter.
        <span
          aria-hidden="true"
          onClick={(event) => {
            event.stopPropagation();
            onToggle(node.id);
          }}
          className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-dim hover:bg-fg/10 hover:text-fg"
        >
          <ChevronRight size={14} className={`transition-transform duration-150 ${expanded ? "rotate-90" : ""}`} />
        </span>
      )}
    </div>
  );
});

function Legend() {
  const swatch = "inline-block h-2 w-2 rounded-[3px]";
  const sample = "inline-flex h-5 items-center rounded-md px-1.5";
  return (
    <ul aria-label="Legend" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-dim">
      <li className="flex items-center gap-1.5">
        <span aria-hidden="true" className={swatch} style={{ background: SCOPE_VAR.user }} />
        Global
      </li>
      <li className="flex items-center gap-1.5">
        <span aria-hidden="true" className={swatch} style={{ background: SCOPE_VAR.project }} />
        Project
      </li>
      <li className="flex items-center gap-1.5">
        <span aria-hidden="true" className={swatch} style={{ background: SCOPE_VAR["project-local"] }} />
        Local
      </li>
      <li className="flex items-center gap-1.5">
        <span aria-hidden="true" className={swatch} style={{ background: SCOPE_VAR.plugin }} />
        Plugin
      </li>
      <li>
        <span className={`${sample} border border-line bg-surface text-fg`}>Lives here</span>
      </li>
      <li>
        <span className={`${sample} gap-1 border border-dashed border-line-strong text-fg`}>
          <ArrowUpRight size={11} aria-hidden="true" />
          Link
        </span>
      </li>
      <li>
        <span className={`${sample} border border-dotted border-line-strong`}>Not on this machine</span>
      </li>
    </ul>
  );
}

interface AboutProps {
  spot: Placed;
  menu: MenuController;
  onToggle: (id: string) => void;
  className: string;
}

/** The side panel for a node that is not an item: a branch, a group, a remark. */
function About({ spot, menu, onToggle, className }: AboutProps) {
  const bench = useWorkbench();
  const { node, expanded } = spot.item;
  const { addTarget } = node;
  return (
    <Card label={`About ${node.label}`} className={className} scrollFocus>
      <div className="border-b border-line p-4">
        <h2 className="text-[15px] font-semibold break-words">{node.label}</h2>
        {node.note && <p className="mt-0.5 text-xs text-dim">{node.type === "group" ? `${node.note} in this group` : node.note}</p>}
        {node.help && <p className="mt-2.5 text-[13px] text-dim">{node.help}</p>}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {addTarget && (
            <Button
              size="sm"
              variant="primary"
              icon={Plus}
              aria-haspopup="menu"
              onClick={(event) => menu.openBelow(event.currentTarget, `Add to ${node.label}`, addActions(addTarget, bench, node.addKind ?? undefined))}
            >
              Add here
            </Button>
          )}
          {node.expandable && (
            <Button size="sm" onClick={() => onToggle(node.id)}>
              {expanded ? "Close this branch" : "Open this branch"}
            </Button>
          )}
          {node.type === "more" && (
            <Button size="sm" onClick={() => onToggle(node.id)}>
              Show more
            </Button>
          )}
          {node.listKind && (
            <Button size="sm" icon={List} onClick={() => bench.navigate(listOf(node.listKind!))}>
              Open the {KIND_LABEL[node.listKind].toLowerCase()} list
            </Button>
          )}
        </div>
      </div>
      <div className="p-4 text-[13px] text-dim">
        <Eyebrow className="mb-2">Reading the map</Eyebrow>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>It reads left to right: this machine, its projects, then what each project holds.</li>
          <li>Open a session to see the skills, MCP servers and subagents it used.</li>
          <li>A dashed box is a link. Open it to follow the link the other way, for example to every session that used a skill.</li>
          <li>
            A skill, subagent, MCP server or plugin says how many sessions used it, when their transcripts record it. Above the map you can keep
            only those, or only the ones with no recorded use.
          </li>
          <li>
            Use <Plus size={12} aria-hidden="true" className="inline align-[-2px]" />
            <span className="sr-only">the plus button</span> on Global, a project or one of its groups to add something right there.
          </li>
          <li>Right-click any box for everything you can do with it.</li>
        </ul>
      </div>
    </Card>
  );
}

interface TreeProps extends MapViewProps {
  index: MapIndex;
  root: MapNode;
}

function MapTree({ index, root, focusId, onFocus, usage, reloadToken, revealId, onRevealed }: TreeProps) {
  const bench = useWorkbench();
  const menu = useMenu();
  const start = remembered.get(root.id);
  const [expanded, setExpanded] = useState<Set<string>>(() => start?.expanded ?? initialExpanded(root));
  const [limits, setLimits] = useState<Map<string, number>>(() => start?.limits ?? new Map());
  const [selectedId, setSelectedId] = useState<string>(() => start?.selectedId ?? root.id);
  const [jumpQuery, setJumpQuery] = useState("");
  const [jumpMissed, setJumpMissed] = useState(false);
  const [zoom, setZoom] = useState<number>(100);
  const [lens, setLens] = useState<UsageLens>(() => rememberedLens);
  const screenRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const elements = useRef(new Map<string, HTMLDivElement>());
  /** True while the keyboard focus is somewhere on this screen (or was, until its element went away). */
  const engaged = useRef(false);
  /** A node that was just opened: its children are scrolled into view once they exist. */
  const reveal = useRef<string | null>(null);

  const visible = useMemo(() => visibleTree(index, root, expanded, limits, lens), [index, root, expanded, limits, lens]);
  const layout = useMemo(() => layoutTree(visible), [visible]);
  const tally = useMemo(() => usageTally(index, lens), [index, lens]);
  // A rescan, a closed branch or the lens can take the selected node away;
  // fall back to the closest node above it that is still drawn.
  const current = layout.byId.get(selectedId) ?? layout.byId.get(nearestShowing(visible, selectedId) ?? root.id) ?? layout.placed[0];
  const currentId = current.item.node.id;
  const path = useMemo(() => pathTo(visible, currentId), [visible, currentId]);
  const onPath = useMemo(() => new Set(path.map((item) => item.node.id)), [path]);

  useEffect(() => {
    remembered.set(root.id, { expanded, limits, selectedId: currentId });
  }, [root.id, expanded, limits, currentId]);

  useEffect(() => {
    rememberedLens = lens;
  }, [lens]);

  // Arriving from another screen's button leaves the keyboard focus nowhere; put it on the map.
  useEffect(() => {
    const active = document.activeElement;
    if (active === null || active === document.body || active.id === "main") {
      elements.current.get(currentId)?.focus({ preventScroll: true });
    }
    // Only when the map for this root first appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const element = elements.current.get(currentId);
    if (!element) {
      return;
    }
    if (treeRef.current?.contains(document.activeElement) && document.activeElement !== element) {
      element.focus({ preventScroll: true });
    }
    element.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [currentId]);

  // A node or button that held the focus can disappear (the last "+N more", a
  // side panel that changes). The focus then falls to nowhere; bring it back to
  // the selected node so the keyboard keeps working.
  useEffect(() => {
    const active = document.activeElement;
    if (engaged.current && (active === null || active === document.body)) {
      elements.current.get(currentId)?.focus({ preventScroll: true });
    }
  });

  useEffect(() => {
    const opened = reveal.current === null ? undefined : layout.byId.get(reveal.current);
    reveal.current = null;
    const firstChild = opened?.item.childIds[0];
    if (firstChild !== undefined) {
      elements.current.get(firstChild)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [layout]);

  /** Open the path to an item and select it. Returns false when it has no place on this map. */
  const showEntity = useCallback(
    (entityId: string): boolean => {
      const found = locateEntity(index, root, entityId);
      if (!found) {
        return false;
      }
      const wanted = index.byId.get(entityId);
      if (wanted && !passesLens(index, wanted, lens)) {
        // The lens would leave the item out: draw everything again rather than point at nothing.
        setLens("all");
      }
      setExpanded((before) => {
        const next = new Set(before);
        for (const id of found.expandIds) {
          next.add(id);
        }
        return next;
      });
      const { groupId } = found;
      if (groupId !== null) {
        // The item may be past the first few of a long group: draw the whole group.
        setLimits((before) => new Map(before).set(groupId, Number.MAX_SAFE_INTEGER));
      }
      setSelectedId(found.targetId);
      return true;
    },
    [index, root, lens],
  );

  // An item was created, or sent here from a list: bring it into view once the scan knows it.
  useEffect(() => {
    if (revealId === null) {
      return;
    }
    if (showEntity(revealId)) {
      // A project is shown opened, so what it holds is in view straight away.
      const target = locateEntity(index, root, revealId);
      if (target && index.byId.get(revealId)?.kind === "project") {
        setExpanded((before) => new Set(before).add(target.targetId));
      }
    }
    onRevealed();
  }, [revealId, showEntity, index, root, onRevealed]);

  const register = useCallback((id: string, element: HTMLDivElement | null) => {
    if (element) {
      elements.current.set(id, element);
    } else {
      elements.current.delete(id);
    }
  }, []);

  function open(id: string) {
    reveal.current = id;
    setExpanded((before) => new Set(before).add(id));
  }

  function close(id: string) {
    setExpanded((before) => {
      const next = new Set(before);
      next.delete(id);
      return next;
    });
    // Ids are paths, so anything under the closed node starts with its id.
    if (currentId.startsWith(`${id}/`)) {
      setSelectedId(id);
    }
  }

  /** Draw more items of a long group, and move to the first new one. */
  function showMore(spot: Placed) {
    const parent = spot.item.parentId === null ? undefined : layout.byId.get(spot.item.parentId);
    if (!parent) {
      return;
    }
    const parentId = parent.item.node.id;
    const limit = nextLimit(limits.get(parentId));
    const before = parent.item.childIds.length - 1;
    const after = childrenOf(index, parent.item.node, limit, lens);
    setLimits(new Map(limits).set(parentId, limit));
    setSelectedId((after[before] ?? after[after.length - 1]).id);
  }

  function toggle(spot: Placed) {
    const { node, expanded: isOpen } = spot.item;
    setSelectedId(node.id);
    if (node.type === "more") {
      showMore(spot);
    } else if (node.expandable) {
      if (isOpen) {
        close(node.id);
      } else {
        open(node.id);
      }
    }
  }

  /** A click selects, and opens what is still closed. Closing takes the handle or the keyboard. */
  function pick(spot: Placed) {
    const { node, expanded: isOpen } = spot.item;
    setSelectedId(node.id);
    if (node.type === "more") {
      showMore(spot);
    } else if (node.expandable && !isOpen) {
      open(node.id);
    }
  }

  function openNodeMenu(spot: Placed, x: number, y: number) {
    const { node } = spot.item;
    setSelectedId(node.id);
    menu.openAt(x, y, `Actions for ${node.label}`, nodeMenu(node, index, bench, focusId, onFocus));
  }

  function openAddMenu(spot: Placed, anchor: HTMLElement) {
    const { node } = spot.item;
    setSelectedId(node.id);
    if (node.addTarget) {
      menu.openBelow(anchor, `Add to ${node.label}`, addActions(node.addTarget, bench, node.addKind ?? undefined));
    }
  }

  // The boxes are memoised, so they get handlers that never change and that
  // look the node up when they are called.
  const live = useRef({ layout, pick, toggle, openNodeMenu, openAddMenu });
  useEffect(() => {
    live.current = { layout, pick, toggle, openNodeMenu, openAddMenu };
  });
  const withSpot = useCallback((id: string, run: (spot: Placed) => void) => {
    const spot = live.current.layout.byId.get(id);
    if (spot) {
      run(spot);
    }
  }, []);
  const onPick = useCallback((id: string) => withSpot(id, (spot) => live.current.pick(spot)), [withSpot]);
  const onToggle = useCallback((id: string) => withSpot(id, (spot) => live.current.toggle(spot)), [withSpot]);
  const onAdd = useCallback((id: string, anchor: HTMLElement) => withSpot(id, (spot) => live.current.openAddMenu(spot, anchor)), [withSpot]);
  const onMenu = useCallback((id: string, x: number, y: number) => withSpot(id, (spot) => live.current.openNodeMenu(spot, x, y)), [withSpot]);

  const entity = current.item.node.entityId === null ? undefined : index.byId.get(current.item.node.entityId);
  const project = entity?.project ? index.projectByKey.get(entity.project) : undefined;

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const { node, expanded: isOpen, childIds, parentId } = current.item;
    const element = elements.current.get(node.id);
    let next: string | null = null;
    switch (event.key) {
      case "ArrowRight":
        if (node.expandable && !isOpen) {
          open(node.id);
        } else {
          next = childIds[0] ?? null;
        }
        break;
      case "ArrowLeft":
        if (isOpen) {
          close(node.id);
        } else {
          next = parentId;
        }
        break;
      case "ArrowDown":
        next = stepVertical(layout, node.id, 1);
        break;
      case "ArrowUp":
        next = stepVertical(layout, node.id, -1);
        break;
      case "Home":
        next = layout.placed[0].item.node.id;
        break;
      case "End":
        next = layout.placed[layout.placed.length - 1].item.node.id;
        break;
      case "Enter":
      case " ":
        toggle(current);
        break;
      case "f":
      case "F":
        if (node.entityId !== null && node.entityId !== focusId) {
          onFocus(node.entityId);
        }
        break;
      case "a":
      case "A":
        if (node.addTarget && element) {
          openAddMenu(current, element);
        }
        break;
      case "Delete":
        if (entity && KIND_META[entity.kind].remove) {
          bench.remove(entity);
        }
        break;
      case "ContextMenu":
        if (element) {
          const box = element.getBoundingClientRect();
          openNodeMenu(current, box.left + 24, box.bottom - 4);
        }
        break;
      case "F10":
        if (!event.shiftKey || !element) {
          return;
        }
        openNodeMenu(current, element.getBoundingClientRect().left + 24, element.getBoundingClientRect().bottom - 4);
        break;
      default:
        return;
    }
    event.preventDefault();
    if (next !== null) {
      setSelectedId(next);
    }
  }

  function handleJump(query: string) {
    setJumpQuery(query);
    if (!query.trim()) {
      setJumpMissed(false);
      return;
    }
    const found = findJumpTarget(index, root, query);
    setJumpMissed(found === null);
    if (found) {
      const entityId = found.targetId.slice(found.targetId.lastIndexOf("/e:") + 3);
      showEntity(entityId);
    }
  }

  function expandProjects() {
    setExpanded((prev) => {
      const next = new Set(prev);
      next.add(root.id);
      next.add(`${root.id}/projects`);
      for (const proj of index.projects) {
        next.add(`${root.id}/projects/e:${proj.id}`);
      }
      return next;
    });
  }

  function stepZoom(direction: 1 | -1) {
    const at = ZOOMS.findIndex((value) => value === zoom);
    const next = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, (at === -1 ? 3 : at) + direction))];
    setZoom(next);
  }

  // Drag the background to move around, as on any map.
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    const scroller = scrollRef.current;
    if (!scroller || event.button !== 0 || (event.target as HTMLElement).closest("[role=treeitem]")) {
      return;
    }
    drag.current = { x: event.clientX, y: event.clientY, left: scroller.scrollLeft, top: scroller.scrollTop };
    scroller.setPointerCapture(event.pointerId);
  }
  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const scroller = scrollRef.current;
    if (!scroller || !drag.current) {
      return;
    }
    scroller.scrollLeft = drag.current.left - (event.clientX - drag.current.x);
    scroller.scrollTop = drag.current.top - (event.clientY - drag.current.y);
  }
  function onPointerUp() {
    drag.current = null;
  }

  const sideClass = "min-h-0 flex-[2] lg:max-w-[30rem]";
  const scale = zoom / 100;
  const addTarget = current.item.node.addTarget;

  return (
    <div
      ref={screenRef}
      onFocus={() => {
        engaged.current = true;
      }}
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && !screenRef.current?.contains(event.relatedTarget)) {
          engaged.current = false;
        }
      }}
      className="flex min-h-0 flex-1 flex-col gap-4 p-4 lg:flex-row"
    >
      <Card label="Map" className="min-h-0 flex-[5]">
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-2.5">
          <nav aria-label="Path to the selected node" className="min-w-0 flex-1 basis-64">
            <ol className="flex flex-wrap items-center gap-x-1 text-[13px]">
              {path.map((item, position) => (
                <li key={item.node.id} className="flex min-w-0 items-center gap-x-1">
                  {position > 0 && <ChevronRight size={12} aria-hidden="true" className="shrink-0 text-dim" />}
                  {position === path.length - 1 ? (
                    <span aria-current="location" className="max-w-[16rem] truncate font-semibold">
                      {item.node.label}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setSelectedId(item.node.id)}
                      className="max-w-[12rem] truncate rounded-sm text-dim hover:text-fg"
                    >
                      {item.node.label}
                    </button>
                  )}
                </li>
              ))}
            </ol>
          </nav>

          {root.spec.t === "root" && (
            <label
              className={`flex h-7 w-52 items-center gap-2 rounded-md border bg-surface px-2 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent ${
                jumpMissed ? "border-warn" : "border-line-strong"
              }`}
            >
              <Search size={13} aria-hidden="true" className="shrink-0 text-dim" />
              <input
                type="search"
                value={jumpQuery}
                onChange={(event) => handleJump(event.target.value)}
                placeholder="Jump to an item"
                aria-label="Jump to a project, skill or MCP server by name"
                spellCheck={false}
                autoComplete="off"
                className="min-w-0 flex-1 bg-transparent text-xs text-fg placeholder:text-dim focus:outline-none"
              />
              {jumpMissed && <span className="shrink-0 text-[11px] text-warn">No match</span>}
            </label>
          )}

          <div role="group" aria-label="Map zoom" className="flex items-center gap-0.5 rounded-lg bg-raised p-0.5">
            <IconButton icon={Minus} label="Zoom out" size="sm" disabled={zoom === ZOOMS[0]} onClick={() => stepZoom(-1)} className="h-6 w-6" />
            <button
              type="button"
              onClick={() => setZoom(100)}
              title="Reset zoom"
              className="h-6 w-11 rounded-md text-center text-[11px] text-dim hover:text-fg"
            >
              {zoom}%
            </button>
            <IconButton
              icon={Plus}
              label="Zoom in"
              size="sm"
              disabled={zoom === ZOOMS[ZOOMS.length - 1]}
              onClick={() => stepZoom(1)}
              className="h-6 w-6"
            />
          </div>

          {focusId !== null && (
            <Button size="sm" icon={Monitor} onClick={() => onFocus(null)}>
              Whole machine
            </Button>
          )}
          {root.spec.t === "root" && (
            <Button size="sm" icon={FolderGit2} onClick={expandProjects}>
              Open projects
            </Button>
          )}
          <Button
            size="sm"
            icon={FoldVertical}
            onClick={() => {
              setExpanded(new Set([root.id]));
              setSelectedId(root.id);
            }}
          >
            Collapse all
          </Button>
          <div className="flex items-center gap-2">
            <Segmented label={`Draw ${LENS_KINDS} by their recorded use`} value={lens} onChange={setLens} options={LENS_OPTIONS} size="sm" />
            {/* Says what the lens left, and announces it when the choice changes. */}
            <p
              role="status"
              title={lens === "all" ? undefined : `Of the ${LENS_KINDS} on this machine, how many are drawn`}
              className="text-[11px] whitespace-nowrap text-dim"
            >
              {lens !== "all" && (
                <>
                  {formatCount(tally.shown)} of {formatCount(tally.total)}
                  <span className="sr-only">
                    {" "}
                    {LENS_KINDS} are drawn: those with {lens === "used" ? "recorded use" : "no recorded use"}
                  </span>
                </>
              )}
            </p>
          </div>
        </div>
        <div className="shrink-0 border-b border-line px-4 py-2">
          <Legend />
        </div>
        <div
          ref={scrollRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          className="plot-screen min-h-0 flex-1 cursor-grab overflow-auto bg-bg active:cursor-grabbing"
        >
          <div style={{ width: layout.width * scale, height: layout.height * scale }} className="min-h-full min-w-full">
            <div
              ref={treeRef}
              role="tree"
              aria-label={focusId === null ? "Map of this machine" : `Map around ${root.label}`}
              onKeyDown={onKeyDown}
              className="relative origin-top-left"
              style={{ width: layout.width, height: layout.height, transform: zoom === 100 ? undefined : `scale(${scale})` }}
            >
              <svg aria-hidden="true" width={layout.width} height={layout.height} className="pointer-events-none absolute top-0 left-0">
                {layout.wires.map((wire) => (
                  <path key={wire.childId} d={wire.d} className="trace" />
                ))}
                {/* The route to the selected node is drawn last, on top, as the bright trace. */}
                {layout.wires
                  .filter((wire) => onPath.has(wire.childId))
                  .map((wire) => (
                    <path key={wire.childId} d={wire.d} className="trace trace-live" />
                  ))}
              </svg>
              {layout.placed.map((spot) => (
                <NodeBox
                  key={spot.item.node.id}
                  spot={spot}
                  index={index}
                  selected={spot.item.node.id === currentId}
                  register={register}
                  onPick={onPick}
                  onToggle={onToggle}
                  onAdd={onAdd}
                  onMenu={onMenu}
                />
              ))}
            </div>
          </div>
        </div>
      </Card>

      {entity ? (
        <DetailPane
          entity={entity}
          projectName={project?.name ?? null}
          className={sideClass}
          reloadToken={reloadToken}
          onSaveMarkdown={bench.saveMarkdown}
          actions={entityActions(entity, bench, {
            place: "map",
            onFocusMap: entity.id === focusId ? undefined : () => onFocus(entity.id),
          })}
          extraActions={
            addTarget ? (
              <Button
                size="sm"
                icon={Plus}
                aria-haspopup="menu"
                onClick={(event) =>
                  menu.openBelow(event.currentTarget, `Add to ${entity.name}`, addActions(addTarget, bench, current.item.node.addKind ?? undefined))
                }
              >
                Add here
              </Button>
            ) : undefined
          }
          note={current.item.node.help}
          usage={USAGE_KINDS.has(entity.kind) ? (usage.get(entity.id) ?? null) : undefined}
        />
      ) : (
        <About spot={current} menu={menu} onToggle={onToggle} className={sideClass} />
      )}
      {menu.element}
    </div>
  );
}

/**
 * The map: how the pieces on this machine hang together, opened one branch at
 * a time. It is a tree for assistive technology too: one tab stop, arrow keys
 * to move, Enter to open or close. Items can be added, edited and removed
 * right where they are drawn.
 */
export default function MapView(props: MapViewProps) {
  const index = useMemo(() => buildIndex(props.inventory), [props.inventory]);
  const root = useMemo(() => rootNode(index, props.focusId), [index, props.focusId]);
  // A new root is a new tree: its own open branches and selection. If the
  // focused item is gone (deleted, then rescanned), the root is the machine again.
  return <MapTree key={root.id} {...props} focusId={root.entityId} index={index} root={root} />;
}
