import { X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { IconButton } from "./Button";

/**
 * Where focus goes back to when the last dialog closes. One dialog can replace
 * another (asking to switch editing on, then asking to confirm a delete), so
 * the place to return to is remembered once, for the whole chain.
 */
let returnTarget: HTMLElement | null = null;

function rememberOpener() {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== document.body && !active.closest("dialog")) {
    returnTarget = active;
  }
}

function returnFocus() {
  // Wait a moment: a following dialog may be about to open, and the page stays
  // unfocusable until the closing dialog is really gone.
  window.setTimeout(() => {
    if (document.querySelector("dialog[open]")) {
      return;
    }
    const target = returnTarget?.isConnected ? returnTarget : document.getElementById("main");
    returnTarget = null;
    target?.focus();
  }, 0);
}

const WIDTH = {
  sm: "w-[min(30rem,calc(100vw-2rem))]",
  md: "w-[min(44rem,calc(100vw-2rem))]",
  lg: "w-[min(60rem,calc(100vw-2rem))]",
} as const;

interface DialogProps {
  title: string;
  /** One line under the title saying what the dialog is for. */
  description?: ReactNode;
  onClose: () => void;
  size?: keyof typeof WIDTH;
  /** Buttons pinned to the bottom edge, so they stay in view while the body scrolls. */
  footer?: ReactNode;
  /** No header and no padding: the content draws everything. The title is still read out. */
  bare?: boolean;
  children: ReactNode;
}

/**
 * A modal dialog built on the native `<dialog>` element, which gives focus
 * trapping and Escape to close. Focus returns to where it was before.
 */
export function Dialog({ title, description, onClose, size = "md", footer, bare = false, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    rememberOpener();
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
    return () => {
      dialog?.close();
      returnFocus();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={bare ? undefined : titleId}
      aria-label={bare ? title : undefined}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // `open:flex`, not `flex`: a closed dialog must stay hidden, or its
      // buttons could take focus before it opens.
      className={`${bare ? "mx-auto mt-[12vh] max-h-[70vh]" : "m-auto max-h-[calc(100vh-2rem)]"} ${WIDTH[size]} animate-pop flex-col overflow-hidden rounded-xl border border-line bg-surface p-0 text-fg shadow-pop open:flex`}
    >
      {bare ? (
        children
      ) : (
        <>
          <header className="flex shrink-0 items-start gap-3 border-b border-line px-5 py-3.5">
            <div className="min-w-0 flex-1">
              <h2 id={titleId} className="text-sm font-semibold break-words">
                {title}
              </h2>
              {description && <p className="mt-0.5 text-xs text-dim">{description}</p>}
            </div>
            <IconButton icon={X} label="Close (Esc)" size="sm" onClick={onClose} className="-mr-1.5" />
          </header>
          <div className="min-h-0 flex-1 overflow-auto px-5 py-4">{children}</div>
        </>
      )}
      {footer && (
        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-bg px-5 py-3">{footer}</footer>
      )}
    </dialog>
  );
}
