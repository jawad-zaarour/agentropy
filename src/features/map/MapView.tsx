import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { ActionButton } from "../../components/ui/Dialog";
import { Panel } from "../../components/ui/Panel";
import { StatusTag } from "../../components/ui/Tag";
import type { Entity, Inventory, Kind, Scope } from "../../lib/api";
import { KIND_LABEL, SCOPE_LABEL } from "../../lib/format";
import { DetailPane } from "../inventory/DetailPane";
import { layoutTree, NODE_HEIGHT, type Placed, stepVertical } from "./layout";
import {
  buildIndex,
  childrenOf,
  findJumpTarget,
  initialExpanded,
  type MapIndex,
  type MapNode,
  nextLimit,
  pathTo,
  rootNode,
  visibleTree,
} from "./model";

interface MapViewProps {
  inventory: Inventory;
  /** The item the map is centred on, or null for the whole machine. */
  focusId: string | null;
  onFocus: (entityId: string | null) => void;
  /** Open the list screen of an item's kind with the item selected. */
  onShowInList: (entity: Entity) => void;
  onOpenList: (kind: Kind) => void;
  onCopyEntity?: (entity: Entity) => void;
  onSaveMarkdown?: (entity: Entity, newText: string, expectedHash: string) => Promise<void>;
  reloadToken?: number;
}

// Scope colours follow the legend in docs/design.md: user = primary,
// project = cyan, plugin = accent. The scope is always written out as well.
const SCOPE_TEXT: Record<Scope, string> = {
  managed: "text-dim",
  user: "text-fg",
  project: "text-cyan",
  "project-local": "text-cyan",
  plugin: "text-accent",
  builtin: "text-dim",
};
const SCOPE_EDGE: Record<Scope, string> = {
  managed: "border-line",
  user: "border-fg",
  project: "border-cyan",
  "project-local": "border-cyan",
  plugin: "border-accent",
  builtin: "border-line",
};

/** What the map looked like the last time each root was shown, so coming back does not start over. */
interface Remembered {
  expanded: Set<string>;
  limits: Map<string, number>;
  selectedId: string;
}
const remembered = new Map<string, Remembered>();

/** The shape of a node says what it is: an item, a link to one, or something that is not on this machine. */
function frameOf(node: MapNode): string {
  const edge = node.scope ? SCOPE_EDGE[node.scope] : "border-line";
  switch (node.type) {
    case "root":
      return `border-[3px] border-double ${edge}`;
    case "section":
      return `border border-l-4 ${edge}`;
    case "group":
      return "border-b border-line";
    case "entity":
      return `border ${edge}`;
    case "ref":
      return `border border-dashed ${edge}`;
    case "ghost":
      return "border border-dotted border-line";
    case "more":
      return "border border-line";
    case "note":
      return "";
  }
}

interface NodeBoxProps {
  spot: Placed;
  index: MapIndex;
  selected: boolean;
  register: (id: string, element: HTMLDivElement | null) => void;
  onPick: (spot: Placed) => void;
  onToggle: (spot: Placed) => void;
}

