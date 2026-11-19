import { type ReactNode, useId, useState } from "react";
import { ActionButton, Dialog } from "../../components/ui/Dialog";
import { errorText } from "../../lib/api";

interface ConfirmDialogProps {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  tone?: "plain" | "danger";
  /** When set, the user must type this word before the action is enabled. */
  confirmWord?: string;
  /** Does the work. If it throws, the reason is shown and the dialog stays open. */
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

/** Asks before doing something. Cancel has the focus when it opens. */
export function ConfirmDialog({ title, children, confirmLabel, tone = "plain", confirmWord, onConfirm, onClose }: ConfirmDialogProps) {
  const [typed, setTyped] = useState("");
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const inputId = useId();
  const ready = !working && (confirmWord === undefined || typed === confirmWord);

  async function confirm() {
    setWorking(true);
    setFailure(null);
    try {
      await onConfirm();
    } catch (error) {
      setFailure(errorText(error));
      setWorking(false);
    }
  }

  return (
    <Dialog title={title} onClose={onClose}>
      <div className="space-y-3 font-sans text-sm">{children}</div>
      {confirmWord !== undefined && (
        <p className="mt-4 text-sm">
          <label htmlFor={inputId}>
            Type <strong className="font-mono">{confirmWord}</strong> to confirm:
          </label>{" "}
          <input
            id={inputId}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            className="border-b border-line bg-transparent px-1 font-mono text-fg"
          />
        </p>
      )}
      {failure && (
        <p role="alert" className="mt-4 font-sans text-sm">
          <span className="font-mono text-danger">[ERR]</span> {failure}
        </p>
      )}
      {working && (
        <p role="status" className="mt-4 text-sm">
          <span className="text-accent">[..]</span> WORKING
        </p>
      )}
      <div className="mt-5 flex flex-wrap justify-end gap-3">
        <ActionButton onClick={onClose} autoFocus>
          CANCEL
        </ActionButton>
        <ActionButton tone={tone} disabled={!ready} onClick={() => void confirm()}>
          {confirmLabel}
        </ActionButton>
      </div>
    </Dialog>
  );
}
