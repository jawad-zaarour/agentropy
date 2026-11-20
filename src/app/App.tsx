import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CommandPalette, type PaletteAction } from "../components/ui/CommandPalette";
import type { MenuItem } from "../components/ui/ContextMenu";
import { ActionButton } from "../components/ui/Dialog";
import { GlobalContextMenu } from "../components/ui/GlobalContextMenu";
import { Panel } from "../components/ui/Panel";
import { PromptHeader } from "../components/ui/PromptHeader";
import { BASE_HINTS, type KeyHint, type ScanState, StatusLine } from "../components/ui/StatusLine";
import { ThemeSwitch } from "../components/ui/ThemeSwitch";
import { ConfirmDialog } from "../features/changes/ConfirmDialog";
import { DeleteDialog } from "../features/changes/DeleteDialog";
import { PlanDialog } from "../features/changes/PlanDialog";
import { AgentModal } from "../features/create/AgentModal";
import { CatalogModal } from "../features/create/CatalogModal";
import { CopyModal } from "../features/create/CopyModal";
import { HookModal } from "../features/create/HookModal";
import { McpModal } from "../features/create/McpModal";
import { RuleModal } from "../features/create/RuleModal";
import { SkillModal } from "../features/create/SkillModal";
import { DuplicatesView } from "../features/duplicates/DuplicatesView";
import { DetailPane } from "../features/inventory/DetailPane";
import { EntityTable } from "../features/inventory/EntityTable";
import { makeGrouper } from "../features/inventory/grouping";
import { MapView } from "../features/map/MapView";
import { Overview } from "../features/overview/Overview";
import { TrashView } from "../features/trash/TrashView";
import {
  type CatalogKind,
  type Change,
  deleteTrash,
  type DuplicateSkillGroup,
  type Entity,
  errorText,
  findDuplicateSkills,
  type Inventory,
  type Kind,
  listTrash,
  planChange,
  type Receipt,
  restoreTrash,
  revealInExplorer,
  saveMarkdown,
  scan,
  setEditing as setCoreEditing,
  type TrashEntry,
} from "../lib/api";
import { formatBytes, KIND_LABEL, KIND_ORDER } from "../lib/format";
import { applyTheme, loadTheme, saveTheme, type ThemeName } from "../theme/tokens";
import { Sidebar, type View } from "./Sidebar";

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}

interface Notice {
  tone: "ok" | "warn" | "error";
  text: string;
  trash?: boolean;
  revealId?: string;
}

type CreatorModalType = "create-skill" | "create-agent" | "create-hook";

type ModalState =
  | { type: "create-skill" }
  | { type: "create-agent" }
  | { type: "create-hook" }
  | { type: "create-rule" }
  | { type: "catalog"; kind: CatalogKind; returnTo?: CreatorModalType }
  | { type: "upsert-mcp"; entity: Entity | null }
  | { type: "copy"; entity: Entity }
  | null;

type Prompt =
  | { type: "enable-editing"; nextAction?: () => void }
  | { type: "delete"; entity: Entity }
  | { type: "plan"; title: string; subject: string; change: Change }
  | { type: "delete-forever"; entry: TrashEntry };

const DELETABLE: Partial<Record<Kind, { action: string; explain: string }>> = {
  project: {
    action: "DELETE RECORDS…",
    explain: "Removes what Claude Code keeps about this project. Your project folder is not touched.",
  },
  session: {
    action: "DELETE SESSION…",
    explain: "Moves this conversation to agentropy's trash. You can restore it for 30 days.",
  },
  skill: {
    action: "DELETE SKILL…",
    explain: "Moves this skill to agentropy's trash. You can restore it for 30 days.",
  },
  agent: {
    action: "DELETE AGENT…",
    explain: "Moves this subagent file to agentropy's trash. You can restore it for 30 days.",
  },
  memory: {
    action: "DELETE FILE…",
    explain: "Moves this memory/rule file to agentropy's trash. You can restore it for 30 days.",
  },
  hook: {
    action: "REMOVE HOOK…",
    explain: "Removes this hook from settings and backs up the previous settings file to Trash for 30 days.",
  },
  "mcp-server": {
    action: "REMOVE SERVER…",
    explain: "Asks Claude Code to remove this server. Its definition is kept in the trash for 30 days.",
  },
};

