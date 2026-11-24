import {
  Activity,
  ArrowRight,
  CircleCheck,
  Compass,
  FolderGit2,
  FolderOpen,
  HardDrive,
  type LucideIcon,
  ScanSearch,
  ShieldCheck,
  Waypoints,
} from "lucide-react";
import { useMemo, useState } from "react";
import { largestSessions, listOf, listShowing } from "../../app/routes";
import { useWorkbench } from "../../app/workbench";
import { Badge, IconTile, KindTile, LevelBadge } from "../../components/ui/Badge";
import { Button, IconButton } from "../../components/ui/Button";
import { Card, EmptyState, TickBar } from "../../components/ui/Card";
import { type DuplicateSkillGroup, errorText, type Inventory, type Kind, openDiskFolder } from "../../lib/api";
import { formatBytes, formatCount, formatRelative, KIND_LABEL, KIND_ONE, KIND_ORDER, KIND_TAG, plural, surfaceLabel } from "../../lib/format";
import { KIND_META } from "../../lib/kinds";
import { revealLabel } from "../../lib/platform";
import type { Overrides } from "../../lib/precedence";
import type { Usage } from "../../lib/usage";
import { sortProjects, summariseProjects } from "../projects/summary";
import { ActivityHeatmap } from "./ActivityHeatmap";
import { attentionItems, diskSegments, headline, scopeBreakdown, sharePercents, topUsed, unusedOf, unusedOwn } from "./insights";

const DISK_ROWS = 8;
const TOP_USED = 6;
const RECENT_PROJECTS = 5;
const LARGEST_PROJECTS = 6;

/** One colour per storage segment; the last is for "Other". */
const SEGMENT_COLOURS = ["var(--accent)", "var(--violet)", "var(--teal)", "var(--warn)", "var(--success)", "var(--fg-dim)"];

interface OverviewProps {
  inventory: Inventory;
  duplicates: DuplicateSkillGroup[];
  usage: Map<string, Usage>;
  /** Which items are used instead of which others of the same name. */
  overrides: Overrides;
}

/** The words under a tile's number: `Commands`, but `Command` for exactly one. */
function tileLabel(kind: Kind, count: number): string {
  if (count !== 1) {
    return KIND_LABEL[kind];
  }
  const one = KIND_ONE[kind];
  return one.charAt(0).toUpperCase() + one.slice(1);
}

function StatTile({ kind, count, breakdown, onOpen }: { kind: Kind; count: number; breakdown: string[]; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group flex min-w-0 flex-col gap-2 rounded-xl border border-line bg-surface p-3.5 text-left shadow-card transition-colors duration-150 hover:border-line-strong"
    >
      <span className="flex w-full min-w-0 items-start gap-3">
        <KindTile kind={kind} />
        <span className="min-w-0 flex-1">
          <span className={`block text-xl leading-tight font-semibold ${count === 0 ? "text-dim" : ""}`}>{formatCount(count)}</span>
          <span className="block truncate text-xs text-dim">{tileLabel(kind, count)}</span>
        </span>
        <ArrowRight size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-dim opacity-0 transition-opacity duration-150 group-hover:opacity-100" />
      </span>
      {breakdown.length > 0 && (
        <span className="flex w-full flex-wrap gap-x-1.5 text-[11px] leading-snug text-dim">
          {breakdown.map((part, index) => (
            <span key={part} className="whitespace-nowrap">
              {part}
              {index < breakdown.length - 1 ? " ·" : ""}
            </span>
          ))}
        </span>
      )}
      <span className="sr-only">. Open the list.</span>
    </button>
  );
}

function RowButton({ icon, onClick, children }: { icon: LucideIcon; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full min-w-0 items-center gap-2.5 px-4 py-2 text-left text-[13px] hover:bg-raised/70">
      <IconTile icon={icon} size="sm" />
      {children}
    </button>
  );
}

