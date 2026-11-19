import { useEffect, useId, useState } from "react";
import { ActionButton, Dialog } from "../../components/ui/Dialog";
import { Tag } from "../../components/ui/Tag";
import { applyPlan, type ChangePlan, errorText, type PendingPlan, type Receipt } from "../../lib/api";

type Phase =
  | { step: "planning" }
  | { step: "refused"; message: string }
  | { step: "ready"; pending: PendingPlan }
  | { step: "working"; pending: PendingPlan };

export interface PlanDialogProps {
  title: string;
  subject: string;
  subtitle?: string;
  planningMessage: string;
  workingMessage: string;
  confirmLabel: string;
  tone?: "plain" | "danger";
  /** Async dry-run planner; called when the dialog opens. */
  plan: () => Promise<PendingPlan>;
  onClose: () => void;
  onDone: (receipt: Receipt) => void;
}

function filesInvolved(plan: ChangePlan): { action: string; path: string }[] {
  return plan.ops.flatMap((op) => {
    if (op.op === "backup") {
      return [{ action: "BACKUP", path: op.path }];
    }
    if (op.op === "trash") {
      return [{ action: "TRASH", path: op.path }];
    }
    if (op.op === "write") {
      return [{ action: "WRITE", path: op.path }];
    }
    if (op.op === "create-dir") {
      return [{ action: "MKDIR", path: op.path }];
    }
    if (op.op === "copy-tree") {
      return [{ action: "COPY", path: `${op.from} -> ${op.to}` }];
    }
    if (op.op === "keep-value") {
      return [{ action: "KEEP", path: `${op.name}, from ${op.path}` }];
    }
    return [];
  });
}

function commandsInvolved(plan: ChangePlan): { line: string; cwd: string | null }[] {
  return plan.ops.flatMap((op) => {
    if (op.op !== "run-tool") {
      return [];
    }
    const program = op.program.split(/[\\/]/).pop()?.replace(/\.(exe|cmd|bat)$/i, "") ?? op.program;
    const args = op.args.map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg));
    return [{ line: [program, ...args].join(" "), cwd: op.cwd }];
  });
}

/**
 * Reusable dry-run plan preview & confirmation modal for every create, edit,
 * copy, promote, and delete workflow.
 */
export function PlanDialog({
  title,
  subject,
  subtitle,
  planningMessage,
  workingMessage,
  confirmLabel,
  tone = "plain",
  plan: runPlan,
  onClose,
  onDone,
}: PlanDialogProps) {
  const [phase, setPhase] = useState<Phase>({ step: "planning" });
  const [typed, setTyped] = useState("");
  const inputId = useId();

  useEffect(() => {
    let cancelled = false;
    runPlan()
      .then((pending) => {
        if (!cancelled) {
          setPhase({ step: "ready", pending });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setPhase({ step: "refused", message: errorText(error) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [runPlan]);

  async function apply(pending: PendingPlan) {
    setPhase({ step: "working", pending });
    try {
      const receipt = await applyPlan(pending.planId, pending.plan.confirmWord ? typed : null);
      onDone(receipt);
    } catch (error) {
      setPhase({ step: "refused", message: errorText(error) });
    }
  }

  const currentPlan = phase.step === "ready" || phase.step === "working" ? phase.pending.plan : null;
  const confirmWord = currentPlan?.confirmWord ?? null;
  const ready = phase.step === "ready" && (confirmWord === null || typed === confirmWord);
  const files = currentPlan ? filesInvolved(currentPlan) : [];
  const commands = currentPlan ? commandsInvolved(currentPlan) : [];

  return (
    <Dialog title={title} onClose={onClose}>
      <p className="text-base font-semibold break-words">{subject}</p>
      {subtitle && <p className="text-xs break-all text-dim">{subtitle}</p>}

      {phase.step === "planning" && (
        <p role="status" className="mt-4 text-sm">
          <span className="text-accent">[..]</span> {planningMessage}
        </p>
      )}

      {phase.step === "refused" && (
        <p role="alert" className="mt-4 font-sans text-sm">
          <span className="font-mono text-danger">[--]</span> {phase.message}
        </p>
      )}

      {currentPlan && (
        <>
          <h3 className="mt-4 text-xs tracking-widest text-dim">WHAT WILL HAPPEN</h3>
          <ol className="mt-1 list-decimal space-y-1 pl-6 font-sans text-sm">
            {currentPlan.steps.map((step, i) => (
              <li key={`${i}-${step}`}>{step}</li>
            ))}
          </ol>

          {currentPlan.warnings.length > 0 && (
            <>
              <h3 className="mt-4 text-xs tracking-widest text-dim">NOTES &amp; WARNINGS</h3>
              <ul className="mt-1 space-y-1 text-sm">
                {currentPlan.warnings.map((warning) => (
                  <li key={warning} className="flex gap-2">
                    <Tag tone="accent">NOTE</Tag>
                    <span className="min-w-0 font-sans">{warning}</span>
                  </li>
                ))}
              </ul>
            </>
          )}

          {files.length > 0 && (
            <details className="mt-4 text-sm">
              <summary className="cursor-pointer text-xs tracking-widest text-dim">
                FILES INVOLVED ({files.length})
              </summary>
              <ul className="mt-2 space-y-1 border border-line p-2 text-xs">
                {files.map((file, i) => (
                  <li key={`${i}-${file.action}|${file.path}`} className="flex gap-2">
                    <Tag tone="dim">{file.action}</Tag>
                    <span className="min-w-0 break-all">{file.path}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}

          {commands.length > 0 && (
            <details className="mt-2 text-sm">
              <summary className="cursor-pointer text-xs tracking-widest text-dim">
                COMMAND CLAUDE CODE RUNS ({commands.length})
              </summary>
              <ul className="mt-2 space-y-1 border border-line p-2 text-xs">
                {commands.map((command, i) => (
                  <li key={`${i}-${command.line}`} className="break-all">
                    {command.line}
                    {command.cwd && <span className="block text-dim">IN {command.cwd}</span>}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {currentPlan.toolPreview && (
            <details className="mt-2 text-sm">
              <summary className="cursor-pointer text-xs tracking-widest text-dim">
                TOOL PREVIEW
              </summary>
              <pre
                tabIndex={0}
                role="region"
                aria-label="Tool preview"
                className="mt-2 max-h-56 overflow-auto border border-line p-2 text-xs break-words whitespace-pre-wrap focus-visible:-outline-offset-2"
              >
                {currentPlan.toolPreview}
              </pre>
            </details>
          )}

          {confirmWord !== null && (
            <p className="mt-4 text-sm">
              <label htmlFor={inputId} className="font-sans">
                This affects more than the item you chose. Type <strong className="font-mono">{confirmWord}</strong> to
                confirm:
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
        </>
      )}

      {phase.step === "working" && (
        <p role="status" className="mt-4 text-sm">
          <span className="text-accent">[..]</span> {workingMessage}
        </p>
      )}

      <div className="mt-5 flex flex-wrap justify-end gap-3">
        <ActionButton onClick={onClose} autoFocus>
          {phase.step === "refused" ? "CLOSE" : "CANCEL"}
        </ActionButton>
        {phase.step !== "refused" && (
          <ActionButton
            tone={tone}
            disabled={!ready}
            onClick={() => {
              if (phase.step === "ready") {
                void apply(phase.pending);
              }
            }}
          >
            {confirmLabel}
          </ActionButton>
        )}
      </div>
    </Dialog>
  );
}
