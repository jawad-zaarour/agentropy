import {
  CircleCheck,
  Compass,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  MousePointerClick,
  PackageCheck,
  RefreshCw,
  Search,
  SearchX,
  Star,
  TriangleAlert,
  WifiOff,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useWorkbench } from "../../app/workbench";
import { Badge, KindTile } from "../../components/ui/Badge";
import { Button, IconButton } from "../../components/ui/Button";
import { Card, EmptyState, Eyebrow, TickBar } from "../../components/ui/Card";
import { Checkbox, Input } from "../../components/ui/Field";
import { Segmented, type SegmentOption } from "../../components/ui/Segmented";
import {
  type CatalogCompanionFile,
  type CatalogItem,
  type CatalogKind,
  type Entity,
  errorText,
  type HookFile,
  openExternalUrl,
  type Scope,
  type SkillExtraFile,
} from "../../lib/api";
import { formatBytes, formatCompact, formatCount, plural } from "../../lib/format";
import { CATALOG_KINDS, type CreateTarget } from "../../lib/kinds";
import { revealLabel } from "../../lib/platform";
import { readBy, scopeProblem, type Tool, toolsForCatalog, toolWord } from "../../lib/tools";
import { extractProjects, livesAt, toSlug } from "../create/builders";
import { placesNotOffered, placesOf, ToolPicker } from "../create/parts";
import { ScopePicker } from "../create/ScopePicker";
import { Markdown } from "../editors/Markdown";
import {
  CATALOG_LABEL,
  type CatalogSort,
  countsStars,
  destinationPath,
  EXAMPLE_TOPICS,
  indexInstalled,
  installedAt,
  LOCAL_KIND,
  sortItems,
  sourceName,
} from "./catalog";
import { hookFilesFor, needsProject } from "./hookFiles";
import { installedLabel, installsOf, knownHookCommand, placeOf, rememberHookCommand } from "./installed";
import { PluginPanel } from "./PluginPanel";
import { useCatalogDetail, useCatalogResults, useCompanionText } from "./useCatalog";

interface DiscoverViewProps {
  kind: CatalogKind;
  onKind: (kind: CatalogKind) => void;
  entities: Entity[];
  /** Where installs go by default: set when the catalog was opened from a project. */
  target: CreateTarget | null;
  /** The tool installs are for by default: the one the screens are narrowed to, or the one a dialog was open for. */
  toolId: string | null;
}

const KIND_TABS: SegmentOption<CatalogKind>[] = CATALOG_KINDS.map((kind) => ({ value: kind, label: CATALOG_LABEL[kind].many }));

const SORTS: SegmentOption<CatalogSort>[] = [
  { value: "match", label: "Best match" },
  { value: "installs", label: "Most installed" },
];

type Tab = "readme" | "files";

/** Why a hook cannot be Global when its script lives in the project folder. */
const PROJECT_ONLY = "This hook keeps its script in the project folder, so it goes into a project. As a Global hook it would look for the script in every project.";

function CountLabel({ item }: { item: CatalogItem }) {
  if (item.installs === null || item.installs <= 0) {
    return null;
  }
  const stars = countsStars(item);
  const Icon = stars ? Star : Download;
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 text-[11px] text-dim"
      title={stars ? `${formatCount(item.installs)} stars on the repository` : `${formatCount(item.installs)} installs`}
    >
      <Icon size={11} aria-hidden="true" />
      {formatCompact(item.installs)}
      <span className="sr-only">{stars ? " stars" : " installs"}</span>
    </span>
  );
}

interface ResultRowProps {
  item: CatalogItem;
  selected: boolean;
  /** Where it is installed already ("Installed · Global"), with every place for the hint. Null when it is not. */
  installed: { label: string; places: string[] } | null;
  onSelect: () => void;
}

