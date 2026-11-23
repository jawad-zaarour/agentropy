import { TriangleAlert } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Badge, type Tone } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Eyebrow } from "../../components/ui/Card";
import { Dialog } from "../../components/ui/Dialog";
import { Input } from "../../components/ui/Field";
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

interface FileLine {
  action: string;
  tone: Tone;
  path: string;
  /** What is written to the file, when the plan carries it: to be read before agreeing. */
  content?: string;
}

function lineCount(text: string): number {
  return text.replace(/\n$/, "").split("\n").length;
}

export function filesInvolved(plan: ChangePlan): FileLine[] {
  return plan.ops.flatMap((op): FileLine[] => {
    switch (op.op) {
      case "backup":
        return [{ action: "Back up", tone: "neutral", path: op.path }];
      case "trash":
        return [{ action: "To trash", tone: "warn", path: op.path }];
      case "write":
        return [{ action: "Write", tone: "accent", path: op.path, ...(op.after ? { content: op.after } : {}) }];
      case "create-dir":
        return [{ action: "New folder", tone: "accent", path: op.path }];
      case "copy-tree":
        return [{ action: "Copy", tone: "accent", path: `${op.from} → ${op.to}` }];
      case "keep-value":
        return [{ action: "Keep", tone: "neutral", path: `${op.name}, from ${op.path}` }];
      default:
        return [];
    }
  });
}

export function commandsInvolved(plan: ChangePlan): { line: string; cwd: string | null }[] {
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
 * The dry run every change goes through: what will happen, in order, with the
 * files and commands involved. Nothing changes until the user agrees.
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
    <Dialog
      title={title}
      description="Review what will happen. Nothing changes until you confirm."
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} dialogFocus>
            {phase.step === "refused" ? "Close" : "Cancel"}
          </Button>
          {phase.step !== "refused" && (
            <Button
              variant={tone === "danger" ? "danger" : "primary"}
              disabled={!ready}
              loading={phase.step === "working"}
              onClick={() => {
                if (phase.step === "ready") {
                  void apply(phase.pending);
                }
              }}
            >
              {confirmLabel}
            </Button>
          )}
        </>
      }
    >
      <p className="text-[15px] font-semibold break-words">{subject}</p>
      {subtitle && <p className="mt-0.5 text-xs break-all text-dim">{subtitle}</p>}

      {phase.step === "planning" && (
        <div role="status" className="mt-4 space-y-2">
          <p className="text-[13px] text-dim">{planningMessage}</p>
          <div className="skeleton h-3 w-4/5" />
          <div className="skeleton h-3 w-3/5" />
        </div>
      )}

      {phase.step === "refused" && (
        <p role="alert" className="mt-4 rounded-lg bg-danger-soft px-3 py-2.5 text-[13px] text-danger">
          {phase.message}
        </p>
      )}

      {currentPlan && (
        <>
          <Eyebrow className="mt-5">What will happen</Eyebrow>
          <ol className="mt-2 space-y-2">
            {currentPlan.steps.map((step, index) => (
              <li key={`${index}-${step}`} className="flex gap-3 text-[13px]">
                <span aria-hidden="true" className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-raised text-[11px] font-medium text-dim">
                  {index + 1}
                </span>
                <span className="min-w-0 break-words">{step}</span>
              </li>
            ))}
          </ol>

          {currentPlan.warnings.length > 0 && (
            <>
              <Eyebrow className="mt-5">Good to know</Eyebrow>
              <ul className="mt-2 space-y-1.5 rounded-lg bg-warn-soft px-3 py-2.5">
                {currentPlan.warnings.map((warning) => (
                  <li key={warning} className="flex gap-2 text-[13px]">
                    <TriangleAlert size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-warn" />
                    <span className="min-w-0 break-words">{warning}</span>
                  </li>
                ))}
              </ul>
            </>
          )}

          {files.length > 0 && (
            <details className="mt-5 rounded-lg border border-line" open={files.length <= 6}>
              <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-dim select-none hover:text-fg">Files involved ({files.length})</summary>
              <ul className="space-y-1.5 border-t border-line px-3 py-2.5 text-xs">
                {files.map((file, index) => (
                  <li key={`${index}-${file.action}|${file.path}`}>
                    <div className="flex items-start gap-2">
                      <Badge tone={file.tone}>{file.action}</Badge>
                      <span className="min-w-0 pt-px break-all">{file.path}</span>
                    </div>
                    {file.content !== undefined && (
                      <details className="mt-1.5 rounded-md border border-line">
                        <summary className="cursor-pointer px-2.5 py-1.5 text-dim select-none hover:text-fg">
                          Show what is written ({lineCount(file.content)} {lineCount(file.content) === 1 ? "line" : "lines"})
                        </summary>
                        <pre
                          tabIndex={0}
                          role="region"
                          aria-label={`What is written to ${file.path}`}
                          className="max-h-64 overflow-auto border-t border-line p-2.5 break-words whitespace-pre-wrap focus-visible:-outline-offset-2"
                        >
                          {file.content}
                        </pre>
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {commands.length > 0 && (
            <details className="mt-2 rounded-lg border border-line" open>
              <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-dim select-none hover:text-fg">
                Command Claude Code runs ({commands.length})
              </summary>
              <ul className="space-y-1.5 border-t border-line px-3 py-2.5 text-xs">
                {commands.map((command, index) => (
                  <li key={`${index}-${command.line}`} className="break-all">
                    <code>{command.line}</code>
                    {command.cwd && <span className="block text-dim">in {command.cwd}</span>}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {/* Open from the start, like the blocks above: closed, it read as a heading with nothing under it. */}
          {currentPlan.toolPreview && (
            <details className="mt-2 rounded-lg border border-line" open>
              <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-dim select-none hover:text-fg">What Claude Code says it will do</summary>
              <pre
                tabIndex={0}
                role="region"
                aria-label="Tool preview"
                className="max-h-56 overflow-auto border-t border-line p-3 text-xs break-words whitespace-pre-wrap focus-visible:-outline-offset-2"
              >
                {currentPlan.toolPreview}
              </pre>
            </details>
          )}

          {confirmWord !== null && (
            <div className="mt-5">
              <label htmlFor={inputId} className="mb-1 block text-[13px]">
                This affects more than the item you chose. Type <strong>{confirmWord}</strong> to confirm.
              </label>
              <Input id={inputId} value={typed} onChange={(event) => setTyped(event.target.value)} className="max-w-64" />
            </div>
          )}
        </>
      )}

      {phase.step === "working" && (
        <p role="status" className="mt-4 text-[13px] text-dim">
          {workingMessage}
        </p>
      )}
    </Dialog>
  );
}