const COPYABLE = new Set<Kind>(["skill", "mcp-server", "agent", "hook", "memory"]);

const ONE: Partial<Record<Kind, string>> = {
  session: "SESSION",
  skill: "SKILL",
  agent: "SUBAGENT",
  hook: "HOOK",
  memory: "MEMORY FILE",
};

const MAP_HINTS: KeyHint[] = [
  ["^K", "COMMANDS"],
  ["F5", "RESCAN"],
  ["←↑↓→", "MOVE"],
  ["ENTER", "OPEN/CLOSE"],
  ["F", "FOCUS"],
];

const NOTICE_MARK: Record<Notice["tone"], { mark: string; colour: string }> = {
  ok: { mark: "[OK]", colour: "text-fg" },
  warn: { mark: "[WARN]", colour: "text-accent" },
  error: { mark: "[ERR]", colour: "text-danger" },
};

export default function App() {
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [scanState, setScanState] = useState<ScanState>({ phase: "scanning" });
  const [view, setView] = useState<View>({ type: "overview" });
  const [filter, setFilter] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [theme, setTheme] = useState<ThemeName>(loadTheme);
  const [editing, setEditing] = useState(false);
  const [trash, setTrash] = useState<TrashEntry[]>([]);
  const [duplicates, setDuplicates] = useState<DuplicateSkillGroup[]>([]);
  const [duplicatesLoading, setDuplicatesLoading] = useState(false);
  const [modal, setModal] = useState<ModalState>(null);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const filterRef = useRef<HTMLInputElement>(null);
  const scanInFlight = useRef<Promise<Inventory | null> | null>(null);

  const refreshDuplicates = useCallback(async () => {
    setDuplicatesLoading(true);
    try {
      setDuplicates(await findDuplicateSkills());
    } catch {
      // Non-blocking: duplicate analysis only enriches the Duplicates screen & badge.
    } finally {
      setDuplicatesLoading(false);
    }
  }, []);

  const rescan = useCallback((): Promise<Inventory | null> => {
    if (scanInFlight.current) {
      return scanInFlight.current;
    }
    setScanState({ phase: "scanning" });
    const running = scan()
      .then((result) => {
        setInventory(result);
        setEditing(!result.readOnly);
        setScanState({
          phase: "done",
          items: result.entities.length,
          bytes: result.disk.reduce((sum, entry) => sum + entry.bytes, 0),
          ms: result.durationMs,
        });
        void refreshDuplicates();
        return result;
      })
      .catch((error: unknown) => {
        setScanState({ phase: "error", message: errorText(error) });
        return null;
      })
      .finally(() => {
        scanInFlight.current = null;
      });
    scanInFlight.current = running;
    return running;
  }, [refreshDuplicates]);

  const refreshTrash = useCallback(async () => {
    try {
      setTrash(await listTrash());
    } catch {
      // Non-blocking convenience.
    }
  }, []);

  useEffect(() => {
    void rescan();
    void refreshTrash();
  }, [rescan, refreshTrash]);

  useEffect(() => {
    applyTheme(theme);
    saveTheme(theme);
  }, [theme]);

  const openView = useCallback((next: View) => {
    setView(next);
    setFilter("");
    setSelectedId(null);
  }, []);

  const showInMap = useCallback(
    (entity: Entity) => {
      document.getElementById("main")?.focus();
      openView({ type: "map", focus: entity.id });
    },
    [openView],
  );

  const showInList = useCallback((entity: Entity) => {
    document.getElementById("main")?.focus();
    setView({ type: "kind", kind: entity.kind });
    setFilter("");
    setSelectedId(entity.id);
  }, []);

  // ---- global shortcuts -----------------------------------------------------

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        if (!document.querySelector("dialog[open]")) {
          event.preventDefault();
          setPaletteOpen(true);
        }
        return;
      }
      if (document.querySelector("dialog[open]")) {
        return;
      }
      if (event.key === "F5") {
        event.preventDefault();
        void rescan();
        void refreshTrash();
      } else if (event.key === "/" && !isTyping(event.target) && filterRef.current) {
        event.preventDefault();
        filterRef.current.focus();
        filterRef.current.select();
      } else if (event.key === "Escape") {
        if (filter !== "") {
          setFilter("");
        } else if (isTyping(event.target)) {
          (event.target as HTMLElement).blur();
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [rescan, refreshTrash, filter]);

  // ---- editing switch & guarded actions -------------------------------------

  async function switchEditing(enabled: boolean) {
    setEditing(await setCoreEditing(enabled));
  }

  function toggleEditing() {
    if (editing) {
      void switchEditing(false);
      setNotice({ tone: "ok", text: "EDITING IS OFF. AGENTROPY IS NOW READ-ONLY." });
    } else {
      setPrompt({ type: "enable-editing" });
    }
  }

  function withEditing(action: () => void) {
    if (editing) {
      action();
    } else {
      setPrompt({ type: "enable-editing", nextAction: action });
    }
  }

  function requestDelete(entity: Entity) {
    withEditing(() => setPrompt({ type: "delete", entity }));
  }

  function submitChangePlan(title: string, subject: string, change: Change) {
    setModal(null);
    withEditing(() => setPrompt({ type: "plan", title, subject, change }));
  }

  async function handleSaveMarkdown(entity: Entity, newText: string, expectedHash: string) {
    if (!editing) {
      return new Promise<void>((resolve, reject) => {
        setPrompt({
          type: "enable-editing",
          nextAction: () => {
            saveMarkdown(entity.id, newText, expectedHash)
              .then(async (receipt) => {
                await Promise.all([rescan(), refreshTrash()]);
                setReloadToken((t) => t + 1);
                setNotice({
                  tone: "ok",
                  text: `SAVED "${entity.name}". PREVIOUS VERSION BACKED UP TO TRASH (${formatBytes(receipt.keptBytes)}).`,
                  trash: receipt.trashId !== null,
                });
                resolve();
              })
              .catch((err) => reject(err));
          },
        });
      });
    }
    const receipt = await saveMarkdown(entity.id, newText, expectedHash);
    await Promise.all([rescan(), refreshTrash()]);
    setReloadToken((t) => t + 1);
    setNotice({
      tone: "ok",
      text: `SAVED "${entity.name}". PREVIOUS VERSION BACKED UP TO TRASH (${formatBytes(receipt.keptBytes)}).`,
      trash: receipt.trashId !== null,
    });
  }

  async function afterDelete(entity: Entity, receipt: Receipt) {
    setPrompt(null);
    setSelectedId(null);
    const [result] = await Promise.all([rescan(), refreshTrash()]);
    const stillListed = result?.entities.some((item) => item.id === entity.id) ?? false;
    const one = ONE[entity.kind];
    if (one) {
      setNotice(
        stillListed
          ? { tone: "warn", text: `${one} "${entity.name}" IS STILL LISTED AFTER THE DELETE. RESCAN WITH F5.`, trash: true }
          : {
              tone: "ok",
              text: `MOVED ${one} "${entity.name}" TO THE TRASH (${formatBytes(receipt.keptBytes)}). IT STAYS THERE FOR 30 DAYS.`,
              trash: true,
            },
      );
      return;
    }
    if (entity.kind === "mcp-server") {
      setNotice(
        stillListed
          ? {
              tone: "warn",
              text: `CLAUDE CODE RAN, BUT THE SERVER "${entity.name}" IS STILL LISTED. IT SAID: ${receipt.toolOutput.trim() || "NOTHING"}`,
              trash: true,
            }
          : {
              tone: "ok",
              text: `CLAUDE CODE REMOVED THE SERVER "${entity.name}". ITS DEFINITION IS IN THE TRASH FOR 30 DAYS.`,
              trash: true,
            },
      );
      return;
    }
    const kept =
      receipt.trashId === null
        ? "THERE WAS NOTHING TO KEEP A COPY OF."
        : `A COPY (${formatBytes(receipt.keptBytes)}) IS IN THE TRASH FOR 30 DAYS.`;
    setNotice({
      tone: stillListed ? "warn" : "ok",
      text: stillListed
        ? `CLAUDE CODE REMOVED ITS RECORDS OF "${entity.name}", BUT IT IS STILL LISTED. ${kept}`
        : `REMOVED CLAUDE CODE'S RECORDS OF "${entity.name}". ${kept}`,
      trash: receipt.trashId !== null,
    });
  }

  const reveal = useCallback(async (entityId: string) => {
    try {
      await revealInExplorer(entityId);
    } catch (err) {
      setNotice({ tone: "error", text: errorText(err) });
    }
  }, []);

  async function afterPlanApplied(title: string, subject: string, change: Change, receipt: Receipt) {
    setPrompt(null);
    const [result] = await Promise.all([rescan(), refreshTrash()]);
    setReloadToken((t) => t + 1);

    let revealId: string | undefined;
    const list = result?.entities ?? [];
    if (change.change === "create-skill") {
      revealId = list.find(
        (e) => e.kind === "skill" && e.scope === change.scope && e.name.toLowerCase() === change.slug.toLowerCase(),
      )?.id;
    } else if (change.change === "create-agent") {
      revealId = list.find(
        (e) => e.kind === "agent" && e.scope === change.scope && e.name.toLowerCase() === change.slug.toLowerCase(),
      )?.id;
    } else if (change.change === "create-hook") {
      revealId = list.find((e) => e.kind === "hook" && e.scope === change.input.scope && e.name === subject)?.id;
    } else if (change.change === "create-rule") {
      revealId = list.find((e) => e.kind === "memory" && e.scope === change.scope && e.name.includes(subject))?.id;
    }

    setNotice({
      tone: "ok",
      text: `${title.toUpperCase()} "${subject}" COMPLETED.${receipt.trashId ? ` BACKUP KEPT IN TRASH (${formatBytes(receipt.keptBytes)}).` : ""}`,
      trash: receipt.trashId !== null,
      revealId,
    });
  }

  // ---- trash ----------------------------------------------------------------

  async function restore(entry: TrashEntry) {
    if (!editing) {
      setPrompt({ type: "enable-editing" });
      return;
    }
    try {
      const report = await restoreTrash(entry.id);
      await Promise.all([rescan(), refreshTrash()]);
      if (report.skipped.length === 0) {
        setNotice({ tone: "ok", text: `RESTORED ${report.restored.length} ITEM(S). THEY ARE BACK WHERE THEY WERE.` });
      } else {
        setNotice({
          tone: "warn",
          text: `RESTORED ${report.restored.length} ITEM(S). ${report.skipped.length} STAYED IN THE TRASH: ${report.skipped[0].reason.toUpperCase()} (${report.skipped[0].path}).`,
        });
      }
    } catch (error) {
      setNotice({ tone: "error", text: errorText(error) });
    }
  }

  function requestDeleteForever(entry: TrashEntry) {
    withEditing(() => setPrompt({ type: "delete-forever", entry }));
  }

  // ---- derived state --------------------------------------------------------

  const projectNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const entity of inventory?.entities ?? []) {
      if (entity.kind === "project" && entity.project) {
        names.set(entity.project, entity.name);
      }
    }
    return names;
  }, [inventory]);

  const grouper = useMemo(() => (inventory ? makeGrouper(inventory) : undefined), [inventory]);
  const groupsHere = view.type === "kind" && view.kind !== "project" && view.kind !== "plugin";

  const kindEntities = useMemo(
    () => (view.type === "kind" ? (inventory?.entities ?? []).filter((entity) => entity.kind === view.kind) : []),
    [inventory, view],
  );
  const selected = kindEntities.find((entity) => entity.id === selectedId) ?? null;
  const canDeleteHere = view.type === "kind" && DELETABLE[view.kind] !== undefined;
  const selectedDelete = selected ? DELETABLE[selected.kind] : undefined;

  const canEditMcp = useCallback(
    (entity: Entity) =>
      entity.kind === "mcp-server" &&
      entity.scope !== "plugin" &&
      entity.scope !== "managed" &&
      entity.scope !== "builtin" &&
      !entity.source.path.endsWith("claude_desktop_config.json"),
    [],
  );

  const rowActions = useCallback(
    (entity: Entity): MenuItem[] => {
      const items: MenuItem[] = [
        {
          label: "OPEN IN EXPLORER",
          onSelect: () => void reveal(entity.id),
        },
      ];
      if (canEditMcp(entity)) {
        items.push({
          label: "EDIT MCP SERVER…",
          onSelect: () => setModal({ type: "upsert-mcp", entity }),
        });
      }
      if (COPYABLE.has(entity.kind)) {
        items.push({
          label: "COPY TO PROJECT / GLOBAL…",
          onSelect: () => setModal({ type: "copy", entity }),
        });
      }
      items.push({ label: "SHOW IN MAP", onSelect: () => showInMap(entity) });
      const deletable = DELETABLE[entity.kind];
      if (deletable) {
        items.push({
          label: deletable.action,
          hint: editing ? "DEL" : "ASKS TO ENABLE EDITING",
          tone: "danger",
          onSelect: () => requestDelete(entity),
        });
      }
      return items;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editing, showInMap, canEditMcp],
  );

  const paletteActions = useMemo<PaletteAction[]>(() => {
    const actions: PaletteAction[] = [
      { id: "catalog-all", group: "SEARCH", label: "Search & Install Skills (Web + GitHub)", run: () => setModal({ type: "catalog", kind: "skill" }) },
      { id: "catalog-agents", group: "SEARCH", label: "Search & Install Subagents (Web + GitHub)", run: () => setModal({ type: "catalog", kind: "agent" }) },
      { id: "catalog-hooks", group: "SEARCH", label: "Search & Install Hooks (Web + GitHub)", run: () => setModal({ type: "catalog", kind: "hook" }) },
      { id: "create-skill", group: "NEW", label: "Create Skill (Global or Project)", run: () => setModal({ type: "create-skill" }) },
      { id: "create-agent", group: "NEW", label: "Create Subagent (Global or Project)", run: () => setModal({ type: "create-agent" }) },
      { id: "create-hook", group: "NEW", label: "Create Hook (Global or Project)", run: () => setModal({ type: "create-hook" }) },
      { id: "create-mcp", group: "NEW", label: "Add MCP Server (Global or Project)", run: () => setModal({ type: "upsert-mcp", entity: null }) },
      { id: "create-rule", group: "NEW", label: "Add Project Best-Practices Rule / CLAUDE.md", run: () => setModal({ type: "create-rule" }) },
      { id: "view-overview", group: "VIEW", label: "Overview Dashboard", run: () => openView({ type: "overview" }) },
      { id: "view-map", group: "VIEW", label: "Architecture Map", run: () => openView({ type: "map", focus: null }) },
      { id: "view-dups", group: "VIEW", label: "Duplicate Skills Finder", detail: `${duplicates.length} group(s)`, run: () => openView({ type: "duplicates" }) },
      { id: "view-trash", group: "VIEW", label: "Trash (30-day restore)", detail: `${trash.length} item(s)`, run: () => openView({ type: "trash" }) },
      ...KIND_ORDER.map((kind) => ({
        id: `view-kind-${kind}`,
        group: "LIST",
        label: kind === "memory" ? "Memory & Rules" : KIND_LABEL[kind],
        run: () => openView({ type: "kind", kind }),
      })),
      { id: "action-rescan", group: "ACTION", label: "Rescan Local Files", shortcut: "F5", run: () => void rescan() },
      { id: "action-theme", group: "THEME", label: `Switch Theme to ${theme === "dark" ? "PAPER" : "DARK"}`, run: () => setTheme(theme === "dark" ? "paper" : "dark") },
    ];
    for (const entity of inventory?.entities ?? []) {
      if (entity.kind === "project") {
        actions.push({
          id: `proj-${entity.id}`,
          group: "PROJECT",
          label: `Focus Map: ${entity.name}`,
          detail: entity.source.path,
          run: () => openView({ type: "map", focus: entity.id }),
        });
      }
    }
    return actions;
  }, [duplicates.length, trash.length, inventory, theme, openView, rescan]);

  const tools = inventory?.providers.map((report) => report.info.id).join(",") || "all";
  const mapFocus = view.type === "map" && view.focus !== null ? inventory?.entities.find((entity) => entity.id === view.focus) : undefined;
  const command =
    view.type === "overview"
      ? `AGENTROPY.SCAN --tool=${tools} --view=overview`
      : view.type === "duplicates"
        ? "AGENTROPY.DUPLICATES --kind=skill"
        : view.type === "trash"
          ? "AGENTROPY.TRASH --list"
          : view.type === "map"
            ? `AGENTROPY.MAP --tool=${tools} ${mapFocus ? `--around="${mapFocus.name}"` : "--root=machine"}`
            : `AGENTROPY.LIST --tool=${tools} --kind=${view.kind}${filter.trim() ? ` --filter="${filter.trim()}"` : ""}`;
  const hints: KeyHint[] = view.type === "map" ? MAP_HINTS : canDeleteHere ? [...BASE_HINTS, ["DEL", "DELETE"]] : BASE_HINTS;

  function listAside(kind: Kind) {
    if (kind === "skill") {
      return (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openView({ type: "duplicates" })}
            className="border border-line px-2 py-0.5 text-xs text-dim hover:bg-raised hover:text-fg"
          >
            DUPLICATES ({duplicates.length})
          </button>
          <button
            type="button"
            onClick={() => setModal({ type: "catalog", kind: "skill" })}
            className="border border-line px-2 py-0.5 text-xs text-fg hover:bg-raised"
          >
            SEARCH &amp; INSTALL
          </button>
          <button
            type="button"
            onClick={() => setModal({ type: "create-skill" })}
            className="border border-fg bg-fg px-2 py-0.5 text-xs font-semibold text-bg hover:opacity-90"
          >
            + NEW SKILL
          </button>
        </div>
      );
    }
    if (kind === "mcp-server") {
      return (
        <button
          type="button"
          onClick={() => setModal({ type: "upsert-mcp", entity: null })}
          className="border border-fg bg-fg px-2 py-0.5 text-xs font-semibold text-bg hover:opacity-90"
        >
          + NEW MCP SERVER
        </button>
      );
    }
    if (kind === "agent") {
      return (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setModal({ type: "catalog", kind: "agent" })}
            className="border border-line px-2 py-0.5 text-xs text-fg hover:bg-raised"
          >
            SEARCH &amp; INSTALL
          </button>
          <button
            type="button"
            onClick={() => setModal({ type: "create-agent" })}
            className="border border-fg bg-fg px-2 py-0.5 text-xs font-semibold text-bg hover:opacity-90"
          >
            + NEW AGENT
          </button>
        </div>
      );
    }
    if (kind === "hook") {
      return (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setModal({ type: "catalog", kind: "hook" })}
            className="border border-line px-2 py-0.5 text-xs text-fg hover:bg-raised"
          >
            SEARCH &amp; INSTALL
          </button>
          <button
            type="button"
            onClick={() => setModal({ type: "create-hook" })}
            className="border border-fg bg-fg px-2 py-0.5 text-xs font-semibold text-bg hover:opacity-90"
          >
            + NEW HOOK
          </button>
        </div>
      );
    }
    if (kind === "memory") {
      return (
        <button
          type="button"
          onClick={() => setModal({ type: "create-rule" })}
          className="border border-fg bg-fg px-2 py-0.5 text-xs font-semibold text-bg hover:opacity-90"
        >
          + ADD RULE / CLAUDE.MD
        </button>
      );
    }
    return undefined;
  }

  return (
    <div className="flex h-full flex-col bg-bg text-fg">
      <GlobalContextMenu />
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-1 focus:left-1 focus:z-10 focus:bg-fg focus:px-2 focus:text-bg"
      >
        Skip to content
      </a>
      <PromptHeader
        command={command}
        editing={editing}
        onToggleEditing={toggleEditing}
        onOpenPalette={() => setPaletteOpen(true)}
      >
        <ThemeSwitch theme={theme} onTheme={setTheme} />
      </PromptHeader>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <Sidebar
          inventory={inventory}
          trashCount={trash.length}
          duplicateCount={duplicates.length}
          view={view}
          onView={openView}
        />
        <main id="main" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col outline-none">
          {notice && (
            <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-raised px-3 py-1.5 text-sm">
              <p role="status" className="min-w-0 flex-1">
                <span className={NOTICE_MARK[notice.tone].colour}>{NOTICE_MARK[notice.tone].mark}</span> {notice.text}
              </p>
              {notice.revealId && (
                <button
                  type="button"
                  className="shrink-0 border border-fg bg-bg px-2 py-0.5 text-xs font-semibold text-fg hover:bg-fg hover:text-bg"
                  onClick={() => notice.revealId && void reveal(notice.revealId)}
                >
                  OPEN IN EXPLORER
                </button>
              )}
              {notice.trash && view.type !== "trash" && (
                <button type="button" className="shrink-0 px-1 hover:bg-bg" onClick={() => openView({ type: "trash" })}>
                  [OPEN TRASH]
                </button>
              )}
              <button type="button" className="shrink-0 px-1 hover:bg-bg" onClick={() => setNotice(null)}>
                [DISMISS]
              </button>
            </div>
          )}

          {inventory === null ? (
            <div className="p-3">
              <Panel title="Scan">
                <p className="p-3" role="status">
                  {scanState.phase === "error" ? (
                    <>
                      <span className="text-danger">[ERR]</span> {scanState.message}
                    </>
                  ) : (
                    <>
                      <span className="text-accent">[..]</span> READING LOCAL FILES. NOTHING IS CHANGED.
                    </>
                  )}
                </p>
              </Panel>
            </div>
          ) : view.type === "overview" ? (
            <Overview
              inventory={inventory}
              duplicateCount={duplicates.length}
              onOpenKind={(kind) => openView({ type: "kind", kind })}
              onOpenDuplicates={() => openView({ type: "duplicates" })}
              onOpenCatalog={() => setModal({ type: "catalog", kind: "skill" })}
              onCreateSkill={() => setModal({ type: "create-skill" })}
              onCreateMcp={() => setModal({ type: "upsert-mcp", entity: null })}
              onCreateAgent={() => setModal({ type: "create-agent" })}
              onCreateHook={() => setModal({ type: "create-hook" })}
              onCreateRule={() => setModal({ type: "create-rule" })}
            />
          ) : view.type === "duplicates" ? (
            <DuplicatesView
              groups={duplicates}
              loading={duplicatesLoading}
              onRefresh={() => void refreshDuplicates()}
              onPromote={submitChangePlan}
            />
          ) : view.type === "trash" ? (
            <TrashView entries={trash} onRestore={(entry) => void restore(entry)} onDeleteForever={requestDeleteForever} />
          ) : view.type === "map" ? (
            <MapView
              inventory={inventory}
              focusId={view.focus}
              onFocus={(focus) => setView({ type: "map", focus })}
              onShowInList={showInList}
              onOpenList={(kind) => openView({ type: "kind", kind })}
              onCopyEntity={(entity) => setModal({ type: "copy", entity })}
              onSaveMarkdown={handleSaveMarkdown}
              reloadToken={reloadToken}
            />
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 xl:flex-row">
              <Panel
                title={view.kind === "memory" ? "MEMORY & RULES" : KIND_LABEL[view.kind]}
                className="min-h-0 flex-[3]"
                aside={listAside(view.kind)}
              >
                <EntityTable
                  label={KIND_LABEL[view.kind]}
                  entities={kindEntities}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                  filter={filter}
                  onFilter={setFilter}
                  filterRef={filterRef}
                  projectNames={projectNames}
                  rowActions={rowActions}
                  onDeleteKey={canDeleteHere ? requestDelete : undefined}
                  grouper={groupsHere ? grouper : undefined}
                />
              </Panel>
              <DetailPane
                entity={selected}
                projectName={selected?.project ? (projectNames.get(selected.project) ?? null) : null}
                className="min-h-0 flex-[2] xl:max-w-[36rem]"
                reloadToken={reloadToken}
                onSaveMarkdown={handleSaveMarkdown}
                actions={
                  selected ? (
                    <>
                      <ActionButton onClick={() => void reveal(selected.id)}>OPEN IN EXPLORER</ActionButton>
                      <ActionButton onClick={() => showInMap(selected)}>SHOW IN MAP</ActionButton>
                      {canEditMcp(selected) && (
                        <ActionButton onClick={() => setModal({ type: "upsert-mcp", entity: selected })}>
                          EDIT SERVER…
                        </ActionButton>
                      )}
                      {COPYABLE.has(selected.kind) && (
                        <ActionButton onClick={() => setModal({ type: "copy", entity: selected })}>
                          COPY TO…
                        </ActionButton>
                      )}
                      {selectedDelete && (
                        <>
                          <ActionButton tone="danger" onClick={() => requestDelete(selected)}>
                            {selectedDelete.action}
                          </ActionButton>
                          <span className="basis-full font-sans text-xs text-dim">{selectedDelete.explain}</span>
                        </>
                      )}
                    </>
                  ) : undefined
                }
              />
            </div>
          )}
        </main>
      </div>

      <StatusLine state={scanState} hints={hints} />

      {paletteOpen && <CommandPalette actions={paletteActions} onClose={() => setPaletteOpen(false)} />}

      {modal?.type === "create-skill" && inventory && (
        <SkillModal
          entities={inventory.entities}
          onOpenCatalog={() => setModal({ type: "catalog", kind: "skill", returnTo: "create-skill" })}
          onClose={() => setModal(null)}
          onSubmit={submitChangePlan}
        />
      )}
      {modal?.type === "create-agent" && inventory && (
        <AgentModal
          entities={inventory.entities}
          onOpenCatalog={() => setModal({ type: "catalog", kind: "agent", returnTo: "create-agent" })}
          onClose={() => setModal(null)}
          onSubmit={submitChangePlan}
        />
      )}
      {modal?.type === "create-hook" && inventory && (
        <HookModal
          entities={inventory.entities}
          onOpenCatalog={() => setModal({ type: "catalog", kind: "hook", returnTo: "create-hook" })}
          onClose={() => setModal(null)}
          onSubmit={submitChangePlan}
        />
      )}
      {modal?.type === "catalog" && inventory && (
        <CatalogModal
          entities={inventory.entities}
          initialKind={modal.kind}
          onBack={modal.returnTo ? () => setModal({ type: modal.returnTo! }) : undefined}
          backLabel={
            modal.returnTo === "create-skill"
              ? "← BACK TO NEW SKILL"
              : modal.returnTo === "create-agent"
                ? "← BACK TO NEW SUBAGENT"
                : modal.returnTo === "create-hook"
                  ? "← BACK TO NEW HOOK"
                  : undefined
          }
          onClose={() => setModal(null)}
          onSubmit={submitChangePlan}
        />
      )}
      {modal?.type === "create-rule" && inventory && (
        <RuleModal entities={inventory.entities} onClose={() => setModal(null)} onSubmit={submitChangePlan} />
      )}
      {modal?.type === "upsert-mcp" && inventory && (
        <McpModal
          entities={inventory.entities}
          editingEntity={modal.entity}
          onClose={() => setModal(null)}
          onSubmit={submitChangePlan}
        />
      )}
      {modal?.type === "copy" && inventory && (
        <CopyModal
          entity={modal.entity}
          entities={inventory.entities}
          onClose={() => setModal(null)}
          onSubmit={submitChangePlan}
        />
      )}

      {prompt?.type === "enable-editing" && (
        <ConfirmDialog
          title="Switch editing on"
          confirmLabel="SWITCH EDITING ON"
          onClose={() => setPrompt(null)}
          onConfirm={async () => {
            await switchEditing(true);
            const next = prompt.nextAction;
            setPrompt(null);
            next?.();
          }}
        >
          <p>agentropy starts in read-only mode. With editing enabled, it can:</p>
          <ul className="list-disc pl-6">
            <li>create, install, edit, or copy skills, subagents, hooks, rules, and MCP servers;</li>
            <li>move removed or overwritten items to its 30-day Trash for safe restore;</li>
            <li>promote duplicated skills to Global and remove project duplicates.</li>
          </ul>
          <p>Editing resets back to read-only whenever you close agentropy.</p>
        </ConfirmDialog>
      )}

      {prompt?.type === "delete" && (
        <DeleteDialog
          entity={prompt.entity}
          onClose={() => setPrompt(null)}
          onDone={(entity, receipt) => void afterDelete(entity, receipt)}
        />
      )}

      {prompt?.type === "plan" && (
        <PlanDialog
          title={prompt.title}
          subject={prompt.subject}
          planningMessage="PREPARING SAFE CHANGE PLAN. NOTHING HAS CHANGED YET."
          workingMessage="APPLYING CHANGES AND SAVING BACKUPS…"
          confirmLabel="APPLY CHANGES"
          plan={() => planChange(prompt.change)}
          onClose={() => setPrompt(null)}
          onDone={(receipt) => void afterPlanApplied(prompt.title, prompt.subject, prompt.change, receipt)}
        />
      )}

      {prompt?.type === "delete-forever" && (
        <ConfirmDialog
          title="Delete for good"
          confirmLabel="DELETE FOR GOOD"
          tone="danger"
          confirmWord="DELETE"
          onClose={() => setPrompt(null)}
          onConfirm={async () => {
            await deleteTrash(prompt.entry.id);
            await refreshTrash();
            setPrompt(null);
            setNotice({ tone: "ok", text: "THE COPY WAS REMOVED FROM THE TRASH FOR GOOD." });
          }}
        >
          <p>
            This removes the kept copy of <strong>{prompt.entry.summary.replace(/^Delete /, "")}</strong> (
            {formatBytes(prompt.entry.bytes)}). It cannot be brought back afterwards.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
