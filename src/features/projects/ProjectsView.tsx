import { ChevronRight, FolderGit2, FolderOpen, MousePointerClick, Plus, Search, SearchX, Trash2, Waypoints } from "lucide-react";
import { type RefObject, useDeferredValue, useMemo, useState } from "react";
import { useWorkbench } from "../../app/workbench";
import { Badge, KindTile, StatusBadge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card, EmptyState, Eyebrow, Kbd, TickBar } from "../../components/ui/Card";
import { useMenu } from "../../components/ui/ContextMenu";
import { Segmented, type SegmentOption } from "../../components/ui/Segmented";
import type { Entity, Inventory, Kind } from "../../lib/api";
import { attrValue, formatBytes, formatCount, formatRelative, formatTime, KIND_LABEL, plural } from "../../lib/format";
import { isCreateKind, KIND_META } from "../../lib/kinds";
import { revealLabel } from "../../lib/platform";
import { addActions, entityActions, targetOf } from "../inventory/entityActions";
import { keepersOf, toolWord } from "../../lib/tools";
import { OWNED_KINDS, type ProjectSort, type ProjectSummary, sortProjects, summariseProjects } from "./summary";

interface ProjectsViewProps {
  inventory: Inventory;
  selectedId: string | null;
  onSelect: (id: string) => void;
  filterRef: RefObject<HTMLInputElement | null>;
}

const SORTS: SegmentOption<ProjectSort>[] = [
  { value: "recent", label: "Recent" },
  { value: "name", label: "Name" },
  { value: "size", label: "Size" },
];

const RECENT_SESSIONS = 5;

/** A card's bar in words: `40%`, or `under 1%` for a share too small to round up. */
function sessionShare(share: number): string {
  const percent = Math.round(share * 100);
  return share > 0 && percent === 0 ? "under 1%" : `${percent}%`;
}

function ProjectCard({ project, selected, share, onSelect, onOpen, onMenu }: {
  project: ProjectSummary;
  selected: boolean;
  /** This project's sessions as a share of the busiest project's. */
  share: number;
  onSelect: () => void;
  /** A double click, or Enter on a card that is selected: go to the project's sessions. */
  onOpen: () => void;
  onMenu: (x: number, y: number) => void;
}) {
  const { entity } = project;
  const owned = OWNED_KINDS.filter((kind) => (project.counts[kind] ?? 0) > 0);
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      title={project.sessions > 0 ? "Double-click to open its sessions" : undefined}
      // The first click of a double click selects the card, the second finds it selected. Enter on a selected card does the same.
      onClick={(event) => (event.detail === 0 && selected ? onOpen() : onSelect())}
      onDoubleClick={onOpen}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(event.clientX, event.clientY);
      }}
      className={`flex min-w-0 flex-col gap-3 rounded-xl border p-3.5 text-left transition-colors duration-150 [contain-intrinsic-size:auto_170px] [content-visibility:auto] ${
        selected ? "border-accent bg-accent-soft/50 shadow-[inset_0_0_0_1px_var(--accent)]" : "border-line bg-surface shadow-card hover:border-line-strong"
      }`}
    >
      <span className="flex w-full min-w-0 items-start gap-2.5">
        <KindTile kind="project" scope="project" />
        <span className="min-w-0 flex-1 leading-tight">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[13px] font-semibold">{entity.name}</span>
            {!project.folderExists && <Badge tone="warn" title="The folder is gone; only the tools' records of it remain">Folder missing</Badge>}
            {project.openNow && <Badge tone="success">Open now</Badge>}
          </span>
          <span className="mt-0.5 block truncate text-xs text-dim" title={entity.source.path}>
            {entity.source.path}
          </span>
        </span>
      </span>

      {/* The bar is the session count, measured against the busiest project. Size and age sit apart from it. */}
      <span className="block w-full" title={`The bar shows sessions, compared with the busiest project: ${sessionShare(share)}`}>
        <span className="mb-1 flex items-baseline justify-between gap-2 text-xs">
          <span>{plural(project.sessions, "session")}</span>
          <span className="shrink-0 text-dim">
            {formatBytes(entity.sizeBytes)} · {formatRelative(project.lastActivityMs)}
          </span>
        </span>
        <TickBar value={share} />
      </span>

      <span className="flex w-full flex-wrap gap-1.5">
        {owned.length === 0 ? (
          <span className="text-xs text-dim">Uses Global configuration only</span>
        ) : (
          owned.map((kind) => {
            const Icon = KIND_META[kind].icon;
            const count = project.counts[kind] ?? 0;
            return (
              <span
                key={kind}
                title={`${formatCount(count)} ${KIND_LABEL[kind].toLowerCase()}`}
                className="inline-flex h-5 items-center gap-1 rounded-[5px] bg-raised px-1.5 text-[11px] text-dim"
              >
                <Icon size={11} aria-hidden="true" />
                {formatCount(count)}
                <span className="sr-only"> {KIND_LABEL[kind].toLowerCase()}</span>
              </span>
            );
          })
        )}
      </span>
    </button>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-xs leading-5 whitespace-nowrap text-dim">{label}</dt>
      <dd className="min-w-0 text-[13px] leading-5 break-words">{children}</dd>
    </div>
  );
}

