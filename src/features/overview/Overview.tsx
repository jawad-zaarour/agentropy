import { useState } from "react";
import { ActionButton } from "../../components/ui/Dialog";
import { Panel } from "../../components/ui/Panel";
import { LevelTag } from "../../components/ui/Tag";
import { type Inventory, type Kind, openDiskFolder } from "../../lib/api";
import { formatBytes, formatCount, KIND_LABEL, KIND_ORDER, padCount, surfaceLabel } from "../../lib/format";

const BAR_WIDTH = 24;
const DISK_ROWS = 12;

interface OverviewProps {
  inventory: Inventory;
  duplicateCount: number;
  onOpenKind: (kind: Kind) => void;
  onOpenDuplicates: () => void;
  onOpenCatalog: () => void;
  onCreateSkill: () => void;
  onCreateMcp: () => void;
  onCreateAgent: () => void;
  onCreateHook: () => void;
  onCreateRule: () => void;
}

/** A count shown like an instrument display: dim leading zeros, bright digits. */
function Readout({ label, value, onClick }: { label: string; value: number; onClick: () => void }) {
  const { zeros, digits } = padCount(value, 4);
  return (
    <button type="button" onClick={onClick} className="border border-line px-3 py-2 text-left hover:bg-raised">
      <span className="block text-xs tracking-widest text-dim">{label}</span>
      <span className="block text-3xl leading-tight font-semibold">
        <span aria-hidden="true" className="text-line">
          {zeros}
        </span>
        {digits}
      </span>
      <span className="sr-only">items. Open the list.</span>
    </button>
  );
}

/** A plotter-style bar made of block characters. Decorative: the size is beside it. */
function Bar({ share }: { share: number }) {
  const filled = Math.max(share > 0 ? 1 : 0, Math.round(share * BAR_WIDTH));
  return (
    <span aria-hidden="true" className="whitespace-nowrap">
      {"█".repeat(filled)}
      <span className="text-line">{"░".repeat(BAR_WIDTH - filled)}</span>
    </span>
  );
}

