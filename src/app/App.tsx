import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MenuItem } from "../components/ui/ContextMenu";
import { ActionButton } from "../components/ui/Dialog";
import { Panel } from "../components/ui/Panel";
import { PromptHeader } from "../components/ui/PromptHeader";
import { BASE_HINTS, type KeyHint, type ScanState, StatusLine } from "../components/ui/StatusLine";
import { ThemeSwitch } from "../components/ui/ThemeSwitch";
import { ConfirmDialog } from "../features/changes/ConfirmDialog";
import { DeleteDialog } from "../features/changes/DeleteDialog";
import { DetailPane } from "../features/inventory/DetailPane";
import { EntityTable } from "../features/inventory/EntityTable";
import { makeGrouper } from "../features/inventory/grouping";
import { MapView } from "../features/map/MapView";
import { Overview } from "../features/overview/Overview";
import { TrashView } from "../features/trash/TrashView";
import {
  deleteTrash,
  type Entity,
  errorText,
  type Inventory,
  type Kind,
  listTrash,
  type Receipt,
  restoreTrash,
  scan,
  setEditing as setCoreEditing,
  type TrashEntry,
} from "../lib/api";
import { formatBytes, KIND_LABEL } from "../lib/format";
import { applyCrt, applyTheme, loadCrt, loadTheme, saveCrt, saveTheme, type ThemeName } from "../theme/tokens";
import { Sidebar, type View } from "./Sidebar";

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}

/** A short message about the last action, shown above the content. */
interface Notice {
  tone: "ok" | "warn" | "error";
  text: string;
  /** Offer a jump to the trash. */
  trash?: boolean;
}

type Prompt =
  | { type: "enable-editing"; then?: Entity }
  | { type: "delete"; entity: Entity }
  | { type: "delete-forever"; entry: TrashEntry };

/** The kinds of item that can be deleted, and how the action is worded. */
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
  memory: {
    action: "DELETE FILE…",
    explain: "Moves this memory file to agentropy's trash. You can restore it for 30 days.",
  },
  "mcp-server": {
    action: "REMOVE SERVER…",
    explain: "Asks Claude Code to remove this server. Its definition is kept in the trash for 30 days.",
  },
};

/** How a kind is named in a sentence about one item. */
const ONE: Partial<Record<Kind, string>> = { session: "SESSION", skill: "SKILL", memory: "MEMORY FILE" };

