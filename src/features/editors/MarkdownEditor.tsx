import { RotateCcw, Save } from "lucide-react";
import { type KeyboardEvent, useLayoutEffect, useRef } from "react";
import { Button } from "../../components/ui/Button";
import { Textarea } from "../../components/ui/Field";
import { plural } from "../../lib/format";
import { modKey } from "../../lib/platform";
import { countLines } from "./frontmatter";

/** Claude Code's own guidance: instruction files work best under this many lines. */
export const LINE_BUDGET = 200;

interface MarkdownEditorProps {
  /** What the editor holds: the unsaved text, or the file's text when nothing was changed. */
  text: string;
  /** The file's text as it was loaded. */
  savedText: string;
  /** Every change. The owner keeps the text, so it outlives this editor. */
  onChange: (nextText: string) => void;
  /** Throw the unsaved text away and go back to the file's text. */
  onRevert: () => void;
  /** Warn when the text grows past the recommended length for rules and CLAUDE.md. */
  showLineBudget?: boolean;
  saving?: boolean;
  /** Why saving is not possible right now. The text can still be edited. */
  saveBlocked?: string | null;
  onSave: (nextText: string) => void;
}

/**
 * A plain Markdown editor: Tab indents and the save shortcut saves. It holds
 * no text of its own: what is typed lives with its owner, so it is still
 * there when the editor is not. Saving keeps the previous version in the trash.
 */
export function MarkdownEditor({
  text,
  savedText,
  onChange,
  onRevert,
  showLineBudget = false,
  saving = false,
  saveBlocked = null,
  onSave,
}: MarkdownEditorProps) {
  const dirty = text !== savedText;
  const canSave = dirty && !saving && !saveBlocked;
  const lines = countLines(text);
  const overBudget = showLineBudget && lines > LINE_BUDGET;
  /** Where the caret goes once the text that Tab changed is on screen. */
  const caretAfterTab = useRef<{ target: HTMLTextAreaElement; at: number } | null>(null);

  // Putting new text into the field moves the caret to its end. After a Tab
  // it belongs behind the two spaces, before the next key is handled.
  useLayoutEffect(() => {
    const pending = caretAfterTab.current;
    if (pending) {
      caretAfterTab.current = null;
      pending.target.selectionStart = pending.at;
      pending.target.selectionEnd = pending.at;
    }
  }, [text]);

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Tab" && !event.shiftKey) {
      event.preventDefault();
      const target = event.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      caretAfterTab.current = { target, at: start + 2 };
      onChange(`${text.slice(0, start)}  ${text.slice(end)}`);
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (canSave) {
        onSave(text);
      }
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <p className="text-dim">
          <span className={overBudget ? "font-medium text-warn" : undefined}>
            {plural(lines, "line")}
            {showLineBudget ? ` of ${LINE_BUDGET} recommended` : ""}
          </span>
        </p>
        <div className="flex items-center gap-2">
          {dirty && (
            <Button size="sm" variant="ghost" icon={RotateCcw} onClick={onRevert}>
              Revert
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            icon={Save}
            disabled={!dirty || Boolean(saveBlocked)}
            title={saveBlocked ?? undefined}
            loading={saving}
            onClick={() => onSave(text)}
          >
            {saving ? "Saving…" : `Save (${modKey()}+S)`}
          </Button>
        </div>
      </div>

      <Textarea
        value={text}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        rows={18}
        aria-label="Markdown editor"
        className="min-h-80"
      />
      <p className="text-xs text-dim">Saving keeps the previous version in the trash for 30 days, and refuses if the file changed on disk meanwhile.</p>
    </div>
  );
}
