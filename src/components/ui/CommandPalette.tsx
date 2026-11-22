import { CornerDownLeft, type LucideIcon, Search } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { Kbd } from "./Card";
import { Dialog } from "./Dialog";

export interface PaletteAction {
  id: string;
  /** Actions are listed under their group's heading. */
  group: string;
  label: string;
  icon?: LucideIcon;
  /** Quieter text at the right: a path, a count. */
  detail?: string;
  shortcut?: string;
  /**
   * Listed only once something is typed. For what there is a great deal of,
   * such as every item on the machine: found by name, not browsed.
   */
  searchOnly?: boolean;
  run: () => void;
}

/** How many results are listed at once. Typing more narrows the rest. */
export const MAX_RESULTS = 60;

interface CommandPaletteProps {
  actions: PaletteAction[];
  onClose: () => void;
}

/** Every word typed must appear somewhere in the action, in any order. */
export function matchesQuery(action: PaletteAction, query: string): boolean {
  const haystack = `${action.group} ${action.label} ${action.detail ?? ""}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}

/**
 * What the palette lists for a query: every match, in the order of the
 * actions, with the ones whose name starts with what was typed moved to the
 * front of their group. With nothing typed, the actions meant for browsing.
 * At most `limit` are returned, with how many matched in all.
 */
export function searchActions(actions: PaletteAction[], query: string, limit: number = MAX_RESULTS): { shown: PaletteAction[]; total: number } {
  const typed = query.trim().toLowerCase();
  if (typed === "") {
    const browsable = actions.filter((action) => !action.searchOnly);
    return { shown: browsable.slice(0, limit), total: browsable.length };
  }
  const matched = actions.filter((action) => matchesQuery(action, typed));
  // Groups keep the order in which they first appear; inside a group, a name
  // that starts with the query comes before one that merely contains it.
  const groups = new Map<string, { leading: PaletteAction[]; rest: PaletteAction[] }>();
  for (const action of matched) {
    let bucket = groups.get(action.group);
    if (!bucket) {
      bucket = { leading: [], rest: [] };
      groups.set(action.group, bucket);
    }
    (action.label.toLowerCase().startsWith(typed) ? bucket.leading : bucket.rest).push(action);
  }
  const ordered = [...groups.values()].flatMap((bucket) => [...bucket.leading, ...bucket.rest]);
  return { shown: ordered.slice(0, limit), total: ordered.length };
}

/**
 * The command palette (`Ctrl+K`): jump to any screen, project or creation
 * flow without touching the mouse.
 */
export function CommandPalette({ actions, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const { shown: filtered, total } = useMemo(() => searchActions(actions, query), [actions, query]);
  const clampedIndex = filtered.length === 0 ? -1 : Math.min(activeIndex, filtered.length - 1);

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [clampedIndex]);

  function choose(action: PaletteAction) {
    onClose();
    action.run();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (filtered.length === 0) {
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((clampedIndex + 1) % filtered.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((clampedIndex - 1 + filtered.length) % filtered.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(filtered[clampedIndex]);
    }
  }

  return (
    <Dialog title="Command palette" bare onClose={onClose}>
      <div onKeyDown={onKeyDown} className="flex min-h-0 flex-1 flex-col">
        <label className="flex shrink-0 items-center gap-2.5 border-b border-line px-4 py-3">
          <Search size={15} aria-hidden="true" className="shrink-0 text-dim" />
          <input
            ref={inputRef}
            // Not type="search": there Escape clears the text first, and the palette should close at once.
            type="text"
            role="searchbox"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            placeholder="Search items, screens, projects and actions"
            aria-label="Search items, screens, projects and actions"
            spellCheck={false}
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent text-sm text-fg placeholder:text-dim focus:outline-none"
          />
          <Kbd>Esc</Kbd>
        </label>

        <div ref={listRef} role="listbox" aria-label="Commands" className="min-h-0 flex-1 overflow-auto p-1.5">
          {filtered.length === 0 ? (
            <p className="px-3 py-6 text-center text-[13px] text-dim">Nothing matches “{query.trim()}”.</p>
          ) : (
            filtered.map((action, index) => {
              const selected = index === clampedIndex;
              const Icon = action.icon;
              const opensGroup = index === 0 || filtered[index - 1].group !== action.group;
              return (
                <div key={action.id}>
                  {opensGroup && (
                    <p aria-hidden="true" className="px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wider text-dim uppercase">
                      {action.group}
                    </p>
                  )}
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    tabIndex={-1}
                    onMouseMove={() => setActiveIndex(index)}
                    onClick={() => choose(action)}
                    className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] ${
                      selected ? "bg-primary text-on-primary" : ""
                    }`}
                  >
                    {Icon && <Icon size={14} aria-hidden="true" className="shrink-0 opacity-80" />}
                    <span className="min-w-0 flex-1 truncate">{action.label}</span>
                    {action.detail && <span className="hidden max-w-64 truncate text-xs opacity-70 sm:inline">{action.detail}</span>}
                    {action.shortcut && <Kbd onPrimary={selected}>{action.shortcut}</Kbd>}
                    {selected && <CornerDownLeft size={13} aria-hidden="true" className="shrink-0 opacity-70" />}
                  </button>
                </div>
              );
            })
          )}
          {total > filtered.length && (
            <p className="px-2.5 py-2 text-xs text-dim">
              {total - filtered.length} more match. Keep typing to narrow them down.
            </p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
