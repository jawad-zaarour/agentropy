import type { ReactNode } from "react";

interface PromptHeaderProps {
  /** The current view written as a command, e.g. `AGENTROPY.LIST --kind=skill`. */
  command: string;
  /** True while agentropy can change things. It is off at every start. */
  editing: boolean;
  onToggleEditing: () => void;
  onOpenPalette?: () => void;
  children?: ReactNode;
}

/** The top bar: a command prompt breadcrumb, command palette trigger, editing lock, and theme switcher. */
export function PromptHeader({ command, editing, onToggleEditing, onOpenPalette, children }: PromptHeaderProps) {
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-bg px-3 py-2">
      <h1 className="sr-only">agentropy</h1>
      <p className="min-w-0 flex-1 truncate font-semibold">
        <span aria-hidden="true" className="text-accent">
          &gt;{" "}
        </span>
        {command}
        <span aria-hidden="true" className="cursor" />
      </p>
      {onOpenPalette && (
        <button
          type="button"
          onClick={onOpenPalette}
          title="Open command palette (Ctrl+K)"
          className="shrink-0 border border-line px-2 py-0.5 text-xs text-dim hover:bg-raised hover:text-fg"
        >
          <span className="text-fg">^K</span> COMMANDS
        </button>
      )}
      <button
        type="button"
        onClick={onToggleEditing}
        aria-pressed={editing}
        title={
          editing
            ? "agentropy can create, edit, and move items to trash after confirmation. Click to lock read-only."
            : "agentropy is read-only. Click to enable editing."
        }
        className={`shrink-0 border px-2 py-0.5 text-xs font-semibold ${
          editing
            ? "border-danger text-danger hover:bg-danger hover:text-bg"
            : "border-accent text-accent hover:bg-accent hover:text-bg"
        }`}
      >
        {editing ? "[EDITING ON]" : "[READ-ONLY]"}
        <span className="sr-only">{editing ? ". Switch editing off." : ". Switch editing on."}</span>
      </button>
      {children}
    </header>
  );
}