function NodeBox({ spot, index, selected, register, onPick, onToggle }: NodeBoxProps) {
  const { node, expanded } = spot.item;
  const entity = node.entityId === null ? undefined : index.byId.get(node.entityId);
  const tone = node.scope ? SCOPE_TEXT[node.scope] : "text-dim";
  // Projects, sessions and plugins have only one possible scope; the tag says it already.
  const scopeWord =
    entity && entity.kind !== "project" && entity.kind !== "session" && entity.kind !== "plugin"
      ? SCOPE_LABEL[entity.scope]
      : null;

  let body: React.ReactNode;
  if (node.type === "group" || node.type === "more") {
    body = (
      <div className="flex min-w-0 flex-1 items-center gap-2 px-2">
        <span className={`truncate text-xs font-semibold tracking-wide ${node.type === "more" ? "text-accent" : ""}`}>
          {node.type === "more" ? `[${node.label}]` : node.label}
        </span>
        {node.note && <span className="ml-auto shrink-0 text-xs text-dim">{node.note}</span>}
      </div>
    );
  } else if (node.type === "note") {
    body = <div className="min-w-0 flex-1 px-2 font-sans text-xs leading-4 text-dim">{node.label}</div>;
  } else {
    body = (
      // The name comes first for screen readers and is drawn second.
      <div className="flex min-w-0 flex-1 flex-col-reverse justify-center px-2">
        <div className={`truncate text-[13px] leading-5 font-semibold ${node.type === "ghost" ? "text-dim" : ""}`}>{node.label}</div>
        <div className="flex items-baseline gap-x-1.5 overflow-hidden text-xs leading-4 whitespace-nowrap">
          {node.type === "ref" && (
            <span className={tone}>
              <span aria-hidden="true">→</span>
              <span className="sr-only">link to</span>
            </span>
          )}
          {node.tag && <span className={tone}>[{node.tag}]</span>}
          {scopeWord && <span className={tone}>{scopeWord}</span>}
          {entity && entity.status !== "active" && <StatusTag status={entity.status} />}
          {node.note && <span className="ml-auto truncate pl-1 text-dim">{node.note}</span>}
        </div>
      </div>
    );
  }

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
      onClick={() => onPick(spot)}
      className={`absolute flex scroll-m-6 cursor-pointer items-stretch bg-bg ${frameOf(node)} ${
        selected ? "bg-raised shadow-[inset_0_0_0_1px_var(--fg)]" : "hover:bg-raised"
      }`}
      style={{ left: spot.x, top: spot.y, width: spot.width, height: NODE_HEIGHT }}
    >
      {/* Marks the selected node without relying on colour. */}
      <span aria-hidden="true" className="flex w-3 shrink-0 items-center justify-end text-accent">
        {selected ? ">" : ""}
      </span>
      {body}
      {node.expandable && (
        // Mouse handle only. With the keyboard: arrow keys or Enter.
        <span
          aria-hidden="true"
          onClick={(event) => {
            event.stopPropagation();
            onToggle(spot);
          }}
          className="flex w-7 shrink-0 items-center justify-center border-l border-line text-dim hover:bg-fg hover:text-bg"
        >
          {expanded ? "−" : "+"}
        </span>
      )}
    </div>
  );
}

function Legend() {
  const sample = "inline-block border px-1";
  return (
    <ul aria-label="Legend" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-dim">
      <li>
        SCOPE:{" "}
        <span className="text-fg">
          <span aria-hidden="true">■ </span>GLOBAL (ALL PROJECTS)
        </span>{" "}
        <span className="text-cyan">
          <span aria-hidden="true">■ </span>PROJECT-ONLY
        </span>{" "}
        <span className="text-accent">
          <span aria-hidden="true">■ </span>PLUGIN
        </span>
      </li>
      <li>
        <span className={`${sample} border-fg text-fg`}>OWNED HERE</span>
      </li>
      <li>
        <span className={`${sample} border-dashed border-fg text-fg`}>
          <span aria-hidden="true">→ </span>SHARED / USED LINK
        </span>
      </li>
      <li>
        <span className={`${sample} border-dotted border-line`}>EXTERNAL / BUILT-IN</span>
      </li>
    </ul>
  );
}

interface AboutProps {
  spot: Placed;
  onOpenList: (kind: Kind) => void;
  onToggle: (spot: Placed) => void;
  className: string;
}

/** The side panel for a node that is not an item: a branch, a group, a remark. */
function About({ spot, onOpenList, onToggle, className }: AboutProps) {
  const { node, expanded } = spot.item;
  return (
    <Panel title="About" className={className} scrollFocus>
      <div className="border-b border-line p-3">
        <h3 className="text-base font-semibold break-words">{node.label}</h3>
        {node.note && <p className="mt-1 text-xs text-dim">{node.type === "group" ? `${node.note} IN THIS GROUP` : node.note}</p>}
        {node.help && <p className="mt-2 font-sans text-sm">{node.help}</p>}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {node.expandable && <ActionButton onClick={() => onToggle(spot)}>{expanded ? "CLOSE THIS BRANCH" : "OPEN THIS BRANCH"}</ActionButton>}
          {node.type === "more" && <ActionButton onClick={() => onToggle(spot)}>SHOW MORE</ActionButton>}
          {node.listKind && (
            <ActionButton onClick={() => onOpenList(node.listKind as Kind)}>OPEN THE {KIND_LABEL[node.listKind]} LIST</ActionButton>
          )}
        </div>
      </div>
      <div className="p-3 font-sans text-sm text-dim">
        <h4 className="mb-2 font-mono text-xs tracking-widest">HOW TO READ THE MAP</h4>
        <ul className="list-disc space-y-1 pl-5">
          <li>It reads left to right: this machine, then projects, then what each project holds.</li>
          <li>Open a session to see the skills, MCP servers and subagents it used.</li>
          <li>A dashed box is a link. Open it to follow the link the other way, for example to every session that used a skill.</li>
          <li>Select an item and choose FOCUS MAP HERE to put it at the centre.</li>
        </ul>
      </div>
    </Panel>
  );
}

