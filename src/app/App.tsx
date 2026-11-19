import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Panel } from "../components/ui/Panel";
import { PromptHeader } from "../components/ui/PromptHeader";
import { type ScanState, StatusLine } from "../components/ui/StatusLine";
import { ThemeSwitch } from "../components/ui/ThemeSwitch";
import { DetailPane } from "../features/inventory/DetailPane";
import { EntityTable } from "../features/inventory/EntityTable";
import { Overview } from "../features/overview/Overview";
import { errorText, type Inventory, scan } from "../lib/api";
import { KIND_LABEL } from "../lib/format";
import { applyCrt, applyTheme, loadCrt, loadTheme, saveCrt, saveTheme, type ThemeName } from "../theme/tokens";
import { Sidebar, type View } from "./Sidebar";

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}

export default function App() {
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [scanState, setScanState] = useState<ScanState>({ phase: "scanning" });
  const [view, setView] = useState<View>({ type: "overview" });
  const [filter, setFilter] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [theme, setTheme] = useState<ThemeName>(loadTheme);
  const [crt, setCrt] = useState<boolean>(loadCrt);
  const filterRef = useRef<HTMLInputElement>(null);
  const scanInFlight = useRef(false);

  const rescan = useCallback(async () => {
    if (scanInFlight.current) {
      return;
    }
    scanInFlight.current = true;
    setScanState({ phase: "scanning" });
    try {
      const result = await scan();
      setInventory(result);
      setScanState({
        phase: "done",
        items: result.entities.length,
        bytes: result.disk.reduce((sum, entry) => sum + entry.bytes, 0),
        ms: result.durationMs,
      });
    } catch (error) {
      setScanState({ phase: "error", message: errorText(error) });
    } finally {
      scanInFlight.current = false;
    }
  }, []);

  useEffect(() => {
    void rescan();
  }, [rescan]);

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

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "F5") {
        // The webview would otherwise reload the page.
        event.preventDefault();
        void rescan();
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
  }, [rescan, filter]);

  const projectNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const entity of inventory?.entities ?? []) {
      if (entity.kind === "project" && entity.project) {
        names.set(entity.project, entity.name);
      }
    }
    return names;
  }, [inventory]);

  const kindEntities = useMemo(
    () => (view.type === "kind" ? (inventory?.entities ?? []).filter((entity) => entity.kind === view.kind) : []),
    [inventory, view],
  );
  const selected = kindEntities.find((entity) => entity.id === selectedId) ?? null;

  const tools = inventory?.providers.map((report) => report.info.id).join(",") || "all";
  const command =
    view.type === "overview"
      ? `AGENTROPY.SCAN --tool=${tools} --view=overview`
      : `AGENTROPY.LIST --tool=${tools} --kind=${view.kind}${filter.trim() ? ` --filter="${filter.trim()}"` : ""}`;

  return (
    <div className="flex h-full flex-col bg-bg text-fg">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-1 focus:left-1 focus:z-10 focus:bg-fg focus:px-2 focus:text-bg"
      >
        Skip to content
      </a>
      <PromptHeader command={command} readOnly={inventory?.readOnly ?? true}>
        <ThemeSwitch theme={theme} onTheme={setTheme} crt={crt} onCrt={setCrt} />
      </PromptHeader>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <Sidebar inventory={inventory} view={view} onView={openView} />
        <main id="main" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col outline-none">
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
                />
              </Panel>
              <DetailPane
                entity={selected}
                projectName={selected?.project ? (projectNames.get(selected.project) ?? null) : null}
                className="min-h-0 flex-[2] xl:max-w-[34rem]"
              />
            </div>
          )}
        </main>
      </div>

      <StatusLine state={scanState} />
    </div>
  );
}
