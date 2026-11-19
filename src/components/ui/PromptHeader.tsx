import type { ReactNode } from "react";

interface PromptHeaderProps {
  /** The current view written as a command, e.g. `AGENTROPY.LIST --kind=skill`. */
  command: string;
  /** True while agentropy can change things. It is off at every start. */
  editing: boolean;
  onToggleEditing: () => void;
  children?: ReactNode;
}

/** The top bar: a command prompt that mirrors where you are. */
export function PromptHeader({ command, editing, onToggleEditing, children }: PromptHeaderProps) {
  return (
    <header className="crt-chrome flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1 border-b border-line px-3 py-2">
      <h1 className="sr-only">agentropy</h1>
      <p className="glow min-w-0 flex-1 truncate font-semibold">
        <span aria-hidden="true" className="text-accent">
          &gt;{" "}
        </span>
        {command}
        <span aria-hidden="true" className="cursor" />
      </p>
      {/* The words carry the state; colour only reinforces it. */}
      <button
        type="button"
        onClick={onToggleEditing}
        aria-pressed={editing}
        title={
          editing
            ? "agentropy can delete project records after you confirm each action. Click to switch editing off."
            : "agentropy cannot change anything. Click to switch editing on."
        }
        className={`shrink-0 px-1 text-xs font-semibold hover:bg-raised ${editing ? "text-danger" : "text-accent"}`}
      >
        {editing ? "[EDITING ON]" : "[READ-ONLY]"}
        <span className="sr-only">{editing ? ". Switch editing off." : ". Switch editing on."}</span>
      </button>
      {children}
    </header>
  );
}
