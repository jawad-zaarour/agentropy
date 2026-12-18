import { isTauri } from "@tauri-apps/api/core";
import { Compass, CopyCheck, LayoutDashboard, type LucideIcon, Lock, LockOpen, Monitor, Moon, RefreshCw, Sun, Trash2, Waypoints } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { EmptyState } from "../components/ui/Card";
import { CommandPalette, type PaletteAction } from "../components/ui/CommandPalette";
import { type MenuItem, useMenu } from "../components/ui/ContextMenu";
import { GlobalContextMenu } from "../components/ui/GlobalContextMenu";
import { type Notice, Toast } from "../components/ui/Toast";
import { ConfirmDialog } from "../features/changes/ConfirmDialog";
import { DeleteDialog } from "../features/changes/DeleteDialog";
import { PlanDialog } from "../features/changes/PlanDialog";
import type { DialogRequest } from "../features/create/CreateDialogs";
import { CATALOG_LABEL } from "../features/discover/catalog";
import { DuplicatesView } from "../features/duplicates/DuplicatesView";
import { makeGrouper } from "../features/inventory/grouping";
import { InventoryView } from "../features/inventory/InventoryView";
import { Overview } from "../features/overview/Overview";
import { ProjectsView } from "../features/projects/ProjectsView";
import { TrashView } from "../features/trash/TrashView";
import {
  type CatalogKind,
  type Change,
  deleteTrash,
  type Entity,
  errorText,
  planChange,
  type Receipt,
  restoreTrash,
  resumeSession,
  revealInExplorer,
  saveMarkdown,
  setEditing as setCoreEditing,
  type TrashEntry,
} from "../lib/api";
import { formatBytes, KIND_LABEL, KIND_ONE, KIND_ORDER, SCOPE_LABEL } from "../lib/format";
import { CATALOG_KINDS, CREATE_KINDS, type CreateTarget, KIND_META } from "../lib/kinds";
import { revealLabel } from "../lib/platform";
import { indexOverrides } from "../lib/precedence";
import { installedTools, readBy, scopeInventory, sharesOf, toolsOf, toolWord } from "../lib/tools";
import { usageByEntity } from "../lib/usage";
import { findCreated, toolNamedBy } from "./created";
import { useDuplicates, useInventory, useNarrow, useRoute, useStoredFlag, useStoredText, useThemeMode, useTrash } from "./hooks";
import { currentView, HOME, listOf, type View } from "./routes";
import { Sidebar } from "./Sidebar";
import { BASE_HINTS, MAP_HINTS, StatusBar } from "./StatusBar";
import { Topbar } from "./Topbar";
import { type Workbench, WorkbenchContext } from "./workbench";

// What the first paint does not need is fetched when it is first shown:
// two heavy screens, and the dialogs that draft changes.
const MapView = lazy(() => import("../features/map/MapView"));
const DiscoverView = lazy(() => import("../features/discover/DiscoverView"));
const CreateDialogs = lazy(() => import("../features/create/CreateDialogs"));

type Prompt =
  | { type: "enable-editing"; nextAction?: () => void; onCancel?: () => void }
  | { type: "delete"; entity: Entity; provider?: string }
  | { type: "plan"; title: string; subject: string; change: Change }
  | { type: "delete-forever"; entry: TrashEntry };

/** Below this width the sidebar shows icons only. */
const NARROW_WIDTH = 920;

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}

function ScreenLoading() {
  return (
    <div role="status" aria-label="Loading" className="flex flex-1 gap-4 p-4">
      <div className="skeleton flex-[3] rounded-xl" />
      <div className="skeleton hidden flex-[2] rounded-xl lg:block" />
    </div>
  );
}

