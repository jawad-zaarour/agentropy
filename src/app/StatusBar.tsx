import { Kbd } from "../components/ui/Card";
import { formatBytes, formatCount } from "../lib/format";
import { modKey } from "../lib/platform";
import type { ScanState } from "./hooks";

export type KeyHint = [key: string, action: string];

export const BASE_HINTS: KeyHint[] = [
  [`${modKey()} K`, "Commands"],
  ["F5", "Rescan"],
  ["/", "Filter"],
  ["↑↓", "Move"],
];

export const MAP_HINTS: KeyHint[] = [
  [`${modKey()} K`, "Commands"],
  ["←↑↓→", "Move"],
  ["Enter", "Open or close"],
  ["F", "Focus"],
  ["A", "Add"],
];

const DOT: Record<ScanState["phase"], string> = {
  scanning: "bg-accent animate-pulse",
  done: "bg-success",
  error: "bg-danger",
};

interface StatusBarProps {
  state: ScanState;
  hints?: KeyHint[];
  /** Files were changed outside the app since the last scan, and the lists do not show it yet. */
  changedOnDisk?: boolean;
  onRescan?: () => void;
}

/** The bottom bar: how the last scan went on the left, keyboard hints on the right. */
export function StatusBar({ state, hints = BASE_HINTS, changedOnDisk = false, onRescan }: StatusBarProps) {
  const stale = changedOnDisk && state.phase === "done";
  return (
    <footer className="flex h-7 shrink-0 items-center justify-between gap-x-6 border-t border-line bg-sidebar px-3 text-[11px] text-dim">
      <p role="status" className="flex min-w-0 items-center gap-2 truncate">
        <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${stale ? "bg-warn" : DOT[state.phase]}`} />
        {state.phase === "scanning" && "Scanning local files…"}
        {state.phase === "done" && !stale && (
          <span className="truncate">
            Scan complete · {formatCount(state.items)} items · {formatBytes(state.bytes)} on disk · {formatCount(state.ms)} ms
          </span>
        )}
        {stale && (
          <span className="flex min-w-0 items-center gap-2 text-warn">
            <span className="truncate">Files changed on disk since the last scan.</span>
            {onRescan && (
              <button type="button" onClick={onRescan} className="shrink-0 font-medium underline underline-offset-2">
                Rescan
              </button>
            )}
          </span>
        )}
        {state.phase === "error" && <span className="truncate text-danger">Scan failed: {state.message}</span>}
      </p>
      <ul aria-label="Keyboard shortcuts" className="hidden shrink-0 items-center gap-x-4 md:flex">
        {hints.map(([key, action]) => (
          <li key={key} className="flex items-center gap-1.5">
            <Kbd>{key}</Kbd>
            {action}
          </li>
        ))}
      </ul>
    </footer>
  );
}
