import { ActionButton } from "../../components/ui/Dialog";
import { Panel } from "../../components/ui/Panel";
import { Tag } from "../../components/ui/Tag";
import type { TrashEntry } from "../../lib/api";
import { formatBytes, formatCount, formatTime } from "../../lib/format";

const DAY_MS = 86_400_000;

interface TrashViewProps {
  entries: TrashEntry[];
  onRestore: (entry: TrashEntry) => void;
  onDeleteForever: (entry: TrashEntry) => void;
}

function daysLeft(entry: TrashEntry): string {
  const days = Math.ceil((entry.expiresMs - Date.now()) / DAY_MS);
  return days <= 1 ? "TODAY" : `${days} DAYS`;
}

/** Copies kept by earlier deletions. Each can be put back or removed for good. */
export function TrashView({ entries, onRestore, onDeleteForever }: TrashViewProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col p-3">
      <Panel title="Trash" className="min-h-0 flex-1">
        {entries.length === 0 ? (
          <p className="p-3 text-dim">
            [--] THE TRASH IS EMPTY. WHEN YOU DELETE SOMETHING, A COPY IS KEPT HERE FOR 30 DAYS.
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {entries.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-start gap-x-6 gap-y-2 p-3">
                <div className="min-w-0 flex-1 basis-80">
                  <h3 className="font-semibold break-words">{entry.summary}</h3>
                  <p className="mt-1 flex flex-wrap gap-x-4 text-xs text-dim">
                    <span>KEPT {formatTime(entry.createdMs)}</span>
                    <span>
                      {formatBytes(entry.bytes)} IN {formatCount(entry.files)} FILES
                    </span>
                    <span>REMOVED FOR GOOD IN {daysLeft(entry)}</span>
                    {!entry.completed && <Tag tone="accent">THE REMOVAL DID NOT FINISH</Tag>}
                  </p>
                  <ul className="mt-1 text-xs break-all text-dim">
                    {entry.items.map((item) => (
                      <li key={item.stored}>
                        {item.original}
                        {/* A kept definition goes back through the tool, not by copying a file. */}
                        {item.undo && <span className="block">RESTORE ASKS CLAUDE CODE TO ADD IT AGAIN.</span>}
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="flex shrink-0 gap-3">
                  <ActionButton onClick={() => onRestore(entry)}>RESTORE</ActionButton>
                  <ActionButton tone="danger" onClick={() => onDeleteForever(entry)}>
                    DELETE FOR GOOD
                  </ActionButton>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