/** What one project holds, and the ways into it. */
function ProjectPanel({ project, inventory, className }: { project: ProjectSummary; inventory: Inventory; className: string }) {
  const bench = useWorkbench();
  const menu = useMenu();
  const { entity } = project;
  const target = targetOf(entity);
  const remove = entityActions(entity, bench, { place: "list" }).find((action) => action.tone === "danger");
  // Who still has records of it: the tool the screens are narrowed to, or every tool that keeps some.
  const keepers = keepersOf(entity, bench.tool ? [bench.tool] : bench.tools);
  const keptBy = keepers.length === 0 ? "A tool" : keepers.map((tool) => toolWord(tool)).join(" and ");

  const sessions = useMemo(
    () =>
      inventory.entities
        .filter((item) => item.kind === "session" && item.project === project.key)
        .sort((a, b) => (b.modifiedMs ?? 0) - (a.modifiedMs ?? 0))
        .slice(0, RECENT_SESSIONS),
    [inventory, project.key],
  );
  const inherited = useMemo(
    () => inventory.entities.filter((item) => item.project === null && item.scope === "user" && item.kind !== "setting").length,
    [inventory],
  );

  function openList(kind: Kind) {
    bench.navigate({ type: "kind", kind, project: project.key, selected: null });
  }

  return (
    <Card label={`Project ${entity.name}`} className={className} scrollFocus>
      <div className="border-b border-line p-4">
        <div className="flex items-start gap-3">
          <KindTile kind="project" scope="project" size="lg" />
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] leading-snug font-semibold break-words">{entity.name}</h2>
            <p className="mt-0.5 text-xs break-all text-dim">{entity.source.path}</p>
            <p className="mt-1.5 flex flex-wrap gap-1.5 empty:hidden">
              <StatusBadge status={entity.status} />
              {!project.folderExists && <Badge tone="warn">Folder missing</Badge>}
              {project.openNow && <Badge tone="success">Open now</Badge>}
            </p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" icon={Waypoints} onClick={() => bench.showInMap(entity)}>
            Open in map
          </Button>
          <Button size="sm" icon={FolderOpen} onClick={() => bench.reveal(entity.id)}>
            {revealLabel()}
          </Button>
          {target && (
            <Button
              size="sm"
              icon={Plus}
              aria-haspopup="menu"
              onClick={(event) => menu.openBelow(event.currentTarget, `Add to ${entity.name}`, addActions(target, bench))}
            >
              Add
            </Button>
          )}
          {remove && (
            <Button
              size="sm"
              variant="danger"
              icon={Trash2}
              disabled={remove.unavailable}
              title={remove.unavailable ? remove.hint : undefined}
              onClick={remove.onSelect}
            >
              {remove.label}
            </Button>
          )}
        </div>
        {!project.folderExists && (
          <p className="mt-2.5 rounded-md bg-warn-soft px-3 py-2 text-xs text-warn">
            This folder no longer exists. {keptBy} still {keepers.length === 1 ? "keeps" : "keep"}{" "}
            {project.sessions > 0 ? "sessions" : "records"} of it
            {entity.sizeBytes > 0 ? `; deleting the records frees ${formatBytes(entity.sizeBytes)}` : ""}.
          </p>
        )}
      </div>

      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 border-b border-line p-4">
        <Fact label="Sessions">{formatCount(project.sessions)}</Fact>
        <Fact label="Transcripts">{formatBytes(entity.sizeBytes)}</Fact>
        <Fact label="Last activity">
          {formatRelative(project.lastActivityMs)}
          <span className="text-dim"> · {formatTime(project.lastActivityMs)}</span>
        </Fact>
        {entity.attrs.autoMemory !== undefined && <Fact label="Auto memory">{attrValue("autoMemory", entity.attrs.autoMemory)}</Fact>}
        {Array.isArray(entity.attrs.knownFrom) && <Fact label="Known from">{attrValue("knownFrom", entity.attrs.knownFrom)}</Fact>}
      </dl>

      <div className="border-b border-line p-4">
        <Eyebrow className="mb-2">In this project</Eyebrow>
        <ul className="-mx-2">
          {OWNED_KINDS.map((kind) => {
            const count = project.counts[kind] ?? 0;
            const meta = KIND_META[kind];
            return (
              <li key={kind} className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={count === 0}
                  onClick={() => openList(kind)}
                  className="flex h-8 min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 text-left text-[13px] enabled:hover:bg-raised disabled:text-dim"
                >
                  <meta.icon size={14} aria-hidden="true" className="shrink-0 text-dim" />
                  <span className="min-w-0 flex-1 truncate">{KIND_LABEL[kind]}</span>
                  <span className={count === 0 ? "text-dim" : "font-medium"}>{formatCount(count)}</span>
                  <ChevronRight size={13} aria-hidden="true" className={`shrink-0 text-dim ${count === 0 ? "invisible" : ""}`} />
                </button>
                {target && isCreateKind(kind) ? (
                  <button
                    type="button"
                    aria-label={`Add to ${KIND_LABEL[kind].toLowerCase()} of ${entity.name}`}
                    title={`${meta.create} in this project`}
                    aria-haspopup="menu"
                    onClick={(event) => menu.openBelow(event.currentTarget, `Add ${KIND_LABEL[kind]}`, addActions(target, bench, kind), "end")}
                    className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-dim hover:bg-raised hover:text-fg"
                  >
                    <Plus size={14} aria-hidden="true" />
                  </button>
                ) : (
                  <span className="w-7 shrink-0" />
                )}
              </li>
            );
          })}
        </ul>
        {inherited > 0 && (
          <p className="mt-2 text-xs text-dim">
            {plural(inherited, "Global item")} and installed plugins apply here too.{" "}
            <button type="button" onClick={() => bench.showInMap(entity)} className="text-accent underline underline-offset-2">
              See them in the map
            </button>
          </p>
        )}
      </div>

      <div className="p-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <Eyebrow>Recent sessions</Eyebrow>
          {project.sessions > sessions.length && (
            <button type="button" onClick={() => openList("session")} className="text-xs text-accent underline underline-offset-2">
              All {formatCount(project.sessions)}
            </button>
          )}
        </div>
        {sessions.length === 0 ? (
          <p className="text-xs text-dim">No sessions are recorded for this project.</p>
        ) : (
          <ul className="-mx-2">
            {sessions.map((session: Entity) => (
              <li key={session.id}>
                <button
                  type="button"
                  onClick={() => bench.showInList(session)}
                  className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-[13px] hover:bg-raised"
                >
                  <KIND_META.session.icon size={14} aria-hidden="true" className="shrink-0 text-dim" />
                  <span className="min-w-0 flex-1 truncate">{session.name}</span>
                  <span className="shrink-0 text-xs text-dim">{formatRelative(session.modifiedMs)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {menu.element}
    </Card>
  );
}

/** Every project as a card that says what it holds, beside the detail of the selected one. */
export function ProjectsView({ inventory, selectedId, onSelect, filterRef }: ProjectsViewProps) {
  const bench = useWorkbench();
  const menu = useMenu();
  const [sort, setSort] = useState<ProjectSort>("recent");
  const [filter, setFilter] = useState("");
  const needle = useDeferredValue(filter).trim().toLowerCase();

  const all = useMemo(() => summariseProjects(inventory), [inventory]);
  const shown = useMemo(() => {
    const matching = needle
      ? all.filter((project) => `${project.entity.name}\n${project.entity.source.path}`.toLowerCase().includes(needle))
      : all;
    return sortProjects(matching, sort);
  }, [all, needle, sort]);
  const busiest = all.reduce((max, project) => Math.max(max, project.sessions), 0);
  const selected = all.find((project) => project.entity.id === selectedId) ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 p-4 lg:flex-row">
      <Card title="Projects" icon={FolderGit2} description="Folders where you have used one of your AI tools" className="min-h-0 flex-[3]">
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
              placeholder="Filter projects"
              aria-label="Filter projects"
              spellCheck={false}
              autoComplete="off"
              className="min-w-0 flex-1 bg-transparent text-[13px] text-fg placeholder:text-dim focus:outline-none"
            />
            {filter === "" ? <Kbd>/</Kbd> : null}
          </label>
          <Segmented label="Sort projects by" value={sort} onChange={setSort} options={SORTS} size="sm" />
          <p className="ml-auto shrink-0 text-xs text-dim" aria-live="polite">
            {needle ? `${formatCount(shown.length)} of ${formatCount(all.length)}` : plural(all.length, "project")}
          </p>
        </div>

        {all.length === 0 ? (
          <EmptyState icon={FolderGit2} title="No projects found">
            {KIND_META.project.help} Run one of them in a folder and rescan.
          </EmptyState>
        ) : shown.length === 0 ? (
          <EmptyState icon={SearchX} title="Nothing matches">
            No project name or path contains “{filter.trim()}”.
          </EmptyState>
        ) : (
          <div
            role="listbox"
            aria-label="Projects"
            className="grid min-h-0 flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(17.5rem,1fr))] gap-3 overflow-auto p-4"
          >
            {shown.map((project) => (
              <ProjectCard
                key={project.entity.id}
                project={project}
                selected={project.entity.id === selectedId}
                share={busiest > 0 ? project.sessions / busiest : 0}
                onSelect={() => onSelect(project.entity.id)}
                onOpen={() => {
                  if (project.sessions > 0) {
                    bench.navigate({ type: "kind", kind: "session", project: project.key, selected: null });
                  }
                }}
                onMenu={(x, y) => {
                  onSelect(project.entity.id);
                  menu.openAt(x, y, `Actions for ${project.entity.name}`, entityActions(project.entity, bench, { place: "list" }));
                }}
              />
            ))}
          </div>
        )}
      </Card>

      {selected ? (
        <ProjectPanel project={selected} inventory={inventory} className="min-h-0 flex-[2] lg:max-w-[34rem]" />
      ) : (
        <Card label="Project detail" className="min-h-0 flex-[2] lg:max-w-[34rem]">
          <EmptyState icon={MousePointerClick} title="Pick a project">
            Select a project to see what it holds, add to it, or open it in the map.
          </EmptyState>
        </Card>
      )}
      {menu.element}
    </div>
  );
}
