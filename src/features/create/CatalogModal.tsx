import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActionButton, Dialog } from "../../components/ui/Dialog";
import {
  type CatalogCompanionFile,
  type CatalogDetail,
  type CatalogItem,
  type CatalogKind,
  type Change,
  type Entity,
  errorText,
  fetchCatalogDetail,
  fetchCompanionPreview,
  openExternalUrl,
  revealInExplorer,
  type Scope,
  searchCatalog,
  type SkillExtraFile,
} from "../../lib/api";
import { MarkdownView } from "../editors/MarkdownView";
import { extractProjects, toSlug } from "./builders";
import { ScopePicker } from "./ScopePicker";

interface CatalogModalProps {
  entities: Entity[];
  initialKind?: CatalogKind;
  initialProject?: string | null;
  onBack?: () => void;
  backLabel?: string;
  onClose: () => void;
  onSubmit: (title: string, subject: string, change: Change) => void;
}

interface DownloadProgress {
  phase: "idle" | "downloading" | "completed" | "error";
  percent: number;
  label: string;
}

const KIND_TABS: { kind: CatalogKind; label: string }[] = [
  { kind: "skill", label: "SKILLS" },
  { kind: "agent", label: "SUBAGENTS" },
  { kind: "hook", label: "HOOKS" },
];

const EXAMPLE_TOPICS: Record<CatalogKind, string[]> = {
  skill: ["java", "spring boot", "react", "typescript", "postgres", "docker", "security"],
  agent: ["java", "spring", "security", "architect", "python", "performance", "reviewer"],
  hook: ["build", "lint", "format", "test", "git", "security", "notification"],
};

const MAX_PREVIEW_CACHE = 24;
const BAR_CELLS = 14;

function formatCountBadge(n: number | null, isGithub: boolean): string | null {
  if (n === null || n <= 0) return null;
  const formatted = n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(n);
  return isGithub ? `${formatted} ★` : `${formatted} installs`;
}

function ProgressReadout({ progress }: { progress: DownloadProgress }) {
  if (progress.phase === "idle") {
    return <span className="text-dim">READY</span>;
  }
  const clamped = Math.max(0, Math.min(100, Math.round(progress.percent)));
  const filled = Math.round((clamped / 100) * BAR_CELLS);
  const bar = `${"█".repeat(filled)}${"░".repeat(BAR_CELLS - filled)}`;
  const tone =
    progress.phase === "error"
      ? "text-danger"
      : progress.phase === "completed"
        ? "text-fg"
        : "text-accent";
  const badge =
    progress.phase === "error"
      ? "[ERR]"
      : progress.phase === "completed"
        ? "[COMPLETED ✓]"
        : `[${clamped}%]`;

  return (
    <div role="status" className="flex min-w-0 items-center gap-2 text-xs">
      <span aria-hidden="true" className={`font-mono ${tone}`}>
        {bar}
      </span>
      <span className={`shrink-0 font-semibold ${tone}`}>{badge}</span>
      <span className="truncate text-dim">{progress.label}</span>
    </div>
  );
}

