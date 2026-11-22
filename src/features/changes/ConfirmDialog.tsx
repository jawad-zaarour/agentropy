import { type ReactNode, useId, useState } from "react";
import { Button } from "../../components/ui/Button";
import { Dialog } from "../../components/ui/Dialog";
import { Input } from "../../components/ui/Field";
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
    <Dialog
      title={title}
      size="sm"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} dialogFocus>
            Cancel
          </Button>
          <Button variant={tone === "danger" ? "danger" : "primary"} disabled={!ready} loading={working} onClick={() => void confirm()}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[13px]">{children}</div>
      {confirmWord !== undefined && (
        <div className="mt-4">
          <label htmlFor={inputId} className="mb-1 block text-[13px]">
            Type <strong>{confirmWord}</strong> to confirm.
          </label>
          <Input id={inputId} value={typed} onChange={(event) => setTyped(event.target.value)} className="max-w-64" />
        </div>
      )}
      {failure && (
        <p role="alert" className="mt-4 rounded-lg bg-danger-soft px-3 py-2.5 text-[13px] text-danger">
          {failure}
        </p>
      )}
    </Dialog>
  );
}
