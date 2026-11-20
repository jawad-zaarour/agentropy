import { type ReactNode, useEffect, useId, useRef } from "react";

const RULE = "─".repeat(300);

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

interface DialogProps {
  title: string;
  onClose: () => void;
  wide?: boolean;
  children: ReactNode;
}

/**
 * A modal dialog built on the native `<dialog>` element, which gives focus
 * trapping and Escape to close. Focus returns to where it was before.
 */
export function Dialog({ title, onClose, wide = false, children }: DialogProps) {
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
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // `open:flex`, not `flex`: a closed dialog must stay hidden, or its
      // buttons could take focus before it opens.
      className={`m-auto max-h-[calc(100vh-2rem)] ${wide ? "w-[min(68rem,calc(100vw-2rem))]" : "w-[min(46rem,calc(100vw-2rem))]"} flex-col border border-line bg-bg p-0 text-fg backdrop:bg-black/70 open:flex`}
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-2 py-1 text-dim">
        <span aria-hidden="true">┌─</span>
        <h2 id={titleId} className="shrink-0 text-xs font-semibold tracking-widest text-fg uppercase">
          {title}
        </h2>
        <span aria-hidden="true" className="min-w-0 flex-1 overflow-hidden whitespace-nowrap">
          {RULE}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close dialog"
          title="Close (Esc)"
          className="shrink-0 border border-line bg-raised px-2 py-0.5 text-xs font-semibold text-fg hover:bg-fg hover:text-bg"
        >
          ✕ CLOSE
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-4">{children}</div>
    </dialog>
  );
}

interface ActionButtonProps {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  /** `danger` marks the button that removes something. */
  tone?: "plain" | "danger";
  autoFocus?: boolean;
}

/** A bordered button, as used in dialogs and action bars. */
export function ActionButton({ children, onClick, disabled = false, tone = "plain", autoFocus = false }: ActionButtonProps) {
  const colour = disabled
    ? "cursor-not-allowed border-line text-dim"
    : tone === "danger"
      ? "border-danger text-danger hover:bg-danger hover:text-bg"
      : "border-line hover:bg-raised";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      // The real `autofocus` attribute tells a dialog which control gets the
      // focus when it opens. React's `autoFocus` prop would focus too early.
      ref={
        autoFocus
          ? (element) => {
              element?.setAttribute("autofocus", "");
            }
          : undefined
      }
      className={`border px-3 py-1 text-sm font-semibold whitespace-nowrap ${colour}`}
    >
      {children}
    </button>
  );
}