interface TreeProps extends MapViewProps {
  index: MapIndex;
  root: MapNode;
}

function MapTree({
  index,
  root,
  focusId,
  onFocus,
  onShowInList,
  onOpenList,
  onCopyEntity,
  onSaveMarkdown,
  reloadToken,
}: TreeProps) {
  const start = remembered.get(root.id);
  const [expanded, setExpanded] = useState<Set<string>>(() => start?.expanded ?? initialExpanded(root));
  const [limits, setLimits] = useState<Map<string, number>>(() => start?.limits ?? new Map());
  const [selectedId, setSelectedId] = useState<string>(() => start?.selectedId ?? root.id);
  const [jumpQuery, setJumpQuery] = useState("");
  const [zoom, setZoom] = useState<75 | 100>(100);
  const screenRef = useRef<HTMLDivElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const elements = useRef(new Map<string, HTMLDivElement>());
  /** True while the keyboard focus is somewhere on this screen (or was, until its element went away). */
  const engaged = useRef(false);
  /** A node that was just opened: its children are scrolled into view once they exist. */
  const reveal = useRef<string | null>(null);

  const visible = useMemo(() => visibleTree(index, root, expanded, limits), [index, root, expanded, limits]);
  const layout = useMemo(() => layoutTree(visible), [visible]);
  // A rescan or a closed branch can take the selected node away; fall back to the root.
  const current = layout.byId.get(selectedId) ?? layout.placed[0];
  const currentId = current.item.node.id;
  const path = useMemo(() => pathTo(visible, currentId), [visible, currentId]);
  const onPath = useMemo(() => new Set(path.map((item) => item.node.id)), [path]);

  useEffect(() => {
    remembered.set(root.id, { expanded, limits, selectedId: currentId });
  }, [root.id, expanded, limits, currentId]);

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

  // A node or button that held the focus can disappear (the last "+N MORE", a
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

  function register(id: string, element: HTMLDivElement | null) {
    if (element) {
      elements.current.set(id, element);
    } else {
      elements.current.delete(id);
    }
  }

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
    const after = childrenOf(index, parent.item.node, limit);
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

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const { node, expanded: isOpen, childIds, parentId } = current.item;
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
      default:
        return;
    }
    event.preventDefault();
    if (next !== null) {
      setSelectedId(next);
    }
  }

  const entity = current.item.node.entityId === null ? undefined : index.byId.get(current.item.node.entityId);
  const project = entity?.project ? index.projectByKey.get(entity.project) : undefined;
  const sideClass = "min-h-0 flex-[2] xl:max-w-[28rem]";
  const canCopy =
    entity !== undefined &&
    (entity.kind === "skill" ||
      entity.kind === "mcp-server" ||
      entity.kind === "agent" ||
      entity.kind === "memory");

  function handleJump(query: string) {
    setJumpQuery(query);
    if (!query.trim()) {
      return;
    }
    const found = findJumpTarget(index, root, query);
    if (found) {
      setExpanded((prev) => {
        const next = new Set(prev);
        for (const id of found.expandIds) {
          next.add(id);
        }
        return next;
      });
      setSelectedId(found.targetId);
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
      className="flex min-h-0 flex-1 flex-col gap-3 p-3 xl:flex-row"
    >
      <Panel title="Map" className="min-h-0 flex-[5]">
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-1.5 text-xs">
          <nav aria-label="Path to the selected node" className="min-w-0 flex-1">
            <ol className="flex flex-wrap items-center gap-x-1 text-sm">
              {path.map((item, position) => (
                <li key={item.node.id} className="flex min-w-0 items-center gap-x-1">
                  {position > 0 && (
                    <span aria-hidden="true" className="text-dim">
                      ›
                    </span>
                  )}
                  {position === path.length - 1 ? (
                    <span aria-current="location" className="max-w-[16rem] truncate font-semibold">
                      {item.node.label}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setSelectedId(item.node.id)}
                      className="min-h-6 max-w-[12rem] truncate px-0.5 text-dim hover:bg-raised hover:text-fg"
                    >
                      {item.node.label}
                    </button>
                  )}
                </li>
              ))}
            </ol>
          </nav>

          {root.spec.t === "root" && (
            <label className="flex items-center gap-1.5 border border-line bg-raised px-2 py-0.5">
              <span className="text-dim">JUMP&gt;</span>
              <input
                type="search"
                value={jumpQuery}
                onChange={(e) => handleJump(e.target.value)}
                placeholder="project, skill, mcp…"
                spellCheck={false}
                className="w-36 bg-transparent text-xs text-fg placeholder:text-dim focus:outline-none"
              />
            </label>
          )}

          <div className="flex items-center gap-1" role="group" aria-label="Map zoom">
            {([100, 75] as const).map((pct) => (
              <button
                key={pct}
                type="button"
                onClick={() => setZoom(pct)}
                className={`border px-1.5 py-0.5 ${zoom === pct ? "border-fg bg-fg font-semibold text-bg" : "border-line text-dim hover:text-fg"}`}
              >
                {pct}%
              </button>
            ))}
          </div>

          {focusId !== null && (
            <button type="button" className="border border-line px-1.5 py-0.5 hover:bg-raised" onClick={() => onFocus(null)}>
              WHOLE MACHINE
            </button>
          )}
          {root.spec.t === "root" && (
            <button type="button" className="border border-line px-1.5 py-0.5 hover:bg-raised" onClick={expandProjects}>
              OPEN PROJECTS
            </button>
          )}
          <button
            type="button"
            className="border border-line px-1.5 py-0.5 hover:bg-raised"
            onClick={() => {
              setExpanded(new Set([root.id]));
              setSelectedId(root.id);
            }}
          >
            CLOSE ALL
          </button>
        </div>
        <div className="shrink-0 border-b border-line px-3 py-1">
          <Legend />
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          <div
            style={{
              width: layout.width * (zoom / 100),
              height: layout.height * (zoom / 100),
            }}
            className="min-h-full min-w-full"
          >
            <div
              ref={treeRef}
              role="tree"
              aria-label={focusId === null ? "Map of this machine" : `Map around ${root.label}`}
              onKeyDown={onKeyDown}
              className="plot-screen relative origin-top-left"
              style={{
                width: layout.width,
                height: layout.height,
                transform: zoom === 100 ? undefined : `scale(${zoom / 100})`,
              }}
            >
              <svg
                aria-hidden="true"
                width={layout.width}
                height={layout.height}
                className="pointer-events-none absolute top-0 left-0"
              >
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
                  onPick={pick}
                  onToggle={toggle}
                />
              ))}
            </div>
          </div>
        </div>
      </Panel>

      {entity ? (
        <DetailPane
          entity={entity}
          projectName={project?.name ?? null}
          className={sideClass}
          reloadToken={reloadToken}
          onSaveMarkdown={onSaveMarkdown}
          actions={
            <>
              {entity.id !== focusId && <ActionButton onClick={() => onFocus(entity.id)}>FOCUS MAP HERE</ActionButton>}
              <ActionButton onClick={() => onShowInList(entity)}>SHOW IN LIST</ActionButton>
              {canCopy && onCopyEntity && (
                <ActionButton onClick={() => onCopyEntity(entity)}>COPY TO…</ActionButton>
              )}
              {current.item.node.help && <span className="basis-full font-sans text-xs text-dim">{current.item.node.help}</span>}
            </>
          }
        />
      ) : (
        <About spot={current} onOpenList={onOpenList} onToggle={toggle} className={sideClass} />
      )}
    </div>
  );
}

/**
 * The map: how the pieces on this machine hang together, opened one branch at
 * a time. It is a tree for assistive technology too: one tab stop, arrow keys
 * to move, Enter to open or close.
 */
export function MapView(props: MapViewProps) {
  const index = useMemo(() => buildIndex(props.inventory), [props.inventory]);
  const root = useMemo(() => rootNode(index, props.focusId), [index, props.focusId]);
  // A new root is a new tree: its own open branches and selection. If the
  // focused item is gone (deleted, then rescanned), the root is the machine again.
  return <MapTree key={root.id} {...props} focusId={root.entityId} index={index} root={root} />;
}