export function CatalogModal({
  entities,
  initialKind = "skill",
  initialProject = null,
  onBack,
  backLabel = "← BACK",
  onClose,
  onSubmit,
}: CatalogModalProps) {
  const projects = useMemo(() => extractProjects(entities), [entities]);
  const [kind, setKind] = useState<CatalogKind>(initialKind);
  const [query, setQuery] = useState("");
  const [includeGithub, setIncludeGithub] = useState(false);
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [onlineError, setOnlineError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Guard against out-of-order responses while typing quickly.
  const requestSeq = useRef(0);

  // Bounded LRU caches (max 24 entries) so previewing never leaks memory.
  const detailCache = useRef<Map<string, CatalogDetail>>(new Map());
  const companionCache = useRef<Map<string, string>>(new Map());

  const [detail, setDetail] = useState<CatalogDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<"rendered" | "raw">("rendered");
  const [progress, setProgress] = useState<DownloadProgress>({ phase: "idle", percent: 0, label: "" });

  // Companion file tab preview (`null` = main SKILL.md)
  const [activeCompanion, setActiveCompanion] = useState<CatalogCompanionFile | null>(null);
  const [companionText, setCompanionText] = useState<string | null>(null);
  const [companionLoading, setCompanionLoading] = useState(false);

  // Install target controls
  const [scope, setScope] = useState<Scope>(initialProject ? "project" : "user");
  const [project, setProject] = useState<string>(initialProject ?? projects[0]?.key ?? "");
  const [customSlug, setCustomSlug] = useState("");
  const [overwrite, setOverwrite] = useState(false);
  const [installCompanions, setInstallCompanions] = useState(true);
  const [installingBundle, setInstallingBundle] = useState(false);
  const [hookMatcherOverride, setHookMatcherOverride] = useState("");

  // Map of locally installed skills/agents by lowercase name for instant [INSTALLED ✓] badges.
  const installedBySlug = useMemo(() => {
    const map = new Map<string, Entity[]>();
    for (const entity of entities) {
      if (entity.kind !== kind) continue;
      const key = entity.name.toLowerCase();
      const list = map.get(key) ?? [];
      list.push(entity);
      map.set(key, list);
    }
    return map;
  }, [entities, kind]);

  const executeSearch = useCallback(async (targetKind: CatalogKind, rawQuery: string, withGithub: boolean) => {
    const trimmed = rawQuery.trim();
    const seq = ++requestSeq.current;
    if (!trimmed) {
      setItems([]);
      setSelectedId(null);
      setHasSearched(false);
      setOnlineError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setOnlineError(null);
    setHasSearched(true);
    setProgress({ phase: "downloading", percent: 25, label: `Searching "${trimmed}"…` });
    try {
      const res = await searchCatalog(targetKind, trimmed, withGithub);
      if (seq !== requestSeq.current) return;
      setItems(res.items);
      setOnlineError(res.onlineError);
      setSelectedId((prev) => (res.items.some((i) => i.id === prev) ? prev : (res.items[0]?.id ?? null)));
      if (res.items.length === 0) {
        setProgress({ phase: "idle", percent: 0, label: "" });
      }
    } catch (err) {
      if (seq !== requestSeq.current) return;
      const msg = errorText(err);
      setOnlineError(msg);
      setProgress({ phase: "error", percent: 0, label: msg });
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
      }
    }
  }, []);

  // Debounced auto-search (350ms) when user types >= 2 characters or toggles kind/GitHub.
  useEffect(() => {
    if (kind !== "hook" && scope === "project-local") {
      setScope("project");
    }
    const trimmed = query.trim();
    if (!trimmed) {
      requestSeq.current += 1;
      setItems([]);
      setSelectedId(null);
      setHasSearched(false);
      setOnlineError(null);
      setLoading(false);
      setProgress({ phase: "idle", percent: 0, label: "" });
      return;
    }
    if (trimmed.length < 2) {
      return;
    }
    const timer = window.setTimeout(() => {
      void executeSearch(kind, trimmed, includeGithub);
    }, 350);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, query, includeGithub, executeSearch]);

  const selected = useMemo(() => items.find((item) => item.id === selectedId) ?? null, [items, selectedId]);

  // Fetch item detail (Markdown + companion manifest or Hook JSON) on selection.
  useEffect(() => {
    setDetailError(null);
    setActiveCompanion(null);
    setCompanionText(null);
    setInstallCompanions(true);
    if (!selected) {
      setDetail(null);
      setCustomSlug("");
      setHookMatcherOverride("");
      setDetailLoading(false);
      return;
    }
    setCustomSlug(selected.slug);

    const cached = detailCache.current.get(selected.id);
    if (cached !== undefined) {
      setDetail(cached);
      setHookMatcherOverride(cached.hookPreset?.matcher ?? "");
      setDetailLoading(false);
      const extraCount = cached.companionFiles.length;
      setProgress({
        phase: "completed",
        percent: 100,
        label:
          extraCount > 0
            ? `Downloaded ${selected.name} (${1 + extraCount} files discovered)`
            : `Downloaded ${selected.name} — ready to install`,
      });
      return;
    }

    let cancelled = false;
    setDetailLoading(true);
    setDetail(null);
    setProgress({
      phase: "downloading",
      percent: 45,
      label: `Downloading ${selected.name} from ${selected.author}…`,
    });
    fetchCatalogDetail(selected)
      .then((loaded) => {
        if (detailCache.current.size >= MAX_PREVIEW_CACHE) {
          const oldest = detailCache.current.keys().next().value;
          if (oldest !== undefined) detailCache.current.delete(oldest);
        }
        detailCache.current.set(selected.id, loaded);
        if (!cancelled) {
          setDetail(loaded);
          setHookMatcherOverride(loaded.hookPreset?.matcher ?? "");
          setDetailLoading(false);
          const extraCount = loaded.companionFiles.length;
          setProgress({
            phase: "completed",
            percent: 100,
            label:
              extraCount > 0
                ? `Downloaded ${selected.name} (${1 + extraCount} files discovered)`
                : `Downloaded ${selected.name} — ready to install`,
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          const msg = errorText(err);
          setDetailError(msg);
          setDetailLoading(false);
          setProgress({ phase: "error", percent: 0, label: msg });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  // Fetch a specific companion file (`references/rest-api.md`, etc.) only when clicked for preview.
  useEffect(() => {
    if (!activeCompanion) {
      setCompanionText(null);
      setCompanionLoading(false);
      return;
    }
    const cached = companionCache.current.get(activeCompanion.downloadUrl);
    if (cached !== undefined) {
      setCompanionText(cached);
      setCompanionLoading(false);
      return;
    }
    let cancelled = false;
    setCompanionLoading(true);
    setCompanionText(null);
    setProgress({
      phase: "downloading",
      percent: 60,
      label: `Downloading preview: ${activeCompanion.relativePath}…`,
    });
    fetchCompanionPreview(activeCompanion.downloadUrl)
      .then((text) => {
        if (companionCache.current.size >= MAX_PREVIEW_CACHE) {
          const oldest = companionCache.current.keys().next().value;
          if (oldest !== undefined) companionCache.current.delete(oldest);
        }
        companionCache.current.set(activeCompanion.downloadUrl, text);
        if (!cancelled) {
          setCompanionText(text);
          setCompanionLoading(false);
          setProgress({
            phase: "completed",
            percent: 100,
            label: `Loaded ${activeCompanion.relativePath}`,
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          const msg = errorText(err);
          setDetailError(msg);
          setCompanionLoading(false);
          setProgress({ phase: "error", percent: 0, label: msg });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeCompanion]);

  const effectiveSlug = toSlug(customSlug || selected?.slug || "");
  const effectiveMarkdown = detail?.content ?? selected?.content ?? null;
  const companionFiles = detail?.companionFiles ?? [];
  const effectiveHookPreset = detail?.hookPreset ?? selected?.hookPreset ?? null;
  const effectiveSourceUrl = detail?.sourceUrl ?? selected?.sourceUrl ?? null;
  const effectiveDescription = detail?.description || selected?.description || "";

  // Check if selected item is already installed in the chosen target scope/project!
  const matchingInstalled = useMemo(() => {
    if (!selected || selected.kind === "hook" || !effectiveSlug) return null;
    const matches = installedBySlug.get(effectiveSlug.toLowerCase()) ?? [];
    if (scope === "user") {
      return matches.find((e) => e.scope === "user") ?? matches[0] ?? null;
    }
    return matches.find((e) => e.scope === scope && e.project === project) ?? matches[0] ?? null;
  }, [selected, effectiveSlug, installedBySlug, scope, project]);

  const canInstall = useMemo(() => {
    if (!selected || detailLoading || installingBundle) return false;
    if (scope !== "user" && project === "") return false;
    if (selected.kind === "hook") {
      return effectiveHookPreset !== null;
    }
    return effectiveSlug.length > 0 && effectiveMarkdown !== null;
  }, [selected, detailLoading, installingBundle, scope, project, effectiveHookPreset, effectiveSlug, effectiveMarkdown]);

  async function handleOpenSource(url: string) {
    try {
      await openExternalUrl(url);
    } catch (err) {
      setOnlineError(errorText(err));
    }
  }

  async function handleRevealInstalled(entityId: string) {
    try {
      await revealInExplorer(entityId);
    } catch (err) {
      setOnlineError(errorText(err));
    }
  }

  async function handleInstall() {
    if (!selected || !canInstall) return;
    const targetProject = scope === "user" ? null : project;

    if (selected.kind === "skill" && effectiveMarkdown !== null) {
      const extraFiles: SkillExtraFile[] = [];
      if (installCompanions && companionFiles.length > 0) {
        setInstallingBundle(true);
        setDetailError(null);
        const total = 1 + companionFiles.length;
        try {
          for (let idx = 0; idx < companionFiles.length; idx += 1) {
            const file = companionFiles[idx];
            const pct = Math.round(((idx + 1) / total) * 100);
            setProgress({
              phase: "downloading",
              percent: pct,
              label: `Downloading ${idx + 2} / ${total}: ${file.relativePath}`,
            });
            let content = companionCache.current.get(file.downloadUrl);
            if (content === undefined) {
              content = await fetchCompanionPreview(file.downloadUrl);
              if (companionCache.current.size >= MAX_PREVIEW_CACHE) {
                const oldest = companionCache.current.keys().next().value;
                if (oldest !== undefined) companionCache.current.delete(oldest);
              }
              companionCache.current.set(file.downloadUrl, content);
            }
            extraFiles.push({ relativePath: file.relativePath, content });
          }
          setProgress({
            phase: "completed",
            percent: 100,
            label: `Download completed (${total} / ${total} files ready)`,
          });
          // Brief pause so 100% completion state is visibly confirmed before opening PlanDialog.
          await new Promise((r) => window.setTimeout(r, 220));
        } catch (err) {
          const msg = `Could not download companion files: ${errorText(err)}`;
          setDetailError(msg);
          setProgress({ phase: "error", percent: 0, label: msg });
          setInstallingBundle(false);
          return;
        }
        setInstallingBundle(false);
      }

      onSubmit("Install skill", effectiveSlug, {
        change: "create-skill",
        scope,
        project: targetProject,
        slug: effectiveSlug,
        content: effectiveMarkdown,
        extraFiles,
        overwrite,
      });
      return;
    }

    if (selected.kind === "agent" && effectiveMarkdown !== null) {
      onSubmit("Install subagent", effectiveSlug, {
        change: "create-agent",
        scope,
        project: targetProject,
        slug: effectiveSlug,
        content: effectiveMarkdown,
        overwrite,
      });
      return;
    }

    if (selected.kind === "hook" && effectiveHookPreset) {
      const matcher = hookMatcherOverride.trim();
      const label = matcher ? `${effectiveHookPreset.event} [${matcher}]` : effectiveHookPreset.event;
      onSubmit("Install hook", label, {
        change: "create-hook",
        input: {
          scope,
          project: targetProject,
          event: effectiveHookPreset.event,
          matcher,
          handlerType: effectiveHookPreset.handlerType,
          action: effectiveHookPreset.action,
          timeout: effectiveHookPreset.timeout,
        },
      });
    }
  }

  const displayedPreviewText = activeCompanion ? companionText : effectiveMarkdown;
  const isDisplayedMarkdown = !activeCompanion || activeCompanion.relativePath.toLowerCase().endsWith(".md");

  return (
    <Dialog title="Search & Install — Skills, Subagents & Hooks" wide onClose={onClose}>
      <div className="space-y-3 text-xs">
        {/* Top bar: Optional Back button + Kind tabs + GitHub expansion toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                className="mr-1 border border-line bg-raised px-2.5 py-1 font-semibold text-fg hover:bg-fg hover:text-bg"
              >
                {backLabel}
              </button>
            )}
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Catalog kind">
              {KIND_TABS.map((tab) => {
                const active = kind === tab.kind;
                return (
                  <button
                    key={tab.kind}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setKind(tab.kind)}
                    className={`border px-3 py-1 font-semibold ${
                      active ? "border-fg bg-fg text-bg" : "border-line bg-raised text-dim hover:text-fg"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          <label
            className="flex cursor-pointer items-center gap-2 text-xs"
            title="Unchecked searches fast Web Registries (skills.sh & aitmpl.com). Checked also queries live GitHub repository search."
          >
            <input
              type="checkbox"
              checked={includeGithub}
              onChange={(e) => setIncludeGithub(e.target.checked)}
            />
            <span>ALSO SEARCH GITHUB REPOSITORIES</span>
          </label>
        </div>

        {/* Search input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void executeSearch(kind, query, includeGithub);
          }}
          className="flex gap-2"
        >
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              kind === "skill"
                ? 'Search skills on the web (e.g. "java", "spring boot", "react", or "owner/repo")…'
                : kind === "agent"
                  ? 'Search subagents on the web (e.g. "java", "security", "architect", or "owner/repo")…'
                  : 'Search hooks on the web (e.g. "build", "lint", "format", "test", "git")…'
            }
            spellCheck={false}
            autoFocus
            className="min-w-0 flex-1 border border-line bg-raised px-2.5 py-1.5 text-sm text-fg"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="border border-line px-2.5 py-1.5 text-xs text-dim hover:bg-raised hover:text-fg"
            >
              CLEAR
            </button>
          )}
          <ActionButton disabled={loading || !query.trim()} onClick={() => void executeSearch(kind, query, includeGithub)}>
            {loading ? "SEARCHING…" : "SEARCH"}
          </ActionButton>
        </form>

        {onlineError && (
          <p className="border border-line bg-raised px-2.5 py-1.5 text-xs text-accent">
            [WARN] {onlineError}
          </p>
        )}

        {/* Split pane: results list + preview/install */}
        <div className="grid min-h-[24rem] gap-3 lg:grid-cols-12">
          <div className="flex max-h-[28rem] flex-col overflow-auto border border-line bg-raised lg:col-span-5">
            <div className="sticky top-0 flex items-center justify-between border-b border-line bg-bg px-2.5 py-1 text-[11px] text-dim">
              <span>
                {loading
                  ? "SEARCHING WEB…"
                  : hasSearched
                    ? `${items.length} RESULT(S)`
                    : "TYPE TO SEARCH"}
              </span>
              <span>{includeGithub ? "WEB + GITHUB" : "WEB REGISTRY"}</span>
            </div>

            {!hasSearched && !loading ? (
              <div className="space-y-3 p-3">
                <p className="font-sans text-xs text-dim">
                  Type a technology, language, or workflow above to search community{" "}
                  <strong className="text-fg">{kind}s</strong> across open web registries
                  {includeGithub ? " and GitHub repositories" : " (check 'Also search GitHub' to expand to live GitHub repos)"}.
                </p>
                <div>
                  <span className="mb-1.5 block text-[11px] text-dim">TRY AN EXAMPLE SEARCH:</span>
                  <div className="flex flex-wrap gap-1.5">
                    {EXAMPLE_TOPICS[kind].map((topic) => (
                      <button
                        key={topic}
                        type="button"
                        onClick={() => {
                          setQuery(topic);
                          void executeSearch(kind, topic, includeGithub);
                        }}
                        className="border border-line bg-bg px-2 py-0.5 text-xs text-fg hover:border-fg"
                      >
                        {topic}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : items.length === 0 && !loading ? (
              <div className="space-y-2 p-3 font-sans text-xs text-dim">
                <p>
                  No matching {kind}s found for <strong className="font-mono text-fg">"{query.trim()}"</strong>.
                </p>
                {!includeGithub && (
                  <button
                    type="button"
                    onClick={() => setIncludeGithub(true)}
                    className="border border-fg bg-bg px-2 py-1 font-mono text-xs font-semibold text-fg hover:bg-fg hover:text-bg"
                  >
                    RETRY WITH LIVE GITHUB REPOSITORY SEARCH
                  </button>
                )}
              </div>
            ) : (
              <ul className="divide-y divide-line">
                {items.map((item) => {
                  const active = item.id === selectedId;
                  const countBadge = formatCountBadge(item.installs, item.source === "github");
                  const isInstalled = installedBySlug.has(item.slug.toLowerCase());
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedId(item.id)}
                        className={`w-full px-2.5 py-2 text-left ${
                          active ? "bg-fg text-bg" : "text-fg hover:bg-bg"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-semibold">{item.name}</span>
                          <div className="flex shrink-0 items-center gap-1">
                            {isInstalled && (
                              <span
                                className={`border px-1 text-[10px] font-semibold ${
                                  active ? "border-bg text-bg" : "border-fg text-fg"
                                }`}
                              >
                                INSTALLED ✓
                              </span>
                            )}
                            <span
                              className={`border px-1 text-[10px] ${
                                active ? "border-bg text-bg" : "border-line text-dim"
                              }`}
                            >
                              {item.source === "github" ? "GITHUB" : "WEB"}
                            </span>
                          </div>
                        </div>
                        <div className={`mt-0.5 flex items-center justify-between gap-2 text-[11px] ${active ? "text-bg/80" : "text-dim"}`}>
                          <span className="truncate">{item.author}</span>
                          {countBadge && <span className="shrink-0">{countBadge}</span>}
                        </div>
                        <p className={`mt-1 line-clamp-2 font-sans text-xs ${active ? "text-bg" : "text-dim"}`}>
                          {item.description}
                        </p>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Right pane: Preview + Companion Files + Target Scope */}
          <div className="flex max-h-[28rem] flex-col justify-between gap-3 overflow-auto border border-line bg-bg p-3 lg:col-span-7">
            {!selected ? (
              <p className="font-sans text-sm text-dim">
                Search and select an item on the left to inspect its contents and install it to Global or a specific project.
              </p>
            ) : (
              <>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-2">
                    <div className="min-w-0 flex-1">
                      <h3 className="text-sm font-semibold text-fg">{selected.name}</h3>
                      <p className="text-[11px] text-dim">
                        REPO: <span className="text-fg">{selected.author}</span> · CATEGORY:{" "}
                        <span className="text-fg">{selected.category}</span>
                      </p>
                      {effectiveDescription && (
                        <p className="mt-1 font-sans text-xs text-fg">{effectiveDescription}</p>
                      )}
                      {effectiveSourceUrl && (
                        <div className="mt-1 flex items-center gap-2 text-[11px]">
                          <span className="shrink-0 text-dim">SOURCE:</span>
                          <button
                            type="button"
                            onClick={() => void handleOpenSource(effectiveSourceUrl)}
                            title={`Open ${effectiveSourceUrl} in default browser`}
                            className="inline-flex min-w-0 items-center gap-1.5 text-left text-accent underline underline-offset-2 hover:opacity-80"
                          >
                            <span className="truncate">{effectiveSourceUrl}</span>
                            <span className="shrink-0 border border-line bg-raised px-1 py-0 text-[10px] no-underline text-fg">
                              OPEN ↗
                            </span>
                          </button>
                        </div>
                      )}
                    </div>
                    {selected.kind !== "hook" && isDisplayedMarkdown && (
                      <div className="flex shrink-0 gap-1">
                        <button
                          type="button"
                          onClick={() => setPreviewMode("rendered")}
                          className={`border px-2 py-0.5 text-[11px] ${
                            previewMode === "rendered" ? "border-fg bg-fg font-semibold text-bg" : "border-line text-dim"
                          }`}
                        >
                          PREVIEW
                        </button>
                        <button
                          type="button"
                          onClick={() => setPreviewMode("raw")}
                          className={`border px-2 py-0.5 text-[11px] ${
                            previewMode === "raw" ? "border-fg bg-fg font-semibold text-bg" : "border-line text-dim"
                          }`}
                        >
                          SOURCE
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Installed-locally status strip with direct Open in Explorer action */}
                  {matchingInstalled && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border border-line bg-raised px-2.5 py-1.5">
                      <span className="min-w-0 flex-1 truncate text-xs text-fg">
                        <strong>[INSTALLED ✓]</strong> {matchingInstalled.source.path}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleRevealInstalled(matchingInstalled.id)}
                        className="shrink-0 border border-fg bg-bg px-2 py-0.5 text-[11px] font-semibold text-fg hover:bg-fg hover:text-bg"
                      >
                        OPEN IN EXPLORER
                      </button>
                    </div>
                  )}

                  {/* Skill file switcher when companion files (e.g. references/*, scripts/*) exist */}
                  {selected.kind === "skill" && companionFiles.length > 0 && (
                    <div className="space-y-1 border border-line bg-raised p-2">
                      <span className="block text-[11px] text-dim">
                        SKILL FOLDER FILES ({1 + companionFiles.length} — CLICK ANY FILE TO INSPECT):
                      </span>
                      <div className="flex max-h-16 flex-wrap gap-1 overflow-auto">
                        <button
                          type="button"
                          onClick={() => setActiveCompanion(null)}
                          className={`border px-1.5 py-0.5 text-[11px] ${
                            activeCompanion === null
                              ? "border-fg bg-fg font-semibold text-bg"
                              : "border-line bg-bg text-fg hover:border-fg"
                          }`}
                        >
                          SKILL.md
                        </button>
                        {companionFiles.map((file) => {
                          const active = activeCompanion?.relativePath === file.relativePath;
                          return (
                            <button
                              key={file.relativePath}
                              type="button"
                              onClick={() => setActiveCompanion(file)}
                              className={`border px-1.5 py-0.5 text-[11px] ${
                                active
                                  ? "border-fg bg-fg font-semibold text-bg"
                                  : "border-line bg-bg text-dim hover:text-fg"
                              }`}
                            >
                              {file.relativePath}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Content inspection */}
                  {detailLoading || companionLoading ? (
                    <div className="border border-line bg-raised p-4 text-dim">
                      [..] DOWNLOADING {activeCompanion ? activeCompanion.relativePath : `${selected.kind.toUpperCase()} DEFINITION`}…
                    </div>
                  ) : detailError ? (
                    <div className="border border-danger bg-raised p-3 text-danger">
                      [ERR] {detailError}
                    </div>
                  ) : selected.kind === "hook" && effectiveHookPreset ? (
                    <div className="space-y-2 border border-line bg-raised p-2.5">
                      <div className="grid gap-2 sm:grid-cols-3">
                        <div>
                          <span className="block text-[11px] text-dim">EVENT</span>
                          <strong className="text-fg">{effectiveHookPreset.event}</strong>
                        </div>
                        <div>
                          <span className="block text-[11px] text-dim">HANDLER</span>
                          <strong className="text-fg">{effectiveHookPreset.handlerType.toUpperCase()}</strong>
                        </div>
                        <div>
                          <span className="block text-[11px] text-dim">TIMEOUT</span>
                          <strong className="text-fg">
                            {effectiveHookPreset.timeout ? `${effectiveHookPreset.timeout}s` : "DEFAULT"}
                          </strong>
                        </div>
                      </div>
                      <label className="block">
                        <span className="mb-1 block text-[11px] text-dim">MATCHER REGEX (EDITABLE BEFORE INSTALL)</span>
                        <input
                          value={hookMatcherOverride}
                          onChange={(e) => setHookMatcherOverride(e.target.value)}
                          placeholder="* (all)"
                          spellCheck={false}
                          className="w-full border border-line bg-bg px-2 py-1 text-xs text-fg"
                        />
                      </label>
                      <div>
                        <span className="mb-1 block text-[11px] text-dim">ACTION</span>
                        <pre className="max-h-28 overflow-auto border border-line bg-bg p-2 font-mono text-[11px] whitespace-pre-wrap break-all text-fg">
                          {effectiveHookPreset.action}
                        </pre>
                      </div>
                    </div>
                  ) : displayedPreviewText !== null ? (
                    <div className="max-h-40 overflow-auto border border-line bg-raised p-3">
                      {previewMode === "rendered" && isDisplayedMarkdown ? (
                        <MarkdownView text={displayedPreviewText} />
                      ) : (
                        <pre className="font-mono text-xs whitespace-pre-wrap text-fg">{displayedPreviewText}</pre>
                      )}
                    </div>
                  ) : null}
                </div>

                {/* Target Scope & Slug */}
                <div className="space-y-2 border-t border-line pt-2">
                  <ScopePicker
                    scope={scope}
                    onScope={setScope}
                    project={project}
                    onProject={setProject}
                    projects={projects}
                    allowProjectLocal={selected.kind === "hook"}
                    labels={
                      selected.kind === "hook"
                        ? {
                            user: "ALL PROJECTS (~/.claude/settings.json)",
                            project: "PROJECT SHARED (.claude/settings.json)",
                            projectLocal: "PROJECT LOCAL (.claude/settings.local.json)",
                          }
                        : undefined
                    }
                  />

                  {selected.kind !== "hook" && (
                    <div className="space-y-1.5">
                      {selected.kind === "skill" && companionFiles.length > 0 && (
                        <label className="flex cursor-pointer items-center gap-2 text-xs text-fg">
                          <input
                            type="checkbox"
                            checked={installCompanions}
                            onChange={(e) => setInstallCompanions(e.target.checked)}
                          />
                          <span>
                            Also install all <strong>{companionFiles.length}</strong> companion file(s) (
                            <span className="text-dim">
                              {companionFiles
                                .slice(0, 3)
                                .map((f) => f.relativePath)
                                .join(", ")}
                              {companionFiles.length > 3 ? `, +${companionFiles.length - 3} more` : ""}
                            </span>
                            )
                          </span>
                        </label>
                      )}

                      <div className="flex flex-wrap items-end justify-between gap-3">
                        <label className="min-w-[14rem] flex-1">
                          <span className="mb-1 block text-dim">INSTALL SLUG / NAME</span>
                          <input
                            value={customSlug}
                            onChange={(e) => setCustomSlug(e.target.value)}
                            spellCheck={false}
                            className="w-full border border-line bg-raised px-2 py-1 text-xs text-fg"
                          />
                        </label>
                        <label className="flex cursor-pointer items-center gap-2 pb-1">
                          <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
                          <span>Overwrite if exists (backs up to Trash)</span>
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Always-visible persistent bottom bar: Back + Progress/Status + Cancel/Close + Install */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {onBack && <ActionButton onClick={onBack}>{backLabel}</ActionButton>}
            <ProgressReadout progress={progress} />
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <ActionButton onClick={onClose}>CANCEL / CLOSE</ActionButton>
            {selected && (
              <ActionButton disabled={!canInstall} onClick={() => void handleInstall()}>
                {installingBundle
                  ? "DOWNLOADING FILES…"
                  : `REVIEW & INSTALL ${selected.kind.toUpperCase()}`}
              </ActionButton>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
