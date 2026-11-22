import { ChevronRight, Lock, LockOpen, type LucideIcon, Plus, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Button, IconButton } from "../components/ui/Button";

interface TopbarProps {
  icon: LucideIcon;
  title: string;
  /** A narrower place within the screen, such as the project a list is limited to. */
  crumb?: string | null;
  /** A note beside the title, such as "Sample data" outside the desktop app. */
  badge?: ReactNode;
  scanning: boolean;
  onRescan: () => void;
  /** True while agentropy can change things. It is off at every start. */
  editing: boolean;
  onToggleEditing: () => void;
  /** Open the "New" menu under the given button. */
  onNew: (anchor: HTMLElement) => void;
}

/** The top bar: where you are, and the three things always in reach: rescan, the editing lock, and New. */
export function Topbar({ icon: Icon, title, crumb, badge, scanning, onRescan, editing, onToggleEditing, onNew }: TopbarProps) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-bg px-4">
      <div className="flex min-w-0 flex-1 items-center gap-2 text-[13px]">
        <Icon size={15} aria-hidden="true" className="shrink-0 text-dim" />
        <h1 className="truncate font-semibold">{title}</h1>
        {crumb && (
          <>
            <ChevronRight size={13} aria-hidden="true" className="shrink-0 text-dim" />
            <span className="truncate text-dim">{crumb}</span>
          </>
        )}
        {badge}
      </div>

      <IconButton
        icon={RefreshCw}
        label="Rescan local files (F5)"
        onClick={onRescan}
        disabled={scanning}
        className={scanning ? "[&>svg]:animate-spin" : ""}
      />

      <button
        type="button"
        onClick={onToggleEditing}
        aria-pressed={editing}
        title={
          editing
            ? "agentropy can create, edit and remove items after you confirm each change. Click to go back to read-only."
            : "agentropy is read-only: nothing on disk can change. Click to switch editing on."
        }
        className={`inline-flex h-8 shrink-0 items-center gap-2 rounded-md border px-3 text-[13px] font-medium transition-colors duration-150 ${
          editing ? "border-warn/40 bg-warn-soft text-warn hover:border-warn" : "border-line bg-surface text-dim shadow-card hover:text-fg"
        }`}
      >
        {editing ? <LockOpen size={14} aria-hidden="true" /> : <Lock size={14} aria-hidden="true" />}
        {editing ? "Editing on" : "Read-only"}
        <span className="sr-only">{editing ? ". Switch editing off." : ". Switch editing on."}</span>
      </button>

      <Button variant="primary" icon={Plus} aria-haspopup="menu" onClick={(event) => onNew(event.currentTarget)}>
        New
      </Button>
    </header>
  );
}