function ResultRow({ item, selected, installed, onSelect }: ResultRowProps) {
  // A plugin's marketplace is on its badge already; its version tells more.
  const second =
    item.kind === "plugin"
      ? item.version
        ? `Version ${item.version}`
        : ""
      : `${item.author}${item.category && item.category !== item.author ? ` · ${item.category}` : ""}`;
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      onClick={onSelect}
      className={`flex w-full items-start gap-3 border-b border-line/60 px-4 py-3 text-left transition-colors duration-150 ${
        selected ? "bg-accent-soft/60 shadow-[inset_2px_0_0_var(--accent)]" : "hover:bg-raised/70"
      }`}
    >
      <KindTile kind={LOCAL_KIND[item.kind]} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px] font-semibold">{item.name}</span>
          {installed && (
            <span className="shrink-0" title={`Installed in: ${installed.places.join(", ")}`}>
              <Badge tone="success" icon={CircleCheck}>
                {installed.label}
              </Badge>
            </span>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-2">
            <CountLabel item={item} />
            <Badge tone="outline">{sourceName(item)}</Badge>
          </span>
        </span>
        {second && <span className="mt-0.5 block truncate text-xs text-dim">{second}</span>}
        {item.description && <span className="mt-1 line-clamp-2 block text-xs">{item.description}</span>}
      </span>
    </button>
  );
}

function ResultSkeleton() {
  return (
    <div aria-hidden="true" className="space-y-px">
      {[0, 1, 2, 3, 4].map((row) => (
        <div key={row} className="flex items-start gap-3 border-b border-line/60 px-4 py-3">
          <div className="skeleton h-8 w-8 rounded-lg" />
          <div className="flex-1 space-y-2">
            <div className="skeleton h-3.5 w-2/5" />
            <div className="skeleton h-3 w-3/5" />
            <div className="skeleton h-3 w-4/5" />
          </div>
        </div>
      ))}
    </div>
  );
}

interface InstallProgress {
  done: number;
  total: number;
  file: string;
}

interface DetailProps {
  item: CatalogItem;
  /** What the tool that is installed for reads, and the projects. */
  entities: Entity[];
  installed: Map<string, Entity[]>;
  target: CreateTarget | null;
  /** The tool the entry is installed for. Null when no installed tool takes this kind of entry. */
  tool: Tool | null;
  /** The tools it could be installed for, and how to choose another. */
  able: Tool[];
  onTool: (toolId: string) => void;
  /** Called with a hook's command once the entry is read, so the list can mark it as installed. */
  onHookCommand: (itemId: string, command: string) => void;
}

