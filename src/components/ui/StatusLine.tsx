import { formatBytes, formatCount } from "../../lib/format";

export type ScanState =
  | { phase: "scanning" }
  | { phase: "done"; items: number; bytes: number; ms: number }
  | { phase: "error"; message: string };

export type KeyHint = [key: string, action: string];

export const BASE_HINTS: KeyHint[] = [
  ["F5", "RESCAN"],
  ["/", "FILTER"],
  ["↑↓", "MOVE"],
  ["ESC", "CLEAR"],
];

/** The bottom bar: scan status on the left, keyboard hints on the right. */
export function StatusLine({ state, hints = BASE_HINTS }: { state: ScanState; hints?: KeyHint[] }) {
  return (
    <footer className="crt-chrome flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-1 border-t border-line px-3 py-1 text-xs">
      {/* A live region: screen readers announce each new status. */}
      <p role="status" className="min-w-0 truncate">
        {state.phase === "scanning" && (
          <>
            <span className="text-accent">[..]</span> SCANNING
          </>
        )}
        {state.phase === "done" && (
          <>
            <span>[OK]</span> SCAN COMPLETE{"  "}
            <span className="text-dim">
              {formatCount(state.items)} ITEMS{"  "}
              {formatBytes(state.bytes)} ON DISK{"  "}
              {formatCount(state.ms)} MS
            </span>
          </>
        )}
        {state.phase === "error" && (
          <>
            <span className="text-danger">[ERR]</span> {state.message}
          </>
        )}
      </p>
      <ul aria-label="Keyboard shortcuts" className="flex shrink-0 flex-wrap gap-x-4 text-dim">
        {hints.map(([key, action]) => (
          <li key={key}>
            <kbd className="font-mono font-semibold text-fg">{key}</kbd> {action}
          </li>
        ))}
      </ul>
    </footer>
  );
}
