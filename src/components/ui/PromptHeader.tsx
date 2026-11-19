import type { ReactNode } from "react";

interface PromptHeaderProps {
  /** The current view written as a command, e.g. `AGENTROPY.LIST --kind=skills`. */
  command: string;
  readOnly: boolean;
  children?: ReactNode;
}

/** The top bar: a command prompt that mirrors where you are. */
export function PromptHeader({ command, readOnly, children }: PromptHeaderProps) {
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
      {readOnly && (
        <p className="shrink-0 text-xs text-accent" title="agentropy cannot change any file in this version.">
          [READ-ONLY]
          <span className="sr-only">: agentropy cannot change any file in this version.</span>
        </p>
      )}
      {children}
    </header>
  );
}