export default function App() {
  const [theme, setTheme] = useThemeMode();
  const [view, navigate] = useRoute();
  const trash = useTrash();
  const duplicates = useDuplicates();
  const [editing, setEditing] = useState(false);
  const { refresh: refreshTrash } = trash;
  const { refresh: refreshDuplicates } = duplicates;
  const { inventory, scanState, rescan, changedOnDisk } = useInventory((result) => {
    setEditing(!result.readOnly);
    void refreshDuplicates();
  });

  const [modal, setModal] = useState<DialogRequest | null>(null);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  /** An item the map should bring into view. */
  const [mapReveal, setMapReveal] = useState<string | null>(null);
  /** Where the catalog installs by default: set when it was opened from a project. */
  const [installTarget, setInstallTarget] = useState<CreateTarget | null>(null);
  /** The tool the catalog installs for by default: set when it was opened from a dialog for that tool. */
  const [installTool, setInstallTool] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useStoredFlag("sidebarCollapsed", false);
  /** The tool the screens are narrowed to. Empty, or a tool that is gone: every tool. */
  const [toolId, setToolId] = useStoredText("tool", "");
  const tools = useMemo(() => installedTools(inventory), [inventory]);
  const tool = useMemo(() => tools.find((item) => item.id === toolId) ?? null, [tools, toolId]);
  /** What the screens show. Dialogs and the search still see every tool's things. */
  const shown = useMemo(() => (inventory ? scopeInventory(inventory, tool) : null), [inventory, tool]);
  const narrow = useNarrow(NARROW_WIDTH);
  const filterRef = useRef<HTMLInputElement>(null);
  const newMenu = useMenu();

  useEffect(() => {
    void rescan();
    void refreshTrash();
  }, [rescan, refreshTrash]);

  const refreshAll = useCallback(() => Promise.all([rescan(), refreshTrash()]), [rescan, refreshTrash]);
  const dismissNotice = useCallback(() => setNotice(null), []);
  const clearReveal = useCallback(() => setMapReveal(null), []);

  // ---- global shortcuts -----------------------------------------------------

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const dialogOpen = document.querySelector("dialog[open]") !== null;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        if (!dialogOpen) {
          event.preventDefault();
          setPaletteOpen(true);
        }
        return;
      }
      if (dialogOpen) {
        return;
      }
      if (event.key === "F5") {
        event.preventDefault();
        void refreshAll();
      } else if (event.key === "/" && !isTyping(event.target) && filterRef.current) {
        event.preventDefault();
        filterRef.current.focus();
        filterRef.current.select();
      } else if (event.key === "Escape" && isTyping(event.target)) {
        (event.target as HTMLElement).blur();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [refreshAll]);

  // ---- the editing switch and what waits behind it --------------------------

  async function switchEditing(enabled: boolean) {
    setEditing(await setCoreEditing(enabled));
  }

  function toggleEditing() {
    if (editing) {
      void switchEditing(false);
      setNotice({ tone: "ok", text: "Editing is off. agentropy is read-only again." });
    } else {
      setPrompt({ type: "enable-editing" });
    }
  }

  /** Run `action` now, or after the user agrees to switch editing on. */
  function withEditing(action: () => void) {
    if (editing) {
      action();
    } else {
      setPrompt({ type: "enable-editing", nextAction: action });
    }
  }

  const reveal = useCallback(async (entityId: string) => {
    try {
      await revealInExplorer(entityId);
    } catch (error) {
      setNotice({ tone: "error", text: errorText(error) });
    }
  }, []);

  const resume = useCallback(async (entity: Entity) => {
    try {
      const opened = await resumeSession(entity.id);
      setNotice({ tone: "ok", text: `Opened ${opened.terminal} in ${opened.cwd}: ${opened.command}` });
    } catch (error) {
      setNotice({ tone: "error", text: errorText(error) });
    }
  }, []);

  /** The follow-up steps a report offers once something was written or moved. */
  function followUps(entity: Entity | null, receipt: Receipt): Notice["actions"] {
    const actions: NonNullable<Notice["actions"]> = [];
    if (entity) {
      actions.push({ label: revealLabel(), run: () => void reveal(entity.id) });
    }
    if (receipt.trashId !== null) {
      const kept = receipt.trashId;
      actions.push({ label: "Undo", run: () => void undo(kept) });
      actions.push({ label: "Open trash", run: () => navigate({ type: "trash" }) });
    }
    return actions;
  }

  /**
   * Take a change back with the copy it kept: what it removed returns, and
   * where it wrote something new, the earlier version returns and the new one
   * goes to the trash in its place.
   */
  async function undo(trashId: string) {
    try {
      const report = await restoreTrash(trashId, true);
      await refreshAll();
      setReloadToken((token) => token + 1);
      const back = `${report.restored.length} item${report.restored.length === 1 ? "" : "s"} put back`;
      if (report.skipped.length === 0) {
        setNotice({
          tone: "ok",
          text: `Undone: ${back}.${report.replacedTrashId ? " What the change had written is in the trash for 30 days." : ""}`,
          actions: report.replacedTrashId ? [{ label: "Open trash", run: () => navigate({ type: "trash" }) }] : undefined,
        });
      } else {
        const first = report.skipped[0];
        setNotice({
          tone: "warn",
          text: `Not everything could be undone: ${back}, ${report.skipped.length} stayed in the trash. ${first.reason} (${first.path}).`,
          actions: [{ label: "Open trash", run: () => navigate({ type: "trash" }) }],
        });
      }
    } catch (error) {
      setNotice({ tone: "error", text: errorText(error) });
    }
  }

  async function saveMarkdownNow(entity: Entity, newText: string, expectedHash: string) {
    const receipt = await saveMarkdown(entity.id, newText, expectedHash);
    await refreshAll();
    setReloadToken((token) => token + 1);
    setNotice({
      tone: "ok",
      text: `Saved ${entity.name}. The previous version (${formatBytes(receipt.keptBytes)}) is in the trash for 30 days.`,
      actions: followUps(null, receipt),
    });
  }

  function handleSaveMarkdown(entity: Entity, newText: string, expectedHash: string): Promise<void> {
    if (editing) {
      return saveMarkdownNow(entity, newText, expectedHash);
    }
    // Saving waits for the editing switch; declining it ends the save instead of leaving it pending.
    return new Promise<void>((resolve, reject) => {
      setPrompt({
        type: "enable-editing",
        nextAction: () => void saveMarkdownNow(entity, newText, expectedHash).then(resolve, reject),
        onCancel: () => reject(new Error("Editing stayed off, so nothing was saved.")),
      });
    });
  }

  async function afterDelete(entity: Entity, receipt: Receipt, provider?: string) {
    setPrompt(null);
    const [result] = await refreshAll();
    // The scan took a moment: act on the screen the user is on now.
    const now = currentView();
    const one = KIND_ONE[entity.kind];
    const its = toolWord(tools.find((item) => item.id === (provider ?? entity.provider)));
    if (entity.kind === "project") {
      // A project stays listed while another tool keeps records of it, or while it holds something:
      // what counts is that the records that were to go are gone.
      const after = result?.entities.find((item) => item.id === entity.id);
      const shares = after ? sharesOf(after) : {};
      const left = provider ? (shares[provider]?.sessions ?? 0) : Object.values(shares).reduce((sum, share) => sum + share.sessions, 0);
      const whose = provider ? `${its}'s` : "the tools'";
      const kept =
        receipt.trashId === null ? "There was nothing to keep a copy of." : `A copy (${formatBytes(receipt.keptBytes)}) is in the trash for 30 days.`;
      setNotice({
        tone: left > 0 ? "warn" : "ok",
        text:
          left > 0
            ? `Not all of ${whose} records of ${entity.name} could be removed: ${left} session(s) are still there. Rescan with F5.`
            : `Removed ${whose} records of ${entity.name}. ${kept}`,
        actions: followUps(null, receipt),
      });
      return;
    }
    if (now.type === "kind" && now.selected === entity.id) {
      navigate({ ...now, selected: null });
    }
    const stillListed = result?.entities.some((item) => item.id === entity.id) ?? false;
    const actions = followUps(null, receipt);
    if (stillListed) {
      const said = receipt.toolOutput.trim();
      setNotice({
        tone: "warn",
        text: `The ${one} ${entity.name} is still listed after the change.${said ? ` ${its} said: ${said}` : " Rescan with F5."}`,
        actions,
      });
      return;
    }
    if (entity.kind === "plugin") {
      // Nothing goes to the trash: the plugin can be installed again from the catalog.
      setNotice({ tone: "ok", text: `Claude Code uninstalled the plugin ${entity.name}. It can be installed again from the catalog.`, actions });
      return;
    }
    const kept =
      receipt.trashId === null ? "There was nothing to keep a copy of." : `A copy (${formatBytes(receipt.keptBytes)}) is in the trash for 30 days.`;
    const done =
      entity.kind === "mcp-server"
          ? entity.provider === "claude"
            ? `Claude Code removed the server ${entity.name}.`
            : `Removed the server ${entity.name} from ${its}'s settings.`
          : entity.kind === "hook"
            ? `Removed the hook ${entity.name}.`
            : `Moved the ${one} ${entity.name} to the trash.`;
    setNotice({ tone: "ok", text: `${done} ${kept}`, actions });
  }

  async function afterPlanApplied(title: string, subject: string, change: Change, receipt: Receipt) {
    setPrompt(null);
    const before = inventory?.entities ?? [];
    const [result] = await refreshAll();
    setReloadToken((token) => token + 1);

    const created = result ? findCreated(change, before, result.entities, tools) : null;
    // The scan took a moment, and the user may have moved on: act on the screen they are on now.
    const now = currentView();
    // With the screens narrowed to one tool, an item made for another is not on them: it is not
    // selected in a list that does not show it. The notice offers to go to where it is.
    const elsewhere = created !== null && tool !== null && !readBy(created, tool);
    const inItsList = created !== null && !elsewhere && now.type === "kind" && now.kind === created.kind;
    if (created && elsewhere) {
      // Nothing to select here.
    } else if (created && now.type === "map") {
      // Show the new item where it was added: on the map.
      setMapReveal(created.id);
    } else if (created && now.type === "kind" && inItsList) {
      // Or select it in the list of its kind.
      navigate({ ...now, project: now.project === created.project ? now.project : null, selected: created.id });
    }
    const actions = followUps(created, receipt) ?? [];
    if (created && elsewhere) {
      const readers = toolsOf(created, tools);
      const its = readers.find((item) => item.id === toolNamedBy(change)) ?? readers[0];
      if (its) {
        actions.unshift({
          label: `Show in ${its.name}`,
          run: () => {
            setToolId(its.id);
            showInList(created);
          },
        });
      }
    } else if (created && !inItsList && now.type !== "map") {
      actions.unshift({ label: `Open in ${KIND_LABEL[created.kind].toLowerCase()}`, run: () => showInList(created) });
    }
    if (change.change === "delete") {
      // Several items at once: say how many went, and how many the plan left where they are.
      const left = result ? change.entityIds.filter((id) => result.entities.some((entity) => entity.id === id)).length : 0;
      const gone = change.entityIds.length - left;
      if (now.type === "kind" && now.selected !== null && change.entityIds.includes(now.selected)) {
        navigate({ ...now, selected: null });
      }
      setNotice({
        tone: left > 0 ? "warn" : "ok",
        text: `Removed ${gone} of ${subject}.${left > 0 ? ` ${left} stayed where they are, for the reasons the plan gave.` : ""} ${
          receipt.trashId ? `A copy (${formatBytes(receipt.keptBytes)}) is in the trash for 30 days.` : ""
        }`.trim(),
        actions,
      });
      return;
    }
    setNotice({
      tone: "ok",
      text: `${title}: ${subject} is done.${receipt.trashId ? ` A backup (${formatBytes(receipt.keptBytes)}) is in the trash for 30 days.` : ""}`,
      actions,
    });
  }

  // ---- trash ----------------------------------------------------------------

  async function restore(entry: TrashEntry, replace = false) {
    try {
      const report = await restoreTrash(entry.id, replace);
      await refreshAll();
      setReloadToken((token) => token + 1);
      if (report.skipped.length === 0) {
        setNotice({
          tone: "ok",
          text: `Restored ${report.restored.length} item(s). They are back where they were.${
            report.replacedTrashId ? " What was in their place is in the trash for 30 days." : ""
          }`,
        });
      } else {
        const first = report.skipped[0];
        // Something is in the way: a restore never overwrites it, but it can
        // move it to the trash first when the user asks for exactly that.
        const inTheWay = !replace && report.skipped.some((item) => item.reason.includes("already exists"));
        setNotice({
          tone: "warn",
          text: `Restored ${report.restored.length} item(s). ${report.skipped.length} stayed in the trash: ${first.reason} (${first.path}).${
            inTheWay ? " The kept copy can take its place: what is there now then goes to the trash." : ""
          }`,
          actions: inTheWay ? [{ label: "Replace with the kept copy", run: () => void restore(entry, true) }] : undefined,
        });
      }
    } catch (error) {
      setNotice({ tone: "error", text: errorText(error) });
    }
  }

  // ---- what every screen can ask for ----------------------------------------

  function showInList(entity: Entity) {
    document.getElementById("main")?.focus();
    navigate({ type: "kind", kind: entity.kind, project: null, selected: entity.id });
  }

  function showInMap(entity: Entity) {
    document.getElementById("main")?.focus();
    setMapReveal(entity.id);
    navigate({ type: "map", focus: null });
  }

  function discover(kind: CatalogKind, target?: CreateTarget, toolId?: string) {
    setModal(null);
    setInstallTarget(target ?? null);
    setInstallTool(toolId ?? null);
    navigate({ type: "discover", kind });
  }

  function submitChange(title: string, subject: string, change: Change) {
    setModal(null);
    withEditing(() => setPrompt({ type: "plan", title, subject, change }));
  }

  /** Several items, one plan: what cannot be removed is named in the plan and left out. */
  function removeMany(chosen: Entity[]) {
    if (chosen.length === 1) {
      bench.remove(chosen[0]);
      return;
    }
    const kinds = new Set(chosen.map((entity) => entity.kind));
    const [only] = kinds;
    const subject = kinds.size === 1 ? `${chosen.length} ${KIND_LABEL[only].toLowerCase()}` : `${chosen.length} items`;
    // With the screens narrowed to a tool, a project loses that tool's records and no other's.
    submitChange("Delete", subject, { change: "delete", entityIds: chosen.map((entity) => entity.id), ...(tool ? { provider: tool.id } : {}) });
  }

  const bench: Workbench = {
    editing,
    tools,
    tool,
    navigate,
    create: (kind, target) => setModal({ type: "create", kind, target }),
    discover,
    editMcp: (entity) => setModal({ type: "edit-mcp", entity }),
    editHook: (entity) => setModal({ type: "edit-hook", entity }),
    copy: (entity) => setModal({ type: "copy", entity }),
    // A project is every tool's: with the screens narrowed to one, it is that tool's records that go,
    // whether the removal was asked for in a menu, with the Delete key or on the map.
    remove: (entity, toolId) => withEditing(() => setPrompt({ type: "delete", entity, provider: toolId ?? (entity.kind === "project" ? tool?.id : undefined) })),
    removeMany,
    reveal: (entityId) => void reveal(entityId),
    resume: (entity) => void resume(entity),
    showInMap,
    showInList,
    submitChange,
    saveMarkdown: handleSaveMarkdown,
    notify: setNotice,
  };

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
  const grouper = useMemo(() => (shown ? makeGrouper(shown) : undefined), [shown]);
  // Duplicates are looked for among Claude Code's skills: with another tool chosen there are none to show.
  const duplicateGroups = useMemo(() => (tool === null || tool.id === "claude" ? duplicates.groups : []), [tool, duplicates.groups]);
  const duplicateIds = useMemo(
    () => new Set(duplicateGroups.flatMap((group) => group.members.map((member) => member.entityId))),
    [duplicateGroups],
  );
  const usage = useMemo(() => usageByEntity(shown?.entities ?? []), [shown]);
  const overrides = useMemo(() => indexOverrides(shown?.entities ?? []), [shown]);

  /** Where "New" puts things: the project a list is narrowed to, when it is. */
  const contextTarget: CreateTarget | undefined =
    view.type === "kind" && view.project !== null ? { scope: "project", project: view.project } : undefined;

  function newItems(): MenuItem[] {
    return [
      ...CREATE_KINDS.map((kind) => ({
        label: `${KIND_META[kind].create}…`,
        icon: KIND_META[kind].icon,
        onSelect: () => bench.create(kind, contextTarget),
      })),
      { label: "Install from the catalog…", icon: Compass, separated: true, onSelect: () => discover("skill", contextTarget) },
    ];
  }

  const paletteActions = useMemo<PaletteAction[]>(() => {
    const go = (next: View) => () => navigate(next);
    const actions: PaletteAction[] = [
      { id: "go-overview", group: "Go to", label: "Overview", icon: LayoutDashboard, run: go(HOME) },
      { id: "go-map", group: "Go to", label: "Map", icon: Waypoints, run: go({ type: "map", focus: null }) },
      { id: "go-discover", group: "Go to", label: "Discover", icon: Compass, detail: "Community catalog", run: go({ type: "discover", kind: "skill" }) },
      ...KIND_ORDER.map((kind) => ({
        id: `go-${kind}`,
        group: "Go to",
        label: KIND_LABEL[kind],
        icon: KIND_META[kind].icon,
        run: go(listOf(kind)),
      })),
      { id: "go-duplicates", group: "Go to", label: "Duplicates", icon: CopyCheck, detail: `${duplicates.groups.length} group(s)`, run: go({ type: "duplicates" }) },
      { id: "go-trash", group: "Go to", label: "Trash", icon: Trash2, detail: `${trash.entries.length} entr${trash.entries.length === 1 ? "y" : "ies"}`, run: go({ type: "trash" }) },
      ...CREATE_KINDS.map((kind) => ({
        id: `new-${kind}`,
        group: "Create",
        label: KIND_META[kind].create ?? "",
        icon: KIND_META[kind].icon,
        run: () => setModal({ type: "create", kind }),
      })),
      ...CATALOG_KINDS.map((kind) => ({
        id: `catalog-${kind}`,
        group: "Catalog",
        label: `Browse ${CATALOG_LABEL[kind].many.toLowerCase()} to install`,
        icon: Compass,
        run: go({ type: "discover", kind }),
      })),
      { id: "do-rescan", group: "Actions", label: "Rescan local files", icon: RefreshCw, shortcut: "F5", run: () => void refreshAll() },
      {
        id: "do-editing",
        group: "Actions",
        label: editing ? "Switch editing off" : "Switch editing on",
        icon: editing ? Lock : LockOpen,
        run: () => (editing ? void setCoreEditing(false).then(setEditing) : setPrompt({ type: "enable-editing" })),
      },
      { id: "theme-light", group: "Theme", label: "Light theme", icon: Sun, run: () => setTheme("light") },
      { id: "theme-dark", group: "Theme", label: "Dark theme", icon: Moon, run: () => setTheme("dark") },
      { id: "theme-system", group: "Theme", label: "Follow the system theme", icon: Monitor, run: () => setTheme("system") },
    ];
    const projectOf = new Map<string, string>();
    for (const entity of inventory?.entities ?? []) {
      if (entity.kind === "project") {
        if (entity.project !== null) {
          projectOf.set(entity.project, entity.name);
        }
        actions.push({
          id: `project-${entity.id}`,
          group: "Projects",
          label: entity.name,
          icon: KIND_META.project.icon,
          detail: entity.source.path,
          run: go(listOf("project", entity.id)),
        });
      }
    }
    // Every item on the machine, found by typing its name. Listed by kind, in
    // the order of the sidebar.
    for (const kind of KIND_ORDER) {
      if (kind === "project") {
        continue;
      }
      for (const entity of inventory?.entities ?? []) {
        if (entity.kind !== kind) {
          continue;
        }
        const place = entity.project !== null ? (projectOf.get(entity.project) ?? "a project") : SCOPE_LABEL[entity.scope];
        actions.push({
          id: `item-${entity.id}`,
          group: KIND_LABEL[kind],
          label: entity.name,
          icon: KIND_META[kind].icon,
          detail: entity.kind === "session" ? place : `${place} · ${entity.description?.trim() || entity.source.path}`,
          searchOnly: true,
          run: go(listOf(kind, entity.id)),
        });
      }
    }
    return actions;
  }, [duplicates.groups.length, trash.entries.length, inventory, editing, navigate, refreshAll, setTheme]);

  // ---- where we are ---------------------------------------------------------

  const here: { icon: LucideIcon; title: string; crumb: string | null } = (() => {
    switch (view.type) {
      case "overview":
        return { icon: LayoutDashboard, title: "Overview", crumb: null };
      case "map": {
        const focused = view.focus === null ? undefined : inventory?.entities.find((entity) => entity.id === view.focus);
        return { icon: Waypoints, title: "Map", crumb: focused ? `Around ${focused.name}` : null };
      }
      case "discover":
        return { icon: Compass, title: "Discover", crumb: CATALOG_LABEL[view.kind].many };
      case "kind":
        return { icon: KIND_META[view.kind].icon, title: KIND_LABEL[view.kind], crumb: view.project ? (projectNames.get(view.project) ?? view.project) : null };
      case "duplicates":
        return { icon: CopyCheck, title: "Duplicates", crumb: null };
      case "trash":
        return { icon: Trash2, title: "Trash", crumb: null };
    }
  })();

  function screen() {
    const inventory = shown;
    if (inventory === null) {
      return scanState.phase === "error" ? (
        <EmptyState
          icon={RefreshCw}
          title="The scan failed"
          action={
            <Button variant="primary" icon={RefreshCw} onClick={() => void refreshAll()}>
              Scan again
            </Button>
          }
        >
          {scanState.message}
        </EmptyState>
      ) : (
        <div role="status" className="flex flex-1 flex-col gap-4 p-4">
          <p className="text-[13px] text-dim">Reading local files. Nothing is changed.</p>
          <div className="skeleton h-40 rounded-xl" />
          <div className="skeleton h-24 rounded-xl" />
          <div className="skeleton min-h-0 flex-1 rounded-xl" />
        </div>
      );
    }
    switch (view.type) {
      case "overview":
        return <Overview inventory={inventory} duplicates={duplicateGroups} usage={usage} overrides={overrides} />;
      case "duplicates":
        return <DuplicatesView groups={duplicateGroups} loading={duplicates.loading} onRefresh={() => void refreshDuplicates()} />;
      case "trash":
        return (
          <TrashView
            entries={trash.entries}
            onRestore={(entry) => withEditing(() => void restore(entry))}
            onDeleteForever={(entry) => withEditing(() => setPrompt({ type: "delete-forever", entry }))}
          />
        );
      case "map":
        return (
          <Suspense fallback={<ScreenLoading />}>
            <MapView
              inventory={inventory}
              focusId={view.focus}
              onFocus={(focus) => navigate({ type: "map", focus })}
              usage={usage}
              reloadToken={reloadToken}
              revealId={mapReveal}
              onRevealed={clearReveal}
            />
          </Suspense>
        );
      case "discover":
        return (
          <Suspense fallback={<ScreenLoading />}>
            <DiscoverView
              kind={view.kind}
              onKind={(kind) => navigate({ type: "discover", kind })}
              entities={entities}
              target={installTarget}
              toolId={installTool ?? tool?.id ?? null}
            />
          </Suspense>
        );
      case "kind":
        if (view.kind === "project") {
          return (
            <ProjectsView inventory={inventory} selectedId={view.selected} onSelect={(id) => navigate({ ...view, selected: id })} filterRef={filterRef} />
          );
        }
        return (
          <InventoryView
            inventory={inventory}
            kind={view.kind}
            selectedId={view.selected}
            projectKey={view.project}
            onSelect={(id) => navigate({ ...view, selected: id })}
            onClearProject={() => navigate({ ...view, project: null })}
            initialSort={view.sort ?? null}
            show={view.show ?? null}
            onShow={(show) => navigate({ ...view, show })}
            duplicateIds={duplicateIds}
            overrides={overrides}
            projectNames={projectNames}
            usage={usage}
            grouper={grouper ?? makeGrouper(inventory)}
            duplicateCount={duplicateGroups.length}
            filterRef={filterRef}
            reloadToken={reloadToken}
          />
        );
    }
  }

  const duplicateCount = duplicateGroups.length;
  // The status bar counts what the screens show.
  const shownState =
    scanState.phase === "done" && shown && tool
      ? { ...scanState, items: shown.entities.length, bytes: shown.disk.reduce((sum, entry) => sum + entry.bytes, 0) }
      : scanState;
  const collapsed = narrow || sidebarCollapsed;
  const entities = inventory?.entities ?? [];

  return (
    <WorkbenchContext.Provider value={bench}>
      <div className="flex h-full bg-bg text-fg">
        <GlobalContextMenu />
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-1.5 focus:text-on-primary"
        >
          Skip to content
        </a>

        <Sidebar
          inventory={shown}
          tools={tools}
          tool={tool}
          onTool={(next) => setToolId(next ?? "")}
          trashCount={trash.entries.length}
          duplicateCount={duplicateCount}
          view={view}
          onView={navigate}
          onOpenPalette={() => setPaletteOpen(true)}
          theme={theme}
          onTheme={setTheme}
          collapsed={collapsed}
          onToggleCollapsed={narrow ? undefined : () => setSidebarCollapsed(!sidebarCollapsed)}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          <Topbar
            icon={here.icon}
            title={here.title}
            crumb={here.crumb}
            badge={
              <>
                {tool && <Badge>{tool.name}</Badge>}
                {!isTauri() && <Badge tone="warn">Sample data</Badge>}
              </>
            }
            scanning={scanState.phase === "scanning"}
            onRescan={() => void refreshAll()}
            editing={editing}
            onToggleEditing={toggleEditing}
            onNew={(anchor) => newMenu.openBelow(anchor, "Create", newItems(), "end")}
          />
          <main id="main" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col outline-none">
            {screen()}
          </main>
          <StatusBar
            state={shownState}
            hints={view.type === "map" ? MAP_HINTS : BASE_HINTS}
            changedOnDisk={changedOnDisk}
            onRescan={() => void refreshAll()}
          />
        </div>

        {notice && (
          <div className="pointer-events-none fixed inset-x-0 bottom-10 z-40 flex justify-center px-4">
            <Toast notice={notice} onDismiss={dismissNotice} />
          </div>
        )}
        {newMenu.element}

        {paletteOpen && <CommandPalette actions={paletteActions} onClose={() => setPaletteOpen(false)} />}

        {modal && (
          <Suspense fallback={null}>
            <CreateDialogs request={modal} entities={entities} onClose={() => setModal(null)} onSubmit={submitChange} onDiscover={discover} />
          </Suspense>
        )}

        {prompt?.type === "enable-editing" && (
          <ConfirmDialog
            title="Switch editing on?"
            confirmLabel="Switch editing on"
            onClose={() => {
              prompt.onCancel?.();
              setPrompt(null);
            }}
            onConfirm={async () => {
              await switchEditing(true);
              const next = prompt.nextAction;
              setPrompt(null);
              next?.();
            }}
          >
            <p>agentropy starts read-only. With editing on, it can:</p>
            <ul className="list-disc space-y-1 pl-5">
              <li>create, install, edit and copy skills, subagents, hooks, rules and MCP servers;</li>
              <li>move what it removes or replaces to its trash, where it stays for 30 days;</li>
              <li>fold duplicated skills into one Global copy.</li>
            </ul>
            <p className="text-dim">
              Every change still shows you its plan first, except saving a file you edited: that is applied at once, and the version before it goes
              to the trash. Editing switches off again when you close agentropy.
            </p>
          </ConfirmDialog>
        )}

        {prompt?.type === "delete" && (
          <DeleteDialog
            entity={prompt.entity}
            provider={prompt.provider}
            onClose={() => setPrompt(null)}
            onDone={(entity, receipt) => void afterDelete(entity, receipt, prompt.provider)}
          />
        )}

        {prompt?.type === "plan" && (
          <PlanSession
            key={`${prompt.title}|${prompt.subject}`}
            title={prompt.title}
            subject={prompt.subject}
            change={prompt.change}
            onClose={() => setPrompt(null)}
            onDone={(receipt) => void afterPlanApplied(prompt.title, prompt.subject, prompt.change, receipt)}
          />
        )}

        {prompt?.type === "delete-forever" && (
          <ConfirmDialog
            title="Delete for good?"
            confirmLabel="Delete for good"
            tone="danger"
            confirmWord="DELETE"
            onClose={() => setPrompt(null)}
            onConfirm={async () => {
              await deleteTrash(prompt.entry.id);
              await refreshTrash();
              setPrompt(null);
              setNotice({ tone: "ok", text: "The copy was removed from the trash for good." });
            }}
          >
            <p>
              This removes the kept copy of <strong>{prompt.entry.summary.replace(/^Delete /, "")}</strong> ({formatBytes(prompt.entry.bytes)}). It
              cannot be brought back afterwards.
            </p>
          </ConfirmDialog>
        )}
      </div>
    </WorkbenchContext.Provider>
  );
}

interface PlanSessionProps {
  title: string;
  subject: string;
  change: Change;
  onClose: () => void;
  onDone: (receipt: Receipt) => void;
}

/** One change on its way through the plan dialog. The planner is held steady so the plan is computed once. */
function PlanSession({ title, subject, change, onClose, onDone }: PlanSessionProps) {
  const plan = useCallback(() => planChange(change), [change]);
  return (
    <PlanDialog
      title={title}
      subject={subject}
      planningMessage="Preparing the plan. Nothing has changed yet."
      workingMessage="Applying the change and keeping backups…"
      confirmLabel="Apply"
      plan={plan}
      onClose={onClose}
      onDone={onDone}
    />
  );
}