/** The first screen: what is on this machine, what needs a look, and where the space goes. */
export function Overview({ inventory, duplicates, usage, overrides }: OverviewProps) {
  const bench = useWorkbench();
  const [showAllDisk, setShowAllDisk] = useState(false);

  const surfaces = inventory.providers.flatMap((report) => report.detection.surfaces);
  const attention = useMemo(() => attentionItems(inventory, duplicates, overrides), [inventory, duplicates, overrides]);
  const used = useMemo(() => topUsed(inventory, usage, TOP_USED), [inventory, usage]);
  // The count matches what the list shows under "No recorded use"; how many of those are the user's own is said too.
  const unusedSkills = useMemo(() => unusedOf(inventory, usage, "skill").length, [inventory, usage]);
  const unusedOwnSkills = useMemo(() => unusedOwn(inventory, usage, "skill").length, [inventory, usage]);
  const heaviest = useMemo(
    () =>
      inventory.entities
        .filter((entity) => entity.kind === "project" && entity.sizeBytes > 0)
        .sort((a, b) => b.sizeBytes - a.sizeBytes)
        .slice(0, LARGEST_PROJECTS),
    [inventory],
  );
  const recent = useMemo(() => sortProjects(summariseProjects(inventory), "recent").slice(0, RECENT_PROJECTS), [inventory]);
  const byKind = useMemo(() => {
    const groups = new Map<Kind, Inventory["entities"]>();
    for (const entity of inventory.entities) {
      const list = groups.get(entity.kind);
      if (list) {
        list.push(entity);
      } else {
        groups.set(entity.kind, [entity]);
      }
    }
    return groups;
  }, [inventory]);

  const disk = useMemo(() => inventory.disk.slice().sort((a, b) => b.bytes - a.bytes), [inventory]);
  const totalBytes = disk.reduce((sum, entry) => sum + entry.bytes, 0);
  const largest = disk[0]?.bytes ?? 0;
  const segments = useMemo(() => diskSegments(inventory.disk, SEGMENT_COLOURS.length - 1), [inventory]);
  const segmentPercents = useMemo(() => sharePercents(segments.map((segment) => segment.bytes)), [segments]);
  const diskRows = showAllDisk ? disk : disk.slice(0, DISK_ROWS);
  const mostSessions = used[0]?.usage.sessions ?? 0;
  const byTool = surfaces
    .map((surface) => ({
      surface: surface.surface,
      bytes: disk.filter((entry) => entry.surface === surface.surface).reduce((sum, entry) => sum + entry.bytes, 0),
    }))
    .filter((tool) => tool.bytes > 0);

  function openFolder(path: string) {
    openDiskFolder(path).catch((error: unknown) => bench.notify({ tone: "error", text: errorText(error) }));
  }

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="mx-auto grid max-w-[96rem] gap-4 p-4 lg:grid-cols-12">
        {/* What this machine holds, in one glance. */}
        <section
          aria-label="Summary"
          className="relative overflow-hidden rounded-xl border border-line bg-surface shadow-card lg:col-span-8"
        >
          <div
            aria-hidden="true"
            className="plot-screen pointer-events-none absolute inset-0 [mask-image:linear-gradient(to_left,black,transparent_62%)]"
          />
          <div className="relative flex h-full flex-wrap items-stretch gap-x-10 gap-y-5 p-6">
            <div className="flex min-w-72 flex-1 flex-col gap-4">
              <p className="flex items-center gap-1.5 text-[11px] font-medium tracking-wider text-accent uppercase">
                <ScanSearch size={13} aria-hidden="true" />
                This machine
              </p>
              <div>
                <h2 className="text-2xl leading-tight font-semibold tracking-tight">What your AI assistants keep on disk</h2>
                <p className="mt-2 text-[13px] text-dim">{headline(inventory)}</p>
              </div>
              <ul aria-label="Tools found" className="flex flex-wrap gap-2">
                {surfaces.map((surface) => (
                  <li key={surface.surface}>
                    <Badge tone={surface.installed ? "success" : "neutral"} icon={surface.installed ? CircleCheck : undefined}>
                      {surfaceLabel(surface.surface)}
                      {surface.installed ? "" : " not found"}
                    </Badge>
                  </li>
                ))}
              </ul>
              <div className="mt-auto flex flex-wrap gap-2 pt-1">
                <Button variant="primary" icon={Waypoints} onClick={() => bench.navigate({ type: "map", focus: null })}>
                  Explore the map
                </Button>
                <Button icon={Compass} onClick={() => bench.discover("skill")}>
                  Browse the catalog
                </Button>
              </div>
            </div>

            <div className="flex w-64 shrink-0 flex-col justify-center gap-3 rounded-xl border border-line bg-surface/80 p-4">
              <p className="flex items-baseline justify-between gap-3">
                <span className="text-[11px] font-medium tracking-wider text-dim uppercase">On disk</span>
                <span className="text-xl leading-none font-semibold">{formatBytes(totalBytes)}</span>
              </p>
              {byTool.map((tool) => (
                <div key={tool.surface}>
                  <p className="mb-1 flex items-baseline justify-between gap-3 text-xs">
                    <span>{surfaceLabel(tool.surface)}</span>
                    <span className="text-dim">{formatBytes(tool.bytes)}</span>
                  </p>
                  <TickBar value={totalBytes > 0 ? tool.bytes / totalBytes : 0} colour={tool.surface === "claude-desktop" ? "var(--violet)" : undefined} />
                </div>
              ))}
            </div>
          </div>
        </section>

        <Card
          title="Needs attention"
          icon={ShieldCheck}
          className="max-h-80 lg:col-span-4 lg:h-0 lg:max-h-none lg:min-h-full"
          aside={attention.length > 0 ? <Badge tone="warn">{attention.length}</Badge> : undefined}
        >
          {attention.length === 0 ? (
            <EmptyState icon={CircleCheck} title="All clear">
              Every file was understood, nothing is duplicated and nothing is broken.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-line">
              {attention.map((item) => (
                <li key={item.id} className="flex items-start gap-3 px-4 py-3">
                  <LevelBadge level={item.level} />
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] break-words">{item.title}</p>
                    {item.detail && <p className="mt-0.5 text-xs break-words text-dim">{item.detail}</p>}
                    <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                      {item.action && (
                        <button
                          type="button"
                          onClick={() => bench.navigate(item.action!.view)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
                        >
                          {item.action.label}
                          <ArrowRight size={12} aria-hidden="true" />
                        </button>
                      )}
                      {item.cleanup && (
                        <button
                          type="button"
                          onClick={() => {
                            const ids = new Set(item.cleanup!.entityIds);
                            bench.removeMany(inventory.entities.filter((entity) => ids.has(entity.id)));
                          }}
                          className="text-xs font-medium text-danger hover:underline"
                        >
                          {item.cleanup.label}
                        </button>
                      )}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <section aria-label="Inventory" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 lg:col-span-12">
          {KIND_ORDER.map((kind) => (
            <StatTile
              key={kind}
              kind={kind}
              count={inventory.counts.find((entry) => entry.kind === kind)?.count ?? 0}
              breakdown={scopeBreakdown(byKind.get(kind) ?? [])}
              onOpen={() => bench.navigate(listOf(kind))}
            />
          ))}
        </section>

        <ActivityHeatmap
          entities={inventory.entities}
          nowMs={inventory.scannedAtMs}
          onSelectDay={(day) => bench.navigate(listShowing("session", `day-${day.key}`))}
          withClaude={bench.tool === null || bench.tool.id === "claude"}
          className="lg:col-span-12"
        />

        <Card title="Most used" icon={Activity} description="By sessions, from transcript records" className="lg:col-span-4">
          {used.length === 0 ? (
            <EmptyState icon={Activity} title="No recorded use yet">
              {bench.tool === null || bench.tool.id === "claude"
                ? "Recent sessions of Claude Code record which skills, MCP servers and subagents they used."
                : `Only Claude Code's sessions record which skills, MCP servers and subagents they used. ${bench.tool.name}'s do not.`}
            </EmptyState>
          ) : (
            <>
              <ul className="divide-y divide-line/60">
                {used.map(({ entity, usage: itemUsage }) => (
                  <li key={entity.id}>
                    <button
                      type="button"
                      onClick={() => bench.showInMap(entity)}
                      title="Show in the map, with the sessions that used it"
                      className="flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-raised/70"
                    >
                      <KindTile kind={entity.kind} scope={entity.scope} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium">{entity.name}</span>
                        <span className="block text-[11px] text-dim">{KIND_TAG[entity.kind]}</span>
                      </span>
                      <span className="w-24 shrink-0">
                        <span className="mb-1 block text-right text-xs whitespace-nowrap text-dim">{plural(itemUsage.sessions, "session")}</span>
                        <TickBar value={mostSessions > 0 ? itemUsage.sessions / mostSessions : 0} className="h-1.5" />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {unusedSkills > 0 && (
                <p className="border-t border-line px-4 py-2.5 text-xs text-dim">
                  {plural(unusedSkills, "skill")} {unusedSkills === 1 ? "has" : "have"} no recorded use
                  {unusedOwnSkills !== unusedSkills ? ` (${formatCount(unusedOwnSkills)} of your own)` : ""}.{" "}
                  <button type="button" onClick={() => bench.navigate(listShowing("skill", "unused"))} className="text-accent underline underline-offset-2">
                    Show them
                  </button>
                </p>
              )}
            </>
          )}
        </Card>

        <Card
          title="Recent projects"
          icon={FolderGit2}
          className="lg:col-span-4"
          aside={
            <Button size="sm" variant="ghost" onClick={() => bench.navigate(listOf("project"))}>
              All projects
            </Button>
          }
        >
          {recent.length === 0 ? (
            <EmptyState icon={FolderGit2} title="No projects yet">
              Run one of your AI tools in a folder, then rescan.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-line/60">
              {recent.map((project) => (
                <li key={project.entity.id}>
                  <RowButton icon={KIND_META.project.icon} onClick={() => bench.navigate(listOf("project", project.entity.id))}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{project.entity.name}</span>
                      <span className="block truncate text-[11px] text-dim">{project.entity.source.path}</span>
                    </span>
                    <span className="shrink-0 text-right text-xs text-dim">
                      <span className="block">{plural(project.sessions, "session")}</span>
                      <span className="block text-[11px]">{formatRelative(project.lastActivityMs)}</span>
                    </span>
                  </RowButton>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Tools found" icon={ScanSearch} className="lg:col-span-4">
          <ul className="divide-y divide-line/60">
            {surfaces.map((surface) => (
              <li key={surface.surface} className="px-4 py-3">
                <p className="flex items-center gap-2 text-[13px] font-medium">
                  {surfaceLabel(surface.surface)}
                  <Badge tone={surface.installed ? "success" : "neutral"}>{surface.installed ? "Found" : "Not found"}</Badge>
                  {surface.version && <span className="text-xs font-normal text-dim">{surface.version}</span>}
                </p>
                {surface.roots.map((root) => (
                  <p key={root} className="mt-1 text-xs break-all text-dim">
                    {root}
                  </p>
                ))}
                {surface.notes.map((note) => (
                  <p key={note} className="mt-1.5 text-xs text-dim">
                    {note}
                  </p>
                ))}
              </li>
            ))}
          </ul>
        </Card>

        <Card
          title="Storage"
          icon={HardDrive}
          description={`${formatBytes(totalBytes)} across ${plural(disk.length, "folder")}, largest first`}
          className="lg:col-span-12"
          aside={
            disk.length > DISK_ROWS ? (
              <Button size="sm" variant="ghost" aria-expanded={showAllDisk} onClick={() => setShowAllDisk((value) => !value)}>
                {showAllDisk ? "Show largest only" : `Show all ${disk.length}`}
              </Button>
            ) : undefined
          }
        >
          {segments.length > 0 && (
            <div className="border-b border-line px-4 py-3.5">
              <div aria-hidden="true" className="flex h-2 gap-0.5 overflow-hidden rounded-full">
                {segments.map((segment, index) => (
                  <span
                    key={segment.label}
                    style={{ flexGrow: Math.max(segment.share, 0.004), background: SEGMENT_COLOURS[Math.min(index, SEGMENT_COLOURS.length - 1)] }}
                    className="min-w-0.5 basis-0 rounded-full"
                  />
                ))}
              </div>
              <ul className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 text-xs text-dim">
                {segments.map((segment, index) => (
                  <li key={segment.label} className="flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 rounded-[3px]"
                      style={{ background: SEGMENT_COLOURS[Math.min(index, SEGMENT_COLOURS.length - 1)] }}
                    />
                    <span className="text-fg">{segment.label}</span>
                    {formatBytes(segment.bytes)} · {segmentPercents[index]}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {heaviest.length > 0 && (
            <div className="border-b border-line px-4 py-3.5">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <p className="text-xs font-medium">Sessions by project, largest first</p>
                <button
                  type="button"
                  onClick={() => bench.navigate(largestSessions())}
                  className="text-xs font-medium text-accent hover:underline"
                >
                  Largest sessions of all projects
                </button>
              </div>
              <ul className="grid gap-x-8 gap-y-1 sm:grid-cols-2">
                {heaviest.map((project) => (
                  <li key={project.id}>
                    <button
                      type="button"
                      onClick={() => bench.navigate(largestSessions(project.project))}
                      title={`Open the sessions of ${project.name}, largest first`}
                      className="flex w-full items-center gap-3 rounded-md px-1.5 py-1 text-left text-[13px] hover:bg-raised/70"
                    >
                      <span className="min-w-0 flex-1 truncate">{project.name}</span>
                      <TickBar value={project.sizeBytes / heaviest[0].sizeBytes} className="hidden h-1.5 w-28 shrink-0 sm:block" />
                      <span className="w-20 shrink-0 text-right text-xs whitespace-nowrap">{formatBytes(project.sizeBytes)}</span>
                      <span className="w-20 shrink-0 text-right text-xs whitespace-nowrap text-dim">
                        {plural(Number(project.attrs.sessions) || 0, "session")}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-line text-left text-xs text-dim">
                <th scope="col" className="px-4 py-2 font-normal">
                  Folder
                </th>
                <th scope="col" className="hidden px-4 py-2 font-normal sm:table-cell">
                  Tool
                </th>
                <th scope="col" className="hidden px-4 py-2 font-normal lg:table-cell">
                  <span className="sr-only">Share of the largest folder</span>
                </th>
                <th scope="col" className="px-4 py-2 text-right font-normal">
                  Size
                </th>
                <th scope="col" className="hidden px-4 py-2 text-right font-normal sm:table-cell">
                  Files
                </th>
                <th scope="col" className="w-10 px-2 py-2">
                  <span className="sr-only">Open</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {diskRows.map((entry) => (
                <tr key={`${entry.surface}|${entry.path}|${entry.label}`} className="border-b border-line/60 last:border-b-0 hover:bg-raised/70">
                  <td className="px-4 py-1.5">
                    <span className="block font-medium break-all">{entry.label}</span>
                    <span className="block text-[11px] break-all text-dim">{entry.path}</span>
                  </td>
                  <td className="hidden px-4 py-1.5 whitespace-nowrap sm:table-cell">
                    <SurfaceBadge surface={entry.surface} />
                  </td>
                  <td className="hidden w-48 px-4 py-1.5 lg:table-cell">
                    <TickBar value={largest > 0 ? entry.bytes / largest : 0} />
                  </td>
                  <td className="px-4 py-1.5 text-right whitespace-nowrap">{formatBytes(entry.bytes)}</td>
                  <td className="hidden px-4 py-1.5 text-right whitespace-nowrap text-dim sm:table-cell">{formatCount(entry.files)}</td>
                  <td className="px-2 py-1.5 text-right">
                    <IconButton icon={FolderOpen} size="sm" label={`${revealLabel()}: ${entry.label}`} onClick={() => openFolder(entry.path)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
    </div>
  );
}

/** Which tool a folder belongs to. */
function SurfaceBadge({ surface }: { surface: string }) {
  return <Badge tone={surface === "claude-desktop" ? "violet" : "accent"}>{surfaceLabel(surface)}</Badge>;
}
