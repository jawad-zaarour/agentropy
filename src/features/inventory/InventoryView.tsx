import { Compass, CopyCheck, Plus } from "lucide-react";
import { type RefObject, useMemo, useState } from "react";
import { useWorkbench } from "../../app/workbench";
import { Button } from "../../components/ui/Button";
import { Card, EmptyState } from "../../components/ui/Card";
import type { Entity, Inventory, Kind } from "../../lib/api";
import { KIND_LABEL, KIND_ONE } from "../../lib/format";
import { isCreateKind, KIND_META } from "../../lib/kinds";
import { type Overrides, overrideNotes } from "../../lib/precedence";
import { USAGE_KINDS, type Usage } from "../../lib/usage";
import { useDraftIds } from "../editors/drafts";
import { DetailPane } from "./DetailPane";
import { EntityTable } from "./EntityTable";
import { entityActions, removalBlocked } from "./entityActions";
import type { Grouper } from "./grouping";

interface InventoryViewProps {
  inventory: Inventory;
  kind: Kind;
  selectedId: string | null;
  /** Only items of this project are listed. */
  projectKey: string | null;
  onSelect: (id: string) => void;
  onClearProject: () => void;
  /** The order the list opens in, from the address. */
  initialSort: string | null;
  /** A ready-made narrowing from the address, such as `unused`. */
  show: string | null;
  onShow: (show: string | null) => void;
  /** The skills that exist more than once. */
  duplicateIds: ReadonlySet<string>;
  /** Which items are used instead of which others of the same name. */
  overrides: Overrides;
  projectNames: Map<string, string>;
  usage: Map<string, Usage>;
  grouper: Grouper;
  duplicateCount: number;
  filterRef: RefObject<HTMLInputElement | null>;
  reloadToken: number;
}

/** The list of one kind of item beside the detail of the selected one. */
export function InventoryView({
  inventory,
  kind,
  selectedId,
  projectKey,
  onSelect,
  onClearProject,
  initialSort,
  show,
  onShow,
  duplicateIds,
  overrides,
  projectNames,
  usage,
  grouper,
  duplicateCount,
  filterRef,
  reloadToken,
}: InventoryViewProps) {
  const bench = useWorkbench();
  const meta = KIND_META[kind];
  const entities = useMemo(() => inventory.entities.filter((entity) => entity.kind === kind), [inventory, kind]);
  const selected = entities.find((entity) => entity.id === selectedId) ?? null;
  // Items whose text was edited and not saved yet are marked in the list.
  const drafts = useDraftIds();
  const draftIds = useMemo(() => new Set(drafts), [drafts]);
  const overriddenIds = useMemo(() => new Set(overrides.byLoser.keys()), [overrides]);
  const byId = useMemo(() => new Map(inventory.entities.map((entity) => [entity.id, entity])), [inventory]);
  // Where the selected item is ignored in favour of another of its name, and what it is used instead of.
  const notices = selected
    ? overrideNotes(selected, overrides, inventory.entities, (key) => projectNames.get(key) ?? key).map((note) => {
        const other = byId.get(note.otherId);
        return { text: note.text, action: other ? { label: `Open the ${KIND_ONE[other.kind]}`, onSelect: () => bench.showInList(other) } : undefined };
      })
    : [];
  const blocked = selected && meta.remove ? removalBlocked(selected, bench.tools) : null;
  // A conversation needs room: a session's detail gets half the window, and all of it when asked.
  const [wideAsked, setWideAsked] = useState(false);
  const roomy = kind === "session";
  const wide = wideAsked && roomy && selected !== null;
  const target = projectKey === null ? undefined : { scope: "project" as const, project: projectKey };

  const createButtons = (
    <>
      {meta.catalog && (
        <Button size="sm" icon={Compass} onClick={() => bench.discover(meta.catalog!, target)}>
          Browse catalog
        </Button>
      )}
      {isCreateKind(kind) && (
        <Button size="sm" variant="primary" icon={Plus} onClick={() => bench.create(kind, target)}>
          {meta.create}
        </Button>
      )}
    </>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 p-4 lg:flex-row">
      <Card
        title={KIND_LABEL[kind]}
        icon={meta.icon}
        className={`min-h-0 ${roomy ? "flex-1" : "flex-[3]"} ${wide ? "hidden" : ""}`}
        aside={
          <>
            {kind === "skill" && duplicateCount > 0 && (
              <Button size="sm" icon={CopyCheck} onClick={() => bench.navigate({ type: "duplicates" })}>
                {duplicateCount} duplicated
              </Button>
            )}
            {createButtons}
          </>
        }
      >
        <EntityTable
          // A new list starts with its own filter, sort and scroll position.
          key={`${kind}|${initialSort ?? ""}`}
          initialSort={initialSort}
          kind={kind}
          entities={entities}
          selectedId={selectedId}
          onSelect={onSelect}
          filterRef={filterRef}
          projectNames={projectNames}
          usage={usage}
          rowActions={(entity: Entity) => entityActions(entity, bench, { place: "list" })}
          onDeleteKey={meta.remove ? bench.remove : undefined}
          grouper={kind === "plugin" ? undefined : grouper}
          projectFilter={projectKey === null ? null : { key: projectKey, name: projectNames.get(projectKey) ?? projectKey }}
          onClearProject={onClearProject}
          show={show}
          onShow={onShow}
          duplicateIds={duplicateIds}
          overriddenIds={overriddenIds}
          neverUsedIds={overrides.never}
          draftIds={draftIds}
          nowMs={inventory.scannedAtMs}
          onDeleteMany={meta.remove ? bench.removeMany : undefined}
          empty={
            <EmptyState icon={meta.icon} title={`No ${KIND_LABEL[kind].toLowerCase()} found`} action={<div className="flex gap-2">{createButtons}</div>}>
              {meta.help}
            </EmptyState>
          }
        />
      </Card>

      <DetailPane
        entity={selected}
        projectName={selected?.project ? (projectNames.get(selected.project) ?? null) : null}
        className={roomy ? `min-h-0 flex-1 ${wide ? "" : "lg:max-w-[52rem]"}` : "min-h-0 flex-[2] lg:max-w-[38rem]"}
        wide={wide}
        onToggleWide={roomy ? () => setWideAsked((before) => !before) : undefined}
        reloadToken={reloadToken}
        onSaveMarkdown={bench.saveMarkdown}
        actions={selected ? entityActions(selected, bench, { place: "list" }) : []}
        notices={notices}
        note={blocked ? `${meta.help} It cannot be removed here: ${blocked.toLowerCase()}.` : undefined}
        usage={selected && USAGE_KINDS.has(selected.kind) ? (usage.get(selected.id) ?? null) : undefined}
      />
    </div>
  );
}
