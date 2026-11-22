import { ArchiveRestore, Trash2 } from "lucide-react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card, EmptyState, TickBar } from "../../components/ui/Card";
import type { TrashEntry } from "../../lib/api";
import { formatBytes, formatTime, plural } from "../../lib/format";

const DAY_MS = 86_400_000;
const KEPT_DAYS = 30;

interface TrashViewProps {
  entries: TrashEntry[];
  onRestore: (entry: TrashEntry) => void;
  onDeleteForever: (entry: TrashEntry) => void;
}

/** Whole days until an entry is removed for good. Never below zero. */
export function daysLeft(entry: TrashEntry, now: number = Date.now()): number {
  return Math.max(0, Math.ceil((entry.expiresMs - now) / DAY_MS));
}

/** Copies kept by earlier changes. Each can be put back or removed for good. */
export function TrashView({ entries, onRestore, onDeleteForever }: TrashViewProps) {
  const total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="mx-auto flex max-w-[72rem] flex-col gap-4 p-4">
        <Card
          title="Trash"
          icon={Trash2}
          description={entries.length === 0 ? "Copies kept by earlier changes" : `${plural(entries.length, "entry", "entries")} · ${formatBytes(total)}`}
        >
          {entries.length === 0 ? (
            <EmptyState icon={Trash2} title="The trash is empty">
              When you delete or replace something, a copy is kept here for {KEPT_DAYS} days, so it can be put back.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-line">
              {entries.map((entry) => {
                const left = daysLeft(entry);
                return (
                  <li key={entry.id} className="flex flex-wrap items-start gap-x-6 gap-y-3 p-4">
                    <div className="min-w-0 flex-1 basis-80">
                      <h3 className="flex flex-wrap items-center gap-2 text-[13px] font-semibold break-words">
                        {entry.summary}
                        {!entry.completed && <Badge tone="warn">The change did not finish</Badge>}
                      </h3>
                      <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-dim">
                        <span>Kept {formatTime(entry.createdMs)}</span>
                        <span>
                          {formatBytes(entry.bytes)} in {plural(entry.files, "file")}
                        </span>
                      </p>
                      <ul className="mt-2 space-y-0.5 text-xs break-all text-dim">
                        {entry.items.map((item) => (
                          <li key={item.stored}>
                            {item.original}
                            {/* A kept definition goes back through the tool, not by copying a file. */}
                            {item.undo && <span className="block">Restoring asks Claude Code to add it again.</span>}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div className="w-40 shrink-0">
                      <p className={`mb-1 text-xs ${left <= 3 ? "font-medium text-warn" : "text-dim"}`}>
                        {left <= 1 ? "Removed for good today" : `${left} days left`}
                      </p>
                      <TickBar value={left / KEPT_DAYS} colour={left <= 3 ? "var(--warn)" : undefined} />
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <Button size="sm" icon={ArchiveRestore} onClick={() => onRestore(entry)}>
                        Restore
                      </Button>
                      <Button size="sm" variant="danger" icon={Trash2} onClick={() => onDeleteForever(entry)}>
                        Delete for good
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