const MAP_HINTS: KeyHint[] = [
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
  const [crt, setCrt] = useState<boolean>(loadCrt);
  const [editing, setEditing] = useState(false);
  const [trash, setTrash] = useState<TrashEntry[]>([]);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const scanInFlight = useRef<Promise<Inventory | null> | null>(null);

  /** Scan, or join the scan already running. Resolves to the new inventory. */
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
  }, []);

  const refreshTrash = useCallback(async () => {
    try {
      setTrash(await listTrash());
    } catch {
      // The trash list is a convenience; a failure here must not block the app.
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

  useEffect(() => {
    applyCrt(crt);
    saveCrt(crt);
  }, [crt]);

  const openView = useCallback((next: View) => {
    setView(next);
    setFilter("");
    setSelectedId(null);
  }, []);

  // ---- jumps between the map and the lists -------------------------------------
  // The button that was pressed disappears with its screen, so the keyboard
  // focus is parked on the content area first instead of being lost.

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

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      // An open dialog owns the keyboard.
      if (document.querySelector("dialog[open]")) {
        return;
      }
      if (event.key === "F5") {
        // The webview would otherwise reload the page.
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

  // ---- editing switch -------------------------------------------------------

  async function switchEditing(enabled: boolean) {
    setEditing(await setCoreEditing(enabled));
  }

  function toggleEditing() {
    if (editing) {
      void switchEditing(false);
      setNotice({ tone: "ok", text: "EDITING IS OFF. AGENTROPY CANNOT CHANGE ANYTHING." });
    } else {
      setPrompt({ type: "enable-editing" });
    }
  }

  // ---- delete a project's records -----------------------------------------------

  function requestDelete(entity: Entity) {
    setPrompt(editing ? { type: "delete", entity } : { type: "enable-editing", then: entity });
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
    if (stillListed) {
      // Claude Code can write the entry back from a session that is still open.
      setNotice({
        tone: "warn",
        text: `CLAUDE CODE REMOVED ITS RECORDS OF "${entity.name}", BUT IT IS STILL LISTED. A RUNNING CLAUDE CODE SESSION MAY HAVE WRITTEN IT BACK. ${kept}`,
        trash: receipt.trashId !== null,
      });
    } else {
      setNotice({
        tone: "ok",
        text: `REMOVED CLAUDE CODE'S RECORDS OF "${entity.name}". ${kept}`,
        trash: receipt.trashId !== null,
      });
    }
  }

  // ---- trash ---------------------------------------------------------------------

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
    setPrompt(editing ? { type: "delete-forever", entry } : { type: "enable-editing" });
  }

  // ---- derived state ----------------------------------------------------------------

  const projectNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const entity of inventory?.entities ?? []) {
      if (entity.kind === "project" && entity.project) {
        names.set(entity.project, entity.name);
      }
    }
    return names;
  }, [inventory]);

  // Lists of things that belong to projects are grouped by project. The
  // project and plugin lists are flat: they are the groups.
  const grouper = useMemo(() => (inventory ? makeGrouper(inventory) : undefined), [inventory]);
  const groupsHere = view.type === "kind" && view.kind !== "project" && view.kind !== "plugin";

  const kindEntities = useMemo(
    () => (view.type === "kind" ? (inventory?.entities ?? []).filter((entity) => entity.kind === view.kind) : []),
    [inventory, view],
  );
  const selected = kindEntities.find((entity) => entity.id === selectedId) ?? null;
  const canDeleteHere = view.type === "kind" && DELETABLE[view.kind] !== undefined;
  const selectedDelete = selected ? DELETABLE[selected.kind] : undefined;

  const rowActions = useCallback(
    (entity: Entity): MenuItem[] => {
      const deletable = DELETABLE[entity.kind];
      const items: MenuItem[] = deletable
        ? [
            {
              label: deletable.action,
              hint: editing ? "DEL" : "ASKS TO SWITCH EDITING ON",
              tone: "danger",
              onSelect: () => requestDelete(entity),
            },
          ]
        : [];
      items.push({ label: "SHOW IN MAP", onSelect: () => showInMap(entity) });
      return items;
    },
    // `requestDelete` only reads `editing`, which is listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editing, showInMap],
  );

  const tools = inventory?.providers.map((report) => report.info.id).join(",") || "all";
  const mapFocus = view.type === "map" && view.focus !== null ? inventory?.entities.find((entity) => entity.id === view.focus) : undefined;
  const command =
    view.type === "overview"
      ? `AGENTROPY.SCAN --tool=${tools} --view=overview`
      : view.type === "trash"
        ? "AGENTROPY.TRASH --list"
        : view.type === "map"
          ? `AGENTROPY.MAP --tool=${tools} ${mapFocus ? `--around="${mapFocus.name}"` : "--root=machine"}`
          : `AGENTROPY.LIST --tool=${tools} --kind=${view.kind}${filter.trim() ? ` --filter="${filter.trim()}"` : ""}`;
  const hints: KeyHint[] = view.type === "map" ? MAP_HINTS : canDeleteHere ? [...BASE_HINTS, ["DEL", "DELETE"]] : BASE_HINTS;

  return (
    <div className="flex h-full flex-col bg-bg text-fg">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-1 focus:left-1 focus:z-10 focus:bg-fg focus:px-2 focus:text-bg"
      >
        Skip to content
      </a>
      <PromptHeader command={command} editing={editing} onToggleEditing={toggleEditing}>
        <ThemeSwitch theme={theme} onTheme={setTheme} crt={crt} onCrt={setCrt} />
      </PromptHeader>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <Sidebar inventory={inventory} trashCount={trash.length} view={view} onView={openView} />
        <main id="main" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col outline-none">
          {notice && (
            <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-3 py-1.5 text-sm">
              <p role="status" className="min-w-0 flex-1">
                <span className={NOTICE_MARK[notice.tone].colour}>{NOTICE_MARK[notice.tone].mark}</span> {notice.text}
              </p>
              {notice.trash && view.type !== "trash" && (
                <button type="button" className="shrink-0 px-1 hover:bg-raised" onClick={() => openView({ type: "trash" })}>
                  [OPEN TRASH]
                </button>
              )}
              <button type="button" className="shrink-0 px-1 hover:bg-raised" onClick={() => setNotice(null)}>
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
            <Overview inventory={inventory} onOpenKind={(kind) => openView({ type: "kind", kind })} />
          ) : view.type === "trash" ? (
            <TrashView entries={trash} onRestore={(entry) => void restore(entry)} onDeleteForever={requestDeleteForever} />
          ) : view.type === "map" ? (
            <MapView
              inventory={inventory}
              focusId={view.focus}
              onFocus={(focus) => setView({ type: "map", focus })}
              onShowInList={showInList}
              onOpenList={(kind) => openView({ type: "kind", kind })}
            />
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 xl:flex-row">
              <Panel title={KIND_LABEL[view.kind]} className="min-h-0 flex-[3]">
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
                className="min-h-0 flex-[2] xl:max-w-[34rem]"
                actions={
                  selected ? (
                    <>
                      <ActionButton onClick={() => showInMap(selected)}>SHOW IN MAP</ActionButton>
                      {selectedDelete && (
                        <>
                          <ActionButton tone="danger" onClick={() => requestDelete(selected)}>
                            {selectedDelete.action}
                          </ActionButton>
                          <span className="font-sans text-xs text-dim">{selectedDelete.explain}</span>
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

      {prompt?.type === "enable-editing" && (
        <ConfirmDialog
          title="Switch editing on"
          confirmLabel="SWITCH EDITING ON"
          onClose={() => setPrompt(null)}
          onConfirm={async () => {
            await switchEditing(true);
            setPrompt(prompt.then ? { type: "delete", entity: prompt.then } : null);
          }}
        >
          <p>agentropy is read-only. With editing on, it can:</p>
          <ul className="list-disc pl-6">
            <li>move a session, a skill or a memory file to its trash;</li>
            <li>ask Claude Code to remove a project's records or an MCP server, after keeping a copy in its trash;</li>
            <li>restore or remove what is in the trash.</li>
          </ul>
          <p>Every action still shows what it will do and asks first. Editing switches off again when you close agentropy.</p>
        </ConfirmDialog>
      )}

      {prompt?.type === "delete" && (
        <DeleteDialog entity={prompt.entity} onClose={() => setPrompt(null)} onDone={(entity, receipt) => void afterDelete(entity, receipt)} />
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
