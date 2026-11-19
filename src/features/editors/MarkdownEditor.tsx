import { type KeyboardEvent, useEffect, useState } from "react";
import { ActionButton } from "../../components/ui/Dialog";
import { countLines } from "./frontmatter";

interface MarkdownEditorProps {
  initialText: string;
  /** Warn when exceeding Claude Code's 200-line recommendation for rules / CLAUDE.md. */
  showLineBudget?: boolean;
  saving?: boolean;
  onSave: (nextText: string) => void;
}

/**
 * Monospace Markdown editor with Tab indentation, dirty indicator, line count,
 * revert, and direct Save (which keeps a 30-day backup in Trash).
 */
export function MarkdownEditor({ initialText, showLineBudget = false, saving = false, onSave }: MarkdownEditorProps) {
  const [draft, setDraft] = useState(initialText);

  useEffect(() => {
    setDraft(initialText);
  }, [initialText]);

  const dirty = draft !== initialText;
  const lines = countLines(draft);
  const overBudget = showLineBudget && lines > 200;

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Tab") {
      event.preventDefault();
      const target = event.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const next = `${draft.slice(0, start)}  ${draft.slice(end)}`;
      setDraft(next);
      window.requestAnimationFrame(() => {
        target.selectionStart = start + 2;
        target.selectionEnd = start + 2;
      });
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (dirty && !saving) {
        onSave(draft);
      }
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className={overBudget ? "text-accent font-semibold" : "text-dim"}>
          {lines} LINES{showLineBudget ? " (RECOMMENDED < 200)" : ""}
          {dirty && <span className="ml-2 text-accent">[UNSAVED CHANGES]</span>}
        </span>
        <div className="flex items-center gap-2">
          {dirty && (
            <button
              type="button"
              onClick={() => setDraft(initialText)}
              className="border border-line px-2 py-0.5 text-xs text-dim hover:bg-raised hover:text-fg"
            >
              REVERT
            </button>
          )}
          <ActionButton disabled={!dirty || saving} onClick={() => onSave(draft)}>
            {saving ? "SAVING…" : "SAVE (^S)"}
          </ActionButton>
        </div>
      </div>

      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        spellCheck={false}
        rows={18}
        aria-label="Markdown editor"
        className="w-full min-h-[20rem] resize-y border border-line bg-raised p-3 font-mono text-[13px] leading-relaxed text-fg focus:outline-2 focus:outline-accent"
      />
      <p className="text-xs text-dim">
        Saving creates an automatic 30-day backup in Trash and verifies the file was not modified externally.
      </p>
    </div>
  );
}
