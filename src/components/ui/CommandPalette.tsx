import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { Dialog } from "./Dialog";

export interface PaletteAction {
  id: string;
  group: string;
  label: string;
  detail?: string;
  shortcut?: string;
  run: () => void;
}

interface CommandPaletteProps {
  actions: PaletteAction[];
  onClose: () => void;
}

/**
 * Keyboard-first command palette (`Ctrl+K`) following developer-tool UX best
 * practices: jump to any view, project, or creation workflow without touching the mouse.
 */
export function CommandPalette({ actions, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) {
      return actions;
    }
    return actions.filter((action) =>
      `${action.group} ${action.label} ${action.detail ?? ""}`.toLowerCase().includes(needle),
    );
  }, [actions, query]);

  const clampedIndex = filtered.length === 0 ? -1 : Math.min(activeIndex, filtered.length - 1);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (filtered.length > 0) {
        setActiveIndex((i) => (i + 1) % filtered.length);
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (filtered.length > 0) {
        setActiveIndex((i) => (i - 1 + filtered.length) % filtered.length);
      }
    } else if (event.key === "Enter" && clampedIndex >= 0) {
      event.preventDefault();
      const chosen = filtered[clampedIndex];
      onClose();
      chosen.run();
    }
  }

  return (
    <Dialog title="Command Palette" onClose={onClose}>
      <div onKeyDown={onKeyDown} className="flex flex-col gap-3">
        <label className="flex items-center gap-2 border border-line bg-raised px-2 py-1.5 text-sm">
          <span className="text-accent" aria-hidden="true">
            &gt;
          </span>
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Type a command, view, or project name..."
            spellCheck={false}
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent text-fg placeholder:text-dim focus:outline-none"
          />
          <span className="text-xs text-dim">ESC</span>
        </label>

        <ul role="listbox" aria-label="Commands" className="max-h-80 overflow-auto border border-line divide-y divide-line">
          {filtered.length === 0 ? (
            <li className="p-3 text-sm text-dim">[--] NO MATCHING COMMANDS.</li>
          ) : (
            filtered.map((action, index) => {
              const selected = index === clampedIndex;
              return (
                <li key={action.id} role="option" aria-selected={selected}>
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => {
                      onClose();
                      action.run();
                    }}
                    className={`flex w-full items-center gap-3 px-3 py-1.5 text-left text-sm ${
                      selected ? "bg-fg text-bg font-semibold" : "hover:bg-raised"
                    }`}
                  >
                    <span className={`w-20 shrink-0 text-xs ${selected ? "text-bg" : "text-dim"}`}>
                      [{action.group}]
                    </span>
                    <span className="min-w-0 flex-1 truncate">{action.label}</span>
                    {action.detail && (
                      <span className={`hidden max-w-48 truncate text-xs sm:inline ${selected ? "text-bg" : "text-dim"}`}>
                        {action.detail}
                      </span>
                    )}
                    {action.shortcut && (
                      <kbd className={`shrink-0 text-xs ${selected ? "text-bg" : "text-accent"}`}>
                        {action.shortcut}
                      </kbd>
                    )}
                  </button>
                </li>
              );
            })
          )}
        </ul>
      </div>
    </Dialog>
  );
}