export function Overview({
  inventory,
  duplicateCount,
  onOpenKind,
  onOpenDuplicates,
  onOpenCatalog,
  onCreateSkill,
  onCreateMcp,
  onCreateAgent,
  onCreateHook,
  onCreateRule,
}: OverviewProps) {
  const [showAllDisk, setShowAllDisk] = useState(false);

  const surfaces = inventory.providers.flatMap((report) => report.detection.surfaces);
  const largest = inventory.disk.reduce((max, entry) => Math.max(max, entry.bytes), 0);
  const diskRows = showAllDisk ? inventory.disk : inventory.disk.slice(0, DISK_ROWS);
  const totals = surfaces
    .map((surface) => ({
      surface: surface.surface,
      bytes: inventory.disk.filter((entry) => entry.surface === surface.surface).reduce((sum, entry) => sum + entry.bytes, 0),
    }))
    .filter((total) => total.bytes > 0);

  return (
    <div className="grid min-h-0 flex-1 auto-rows-min gap-3 overflow-auto p-3 xl:grid-cols-2">
      <Panel title="Quick Actions" className="xl:col-span-2">
        <div className="flex flex-wrap items-center gap-2 p-3">
          <ActionButton onClick={onOpenCatalog}>SEARCH &amp; INSTALL (WEB / GITHUB)</ActionButton>
          <ActionButton onClick={onCreateSkill}>+ NEW SKILL</ActionButton>
          <ActionButton onClick={onCreateAgent}>+ NEW AGENT</ActionButton>
          <ActionButton onClick={onCreateHook}>+ NEW HOOK</ActionButton>
          <ActionButton onClick={onCreateMcp}>+ NEW MCP SERVER</ActionButton>
          <ActionButton onClick={onCreateRule}>+ ADD PROJECT RULE / CLAUDE.MD</ActionButton>
          <ActionButton onClick={onOpenDuplicates}>
            {duplicateCount > 0 ? `REVIEW ${duplicateCount} DUPLICATE SKILL(S)` : "CHECK DUPLICATE SKILLS"}
          </ActionButton>
        </div>
      </Panel>

      <Panel title="Inventory" className="xl:col-span-2">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2 p-3">
          {KIND_ORDER.map((kind) => (
            <Readout
              key={kind}
              label={KIND_LABEL[kind]}
              value={inventory.counts.find((entry) => entry.kind === kind)?.count ?? 0}
              onClick={() => onOpenKind(kind)}
            />
          ))}
        </div>
      </Panel>

      <Panel title="Tools found">
        <ul className="space-y-3 p-3">
          {surfaces.map((surface) => (
            <li key={surface.surface}>
              <p className="font-semibold">
                {surface.installed ? <span>[OK]</span> : <span className="text-dim">[--]</span>} {surfaceLabel(surface.surface)}
                {!surface.installed && <span className="font-normal text-dim"> NOT FOUND</span>}
              </p>
              {surface.roots.map((root) => (
                <p key={root} className="pl-5 text-xs break-all text-dim">
                  {root}
                </p>
              ))}
              {surface.notes.map((note) => (
                <p key={note} className="pl-5 font-sans text-xs text-dim">
                  {note}
                </p>
              ))}
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title="Diagnostics">
        {inventory.diagnostics.length === 0 ? (
          <p className="p-3">
            [OK] <span className="text-dim">NOTHING TO REPORT. EVERY FILE WAS UNDERSTOOD.</span>
          </p>
        ) : (
          <ul className="space-y-2 p-3">
            {inventory.diagnostics.map((diagnostic, index) => (
              <li key={index} className="flex gap-2">
                <LevelTag level={diagnostic.level} />
                <span className="min-w-0 font-sans text-sm">{diagnostic.message}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel
        title="Disk usage"
        className="xl:col-span-2"
        aside={
          inventory.disk.length > DISK_ROWS ? (
            <button
              type="button"
              className="shrink-0 px-1 text-xs text-fg hover:bg-raised"
              aria-expanded={showAllDisk}
              onClick={() => setShowAllDisk((value) => !value)}
            >
              {showAllDisk ? "[SHOW TOP]" : `[SHOW ALL ${inventory.disk.length}]`}
            </button>
          ) : undefined
        }
      >
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs text-dim">
              <th scope="col" className="px-3 py-1 font-normal">
                TOOL
              </th>
              <th scope="col" className="px-3 py-1 font-normal">
                FOLDER
              </th>
              <th scope="col" className="px-3 py-1 text-right font-normal">
                SIZE
              </th>
              <th scope="col" className="hidden px-3 py-1 text-right font-normal sm:table-cell">
                FILES
              </th>
              <th scope="col" className="hidden px-3 py-1 font-normal lg:table-cell">
                <span className="sr-only">Share of the largest folder</span>
              </th>
              <th scope="col" className="px-3 py-1 text-right font-normal">
                EXPLORER
              </th>
            </tr>
          </thead>
          <tbody>
            {diskRows.map((entry) => (
              <tr key={`${entry.surface}|${entry.path}|${entry.label}`} className="hover:bg-raised">
                <td className="px-3 py-0.5 whitespace-nowrap text-dim">{surfaceLabel(entry.surface)}</td>
                <td className="px-3 py-0.5 break-all" title={entry.path}>
                  {entry.label}
                </td>
                <td className="px-3 py-0.5 text-right whitespace-nowrap">{formatBytes(entry.bytes)}</td>
                <td className="hidden px-3 py-0.5 text-right whitespace-nowrap text-dim sm:table-cell">
                  {formatCount(entry.files)}
                </td>
                <td className="hidden px-3 py-0.5 lg:table-cell">
                  <Bar share={largest > 0 ? entry.bytes / largest : 0} />
                </td>
                <td className="px-3 py-0.5 text-right whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => {
                      void openDiskFolder(entry.path).catch(() => {});
                    }}
                    title={`Open ${entry.path} in Explorer`}
                    className="border border-line px-1.5 py-0 text-[11px] text-dim hover:bg-bg hover:text-fg"
                  >
                    OPEN
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            {totals.map((total) => (
              <tr key={total.surface} className="border-t border-line font-semibold">
                <th scope="row" colSpan={2} className="px-3 py-1 text-left">
                  {surfaceLabel(total.surface)} TOTAL
                </th>
                <td className="px-3 py-1 text-right whitespace-nowrap">{formatBytes(total.bytes)}</td>
                <td className="hidden sm:table-cell" />
                <td className="hidden lg:table-cell" />
                <td />
              </tr>
            ))}
          </tfoot>
        </table>
      </Panel>
    </div>
  );
}