/** One catalog entry in full: what it is, what is in it, and where to install it. */
function CatalogDetailPanel({ item, entities, installed, target, tool, able, onTool, onHookCommand }: DetailProps) {
  const bench = useWorkbench();
  const projects = useMemo(() => extractProjects(entities), [entities]);
  const { detail, loading, error } = useCatalogDetail(item);

  const [tab, setTab] = useState<Tab>("readme");
  const [openFile, setOpenFile] = useState<CatalogCompanionFile | null>(null);
  const [raw, setRaw] = useState(false);
  const fileText = useCompanionText(openFile);

  const [scope, setScope] = useState<Scope>(target?.scope ?? "user");
  const [project, setProject] = useState<string>(target?.project ?? projects[0]?.key ?? "");
  const [name, setName] = useState(item.slug);
  const [matcher, setMatcher] = useState<string | null>(null);
  const [withFiles, setWithFiles] = useState(true);
  const [progress, setProgress] = useState<InstallProgress | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);

  const isHook = item.kind === "hook";
  const one = CATALOG_LABEL[item.kind].one;
  const markdown = detail?.content ?? item.content ?? null;
  const hook = detail?.hookPreset ?? item.hookPreset ?? null;
  const sourceUrl = detail?.sourceUrl ?? item.sourceUrl ?? null;
  const description = detail?.description || item.description;
  const effectiveMatcher = matcher ?? hook?.matcher ?? "";
  // The scripts a hook's command runs. One that lives in the project folder ties the hook to a project.
  const hookFiles = useMemo(() => detail?.hookFiles ?? [], [detail]);
  const hookNotes = detail?.hookNotes ?? [];
  const projectOnly = isHook && needsProject(hookFiles);
  // Skills and subagents have no "local only": fall back to the shared project scope.
  const effectiveScope: Scope = isHook ? (projectOnly && scope === "user" ? "project" : scope) : scope === "project-local" ? "project" : scope;
  // What comes with the entry: a skill's own files, or the copies of a hook's files that fit where it goes.
  const files: CatalogCompanionFile[] = useMemo(
    () => (isHook ? hookFilesFor(effectiveScope, hookFiles) : (detail?.companionFiles ?? [])),
    [isHook, effectiveScope, hookFiles, detail],
  );

  const slug = toSlug(name);
  const destination: CreateTarget = { scope: effectiveScope, project: effectiveScope === "user" ? null : project };
  // A hook has no name to be installed under: it is recognised by what it runs.
  const hookInstalls = useMemo(() => (isHook && hook ? installsOf(item, entities, hook.action) : []), [isHook, hook, item, entities]);
  const existing = isHook ? (hookInstalls.find((entity) => livesAt(entity, destination)) ?? null) : installedAt(installed, slug, destination);
  const elsewhere = (isHook ? hookInstalls : (installed.get(slug.toLowerCase()) ?? [])).filter((entity) => entity !== existing);
  const projectNames = useMemo(() => new Map(projects.map((option) => [option.key, option.name])), [projects]);
  const elsewherePlaces = [...new Set(elsewhere.map((entity) => placeOf(entity, projectNames)))];
  const hookCommand = isHook && hook ? hook.action : null;
  useEffect(() => {
    if (hookCommand !== null) {
      onHookCommand(item.id, hookCommand);
    }
  }, [item.id, hookCommand, onHookCommand]);
  const totalBytes = files.reduce((sum, file) => sum + (file.sizeBytes ?? 0), 0);
  const toolId = tool?.id ?? "claude";
  const forClaude = toolId === "claude";
  const localKind = LOCAL_KIND[item.kind];

  const ready =
    !loading &&
    progress === null &&
    tool !== null &&
    scopeProblem(tool, localKind, effectiveScope) === null &&
    (effectiveScope === "user" || project !== "") &&
    (isHook ? hook !== null : slug.length > 0 && markdown !== null);

  async function openSource(url: string) {
    try {
      await openExternalUrl(url);
    } catch (failure) {
      bench.notify({ tone: "error", text: errorText(failure) });
    }
  }

  async function downloadFiles(): Promise<SkillExtraFile[]> {
    const extra: SkillExtraFile[] = [];
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      setProgress({ done: index, total: files.length, file: file.relativePath });
      extra.push({ relativePath: file.relativePath, content: await fileText.load(file) });
    }
    setProgress({ done: files.length, total: files.length, file: "" });
    return extra;
  }

  async function install() {
    if (!ready) {
      return;
    }
    setInstallError(null);
    const overwrite = existing !== null;
    if (item.kind === "hook" && hook) {
      // The scripts go with the hook: without them it would do nothing.
      let scripts: HookFile[] = [];
      if (files.length > 0) {
        try {
          const texts = await downloadFiles();
          scripts = texts.map((file) => ({
            path: file.relativePath,
            content: file.content,
            executable: hookFiles.find((known) => known.relativePath === file.relativePath)?.executable ?? false,
          }));
        } catch (failure) {
          setInstallError(`Could not download the hook's files: ${errorText(failure)}`);
          setProgress(null);
          return;
        }
      }
      setProgress(null);
      const trimmed = effectiveMatcher.trim();
      bench.submitChange("Install hook", trimmed ? `${hook.event} [${trimmed}]` : hook.event, {
        change: "create-hook",
        input: { ...hook, scope: effectiveScope, project: destination.project, matcher: trimmed, provider: toolId },
        files: scripts,
      });
      return;
    }
    if (markdown === null) {
      return;
    }
    if (item.kind === "agent") {
      bench.submitChange("Install subagent", slug, {
        change: "create-agent",
        scope: effectiveScope,
        project: destination.project,
        slug,
        content: markdown,
        overwrite,
        provider: toolId,
      });
      return;
    }
    let extraFiles: SkillExtraFile[] = [];
    if (withFiles && files.length > 0) {
      try {
        extraFiles = await downloadFiles();
      } catch (failure) {
        setInstallError(`Could not download the skill's files: ${errorText(failure)}`);
        setProgress(null);
        return;
      }
    }
    setProgress(null);
    bench.submitChange("Install skill", slug, {
      change: "create-skill",
      scope: effectiveScope,
      project: destination.project,
      slug,
      content: markdown,
      extraFiles,
      overwrite,
      provider: toolId,
    });
  }

  const tabs: SegmentOption<Tab>[] = [
    { value: "readme", label: isHook ? "Definition" : item.kind === "skill" ? "SKILL.md" : "Instructions", icon: FileText },
    // A skill's own file is counted with the files that come with it; a hook's definition is not a file.
    ...(files.length > 0 ? [{ value: "files" as const, label: `Files (${isHook ? files.length : files.length + 1})`, icon: FolderOpen }] : []),
  ];
  // The files tab goes when the files do: a hook's files depend on where it is installed.
  const shownTab: Tab = tab === "files" && files.length === 0 ? "readme" : tab;
  const shownText = shownTab === "files" && openFile ? fileText.text : markdown;
  const shownIsMarkdown = !(shownTab === "files" && openFile) || openFile.relativePath.toLowerCase().endsWith(".md");

  return (
    <Card label={`Catalog entry ${item.name}`} className="min-h-0 flex-[6]">
      <div className="shrink-0 border-b border-line p-4">
        <div className="flex items-start gap-3">
          <KindTile kind={LOCAL_KIND[item.kind]} size="lg" />
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] leading-snug font-semibold break-words">{item.name}</h2>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-dim">
              <span className="break-all">{item.author}</span>
              {item.category && <span>· {item.category}</span>}
              <CountLabel item={item} />
              <Badge tone="outline">{sourceName(item)}</Badge>
            </p>
          </div>
          {sourceUrl && (
            <Button size="sm" icon={ExternalLink} onClick={() => void openSource(sourceUrl)} title={`Open ${sourceUrl} in your browser`}>
              Source
            </Button>
          )}
        </div>
        {description && <p className="mt-3 text-[13px]">{description}</p>}
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 pt-3">
          <Segmented
            label="What to show"
            value={shownTab}
            onChange={(next) => {
              setTab(next);
              setOpenFile(null);
            }}
            options={tabs}
            size="sm"
          />
          {!isHook && (
            <Checkbox checked={raw} onChange={setRaw}>
              <span className="text-xs text-dim">Show source</span>
            </Checkbox>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-4 py-3" tabIndex={0} role="group" aria-label="Preview">
          {loading ? (
            <div role="status" aria-label={`Fetching the ${one}`} className="space-y-2">
              <div className="skeleton h-4 w-2/5" />
              <div className="skeleton h-3 w-full" />
              <div className="skeleton h-3 w-11/12" />
              <div className="skeleton h-3 w-3/5" />
            </div>
          ) : error ? (
            <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-[13px] text-danger">
              Could not fetch this {one}: {error}
            </p>
          ) : isHook && hook && shownTab === "readme" ? (
            <div className="space-y-3">
              <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13px]">
                <dt className="text-xs leading-5 text-dim">Runs on</dt>
                <dd>{hook.event}</dd>
                <dt className="text-xs leading-5 text-dim">Handler</dt>
                <dd>{hook.handlerType}</dd>
                <dt className="text-xs leading-5 text-dim">Timeout</dt>
                <dd>{hook.timeout ? `${hook.timeout} s` : "Claude Code's default"}</dd>
              </dl>
              <div>
                <Eyebrow className="mb-1.5">{hook.handlerType === "http" ? "Calls" : hook.handlerType === "command" ? "Runs this command" : "Prompt"}</Eyebrow>
                <pre className="overflow-x-auto rounded-lg border border-line bg-raised p-3 text-[12.5px] leading-relaxed break-all whitespace-pre-wrap">
                  {hook.action}
                </pre>
                <p className="mt-1.5 text-xs text-dim">Read the command before installing: a hook runs on your machine with your permissions.</p>
              </div>
              {files.length > 0 && (
                <div>
                  <Eyebrow className="mb-1.5">{files.length === 1 ? "Comes with this file" : `Comes with these ${files.length} files`}</Eyebrow>
                  <ul className="space-y-1 text-[13px]">
                    {files.map((file) => (
                      <li key={file.relativePath}>
                        <button
                          type="button"
                          onClick={() => {
                            setTab("files");
                            setOpenFile(file);
                          }}
                          className="text-left break-all text-accent underline underline-offset-2"
                        >
                          {file.relativePath}
                        </button>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1.5 text-xs text-dim">
                    The command runs {files.length === 1 ? "it" : "them"}. {files.length === 1 ? "It is" : "They are"} installed with the hook, as downloaded. Open a file to
                    read it first.
                  </p>
                </div>
              )}
              {hookNotes.length > 0 && (
                <ul className="space-y-1.5 rounded-lg bg-warn-soft px-3 py-2.5">
                  {hookNotes.map((note) => (
                    <li key={note} className="flex gap-2 text-[13px]">
                      <TriangleAlert size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-warn" />
                      <span className="min-w-0 break-words">{note}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : shownTab === "files" && !openFile ? (
            <ul className="divide-y divide-line/60 rounded-lg border border-line">
              {!isHook && (
                <li>
                  <button type="button" onClick={() => setTab("readme")} className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-[13px] hover:bg-raised/70">
                    <FileText size={14} aria-hidden="true" className="shrink-0 text-dim" />
                    <span className="min-w-0 flex-1 truncate font-medium">SKILL.md</span>
                  </button>
                </li>
              )}
              {files.map((file) => (
                <li key={file.relativePath}>
                  <button
                    type="button"
                    onClick={() => setOpenFile(file)}
                    className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-[13px] hover:bg-raised/70"
                  >
                    <FileText size={14} aria-hidden="true" className="shrink-0 text-dim" />
                    <span className="min-w-0 flex-1 truncate">{file.relativePath}</span>
                    {file.sizeBytes !== null && <span className="shrink-0 text-xs text-dim">{formatBytes(file.sizeBytes)}</span>}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <>
              {shownTab === "files" && openFile && (
                <p className="mb-3 flex items-center gap-2 text-xs">
                  <button type="button" onClick={() => setOpenFile(null)} className="text-accent underline underline-offset-2">
                    All files
                  </button>
                  <span className="text-dim">/</span>
                  <span className="min-w-0 truncate font-medium">{openFile.relativePath}</span>
                </p>
              )}
              {shownTab === "files" && fileText.loading ? (
                <div role="status" aria-label="Fetching the file" className="space-y-2">
                  <div className="skeleton h-3 w-full" />
                  <div className="skeleton h-3 w-4/5" />
                </div>
              ) : shownTab === "files" && fileText.error ? (
                <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-[13px] text-danger">
                  {fileText.error}
                </p>
              ) : shownText !== null ? (
                shownIsMarkdown && !raw ? (
                  <Markdown text={shownText} />
                ) : (
                  <pre className="overflow-x-auto rounded-lg border border-line bg-raised p-3 text-[12.5px] leading-relaxed whitespace-pre-wrap">{shownText}</pre>
                )
              ) : (
                <p className="text-[13px] text-dim">This entry has no preview.</p>
              )}
            </>
          )}
        </div>
      </div>

      {/* Where it goes and the button that sends it there: kept short, so the preview above has the room. */}
      <div className="shrink-0 space-y-2.5 border-t border-line bg-bg p-4">
        {existing && (
          <div className="flex items-center gap-2 rounded-lg bg-success-soft px-3 py-1.5 text-xs">
            <PackageCheck size={14} aria-hidden="true" className="shrink-0 text-success" />
            <span className="min-w-0 flex-1 truncate" title={existing.source.path}>
              <span className="font-medium text-success">Installed here.</span> {existing.source.path}
            </span>
            <IconButton icon={FolderOpen} size="sm" label={revealLabel()} onClick={() => bench.reveal(existing.id)} />
            <Button size="sm" onClick={() => bench.showInList(existing)}>
              Open
            </Button>
          </div>
        )}
        {elsewhere.length > 0 && (
          <p className="text-xs text-dim">
            {isHook ? "This hook is" : `A ${one} with this name is`} {existing ? "also" : "already"} installed in: {elsewherePlaces.join(", ")}.
            {existing ? "" : isHook ? " Installing here adds it to this place too." : " Installing here adds a separate copy."}
          </p>
        )}

        <ToolPicker choice={{ able, toolId, setToolId: onTool }} label="Install for" />
        {tool === null && (
          <p role="alert" className="rounded-md bg-warn-soft px-3 py-2 text-xs text-warn">
            None of the tools on this machine takes a {one} from the catalog.
          </p>
        )}
        <ScopePicker
          compact
          label="Install to"
          scope={effectiveScope}
          onScope={setScope}
          project={project}
          onProject={setProject}
          projects={projects}
          allowProjectLocal={isHook && forClaude}
          unavailable={{ ...placesNotOffered(tool, localKind), ...(projectOnly ? { user: PROJECT_ONLY } : {}) }}
          paths={
            forClaude
              ? {
                  user: destinationPath(item.kind, "user", slug),
                  project: destinationPath(item.kind, "project", slug),
                  "project-local": destinationPath(item.kind, "project-local", slug),
                }
              : placesOf(tool, localKind, slug)
          }
        />
        {!forClaude && item.kind === "agent" && (
          <p className="text-xs text-dim">{toolWord(tool)} gets its name, its description and its instructions, written in its own form.</p>
        )}
        {projectOnly && <p className="text-xs text-dim">{PROJECT_ONLY}</p>}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {isHook ? (
            <label className="flex min-w-48 flex-1 items-center gap-2">
              <span className="shrink-0 text-xs font-medium text-dim" title="A regular expression. Empty means every tool.">
                For tools matching
              </span>
              <Input value={effectiveMatcher} onChange={(event) => setMatcher(event.target.value)} placeholder="Every tool" className="h-7 text-xs" />
            </label>
          ) : (
            <label className="flex min-w-48 flex-1 items-center gap-2">
              <span className="shrink-0 text-xs font-medium text-dim">Install as</span>
              <Input value={name} onChange={(event) => setName(event.target.value)} aria-invalid={slug.length === 0} className="h-7 text-xs" />
            </label>
          )}
          <Button variant="primary" icon={Download} disabled={!ready} loading={progress !== null} onClick={() => void install()}>
            {progress ? "Downloading…" : existing ? (isHook ? "Install again…" : `Reinstall ${one}…`) : `Install ${one}…`}
          </Button>
        </div>
        {!isHook && slug.length === 0 && (
          <p role="alert" className="text-xs text-danger">
            A name needs at least one letter or digit.
          </p>
        )}

        {item.kind === "skill" && files.length > 0 && (
          <Checkbox checked={withFiles} onChange={setWithFiles}>
            <span className="text-xs">
              {files.length === 1 ? "Include the file that comes with it" : `Include the ${files.length} files that come with it`}
              <span className="text-dim"> ({formatBytes(totalBytes)})</span>
            </span>
          </Checkbox>
        )}
        {progress && progress.total > 0 && (
          <div role="status" className="space-y-1">
            <TickBar value={progress.done / progress.total} />
            <p className="truncate text-xs text-dim">
              Downloading {Math.min(progress.done + 1, progress.total)} of {progress.total}
              {progress.file ? `: ${progress.file}` : ""}
            </p>
          </div>
        )}
        {installError && (
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">
            {installError}
          </p>
        )}
        <p className="text-xs text-dim">
          {existing && !isHook ? "Reinstalling keeps the current copy in the trash for 30 days. " : ""}
          {existing && isHook ? "It is installed here already: installing again only adds a file it is missing. " : ""}
          Nothing is written until you have reviewed the plan.
        </p>
      </div>
    </Card>
  );
}

/**
 * The community catalog: browse what is popular, search the open registries
 * (and GitHub on request), read an entry in full, and install it into Global
 * or a project.
 */
export default function DiscoverView({ kind, onKind, entities: everything, target, toolId: wanted }: DiscoverViewProps) {
  const { tools, tool: narrowed } = useWorkbench();
  // The tools an entry of this kind can be installed for, and the one it is installed for now.
  const able = useMemo(() => toolsForCatalog(tools, kind), [tools, kind]);
  const [picked, setPicked] = useState<string | null>(null);
  const tool = able.find((item) => item.id === (picked ?? wanted)) ?? able[0] ?? null;
  // "Installed" means installed for that tool: what it reads. The projects stay, as places to install to.
  const entities = useMemo(
    () => (tool ? everything.filter((entity) => entity.kind === "project" || readBy(entity, tool)) : everything),
    [everything, tool],
  );
  // The tool the screens are narrowed to takes nothing of this kind from the catalog: say whose these are.
  const notFor = narrowed !== null && !able.some((item) => item.id === narrowed.id) ? narrowed : null;
  const [query, setQuery] = useState("");
  const [includeGithub, setIncludeGithub] = useState(false);
  const [sort, setSort] = useState<CatalogSort>("match");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const results = useCatalogResults(kind, query, includeGithub);
  const labels = CATALOG_LABEL[kind];

  const items = useMemo(() => sortItems(results.items, sort), [results.items, sort]);
  const installed = useMemo(() => indexInstalled(entities, kind), [entities, kind]);
  const selected = items.find((item) => item.id === selectedId) ?? null;
  const isPlugins = kind === "plugin";

  // Where each listed entry is installed already. A hook is recognised by its
  // command, which is known once its entry was opened: `hookCommands` counts
  // those, so the marks are worked out again when one more is known.
  const [hookCommands, setHookCommands] = useState(0);
  const onHookCommand = useCallback((itemId: string, command: string) => {
    if (knownHookCommand(itemId) !== command) {
      rememberHookCommand(itemId, command);
      setHookCommands((count) => count + 1);
    }
  }, []);
  const marks = useMemo(() => {
    const projectNames = new Map(extractProjects(entities).map((project) => [project.key, project.name]));
    const found = new Map<string, { label: string; places: string[] }>();
    for (const item of items) {
      const mark = installedLabel(installsOf(item, entities, item.kind === "hook" ? knownHookCommand(item.id) : null), projectNames);
      if (mark) {
        found.set(item.id, mark);
      }
    }
    return found;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `hookCommands` stands for the remembered commands, which live outside React.
  }, [items, entities, hookCommands]);

  // Keep something selected, so the right-hand side is never empty while there are results.
  useEffect(() => {
    if (items.length > 0 && !items.some((item) => item.id === selectedId)) {
      setSelectedId(items[0].id);
    }
  }, [items, selectedId]);

  const searching = results.mode === "search";
  const heading = results.loading
    ? searching
      ? items.length > 0
        ? `${plural(items.length, "result")} so far, searching on…`
        : "Searching…"
      : isPlugins
        ? "Asking Claude Code for its plugins…"
        : `Loading popular ${labels.many.toLowerCase()}…`
    : searching
      ? plural(items.length, "result")
      : isPlugins
        ? "Plugins Claude Code offers"
        : `Popular ${labels.many.toLowerCase()}`;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 p-4 lg:flex-row">
      <Card label="Catalog" className="min-h-0 flex-[5]">
        <div className="shrink-0 space-y-3 border-b border-line p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Segmented
              label="Kind of item"
              value={kind}
              onChange={(next) => {
                setSelectedId(null);
                onKind(next);
              }}
              options={KIND_TABS}
            />
            {!isPlugins && (
              <Checkbox checked={includeGithub} onChange={setIncludeGithub}>
                <span className="text-xs" title="Slower, and GitHub allows about 60 anonymous requests an hour">
                  Also search GitHub repositories
                </span>
              </Checkbox>
            )}
          </div>

          <label className="flex h-9 items-center gap-2.5 rounded-lg border border-line-strong bg-surface px-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent">
            <Search size={15} aria-hidden="true" className="shrink-0 text-dim" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={isPlugins ? "Search plugins by name or by what they do" : `Search ${labels.many.toLowerCase()}, or paste owner/repo`}
              aria-label={`Search ${labels.many.toLowerCase()}`}
              spellCheck={false}
              autoComplete="off"
              autoFocus
              className="min-w-0 flex-1 bg-transparent text-[13px] text-fg placeholder:text-dim focus:outline-none"
            />
            {results.loading && <RefreshCw size={13} aria-hidden="true" className="shrink-0 animate-spin text-dim" />}
            {query !== "" && <IconButton icon={X} label="Clear search" size="sm" onClick={() => setQuery("")} className="-mr-1.5 h-6 w-6" />}
          </label>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-dim">Try</span>
            {EXAMPLE_TOPICS[kind].map((topic) => (
              <button
                key={topic}
                type="button"
                onClick={() => setQuery(topic)}
                className="h-6 rounded-md border border-line bg-surface px-2 text-fg transition-colors duration-150 hover:border-line-strong"
              >
                {topic}
              </button>
            ))}
          </div>
        </div>

        {notFor && (
          <p role="note" className="shrink-0 border-b border-line bg-raised px-4 py-2 text-xs text-dim">
            {kind === "plugin"
              ? `These are the plugins Claude Code offers. ${notFor.name} installs its own, in ${notFor.name} itself.`
              : `The catalog's ${labels.many.toLowerCase()} are written for Claude Code: its moments and its tool names. They are installed for Claude Code. To use one in ${notFor.name}, install it, then use Copy to… on it: what fits is carried over.`}
          </p>
        )}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2">
          <p className="text-xs font-medium" aria-live="polite">
            {heading}
          </p>
          {searching && items.length > 1 && <Segmented label="Order results by" value={sort} onChange={setSort} options={SORTS} size="sm" />}
        </div>

        {results.error && (
          <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-warn-soft px-4 py-2 text-xs text-warn">
            <WifiOff size={13} aria-hidden="true" className="shrink-0" />
            <span className="min-w-0 flex-1 break-words">{results.error}</span>
            <Button size="sm" icon={RefreshCw} onClick={results.retry}>
              Try again
            </Button>
          </div>
        )}

        <div role="listbox" aria-label={`${labels.many} in the catalog`} className="min-h-0 flex-1 overflow-auto">
          {results.loading && items.length === 0 ? (
            <ResultSkeleton />
          ) : items.length === 0 ? (
            results.error ? (
              <EmptyState icon={WifiOff} title="The catalog could not be reached">
                Check your connection and try again. Everything else in agentropy works offline.
              </EmptyState>
            ) : (
              <EmptyState
                icon={SearchX}
                title={`No ${labels.many.toLowerCase()} match “${query.trim()}”`}
                action={
                  includeGithub || isPlugins ? undefined : (
                    <Button size="sm" onClick={() => setIncludeGithub(true)}>
                      Search GitHub too
                    </Button>
                  )
                }
              >
                {isPlugins
                  ? "Try a broader word. Only plugins from the marketplaces Claude Code knows are listed; add a marketplace in Claude Code to see its plugins here."
                  : "Try a broader word, or paste a repository as owner/repo to list what it offers."}
              </EmptyState>
            )
          ) : (
            items.map((item) => (
              <ResultRow
                key={item.id}
                item={item}
                selected={item.id === selectedId}
                installed={marks.get(item.id) ?? null}
                onSelect={() => setSelectedId(item.id)}
              />
            ))
          )}
        </div>

        <p className="shrink-0 border-t border-line px-4 py-2 text-[11px] text-dim">
          {isPlugins
            ? "The list is Claude Code's own (claude plugin list); a plugin's files are read from GitHub. Nothing about your machine is sent."
            : `Online: lists come from aitmpl.com and skills.sh${includeGithub ? ", and GitHub" : ""}; files from GitHub. Nothing about your machine is sent.`}
        </p>
      </Card>

      {selected ? (
        // A new entry starts with its own name, tab and target.
        selected.kind === "plugin" ? (
          <PluginPanel key={selected.id} item={selected} entities={entities} target={target} />
        ) : (
          <CatalogDetailPanel
            key={selected.id}
            item={selected}
            entities={entities}
            installed={installed}
            target={target}
            tool={tool}
            able={able}
            onTool={setPicked}
            onHookCommand={onHookCommand}
          />
        )
      ) : (
        <Card label="Catalog entry" className="min-h-0 flex-[6]">
          <EmptyState icon={results.loading ? Compass : MousePointerClick} title={results.loading ? "Fetching the catalog" : "Pick an entry"}>
            Select a {labels.one} to read it in full and choose where to install it.
          </EmptyState>
        </Card>
      )}
    </div>
  );
}
