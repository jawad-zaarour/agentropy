import { useEffect, useId, useState } from "react";
import { ActionButton, Dialog } from "../../components/ui/Dialog";
import { Tag } from "../../components/ui/Tag";
import { applyPlan, type ChangePlan, type Entity, errorText, type PendingPlan, planDelete, type Receipt } from "../../lib/api";

type Phase =
  | { step: "planning" }
  | { step: "refused"; message: string }
  | { step: "ready"; pending: PendingPlan }
  | { step: "working"; pending: PendingPlan };

interface DeleteDialogProps {
  entity: Entity;
  onClose: () => void;
  onDone: (entity: Entity, receipt: Receipt) => void;
}

interface Wording {
  title: string;
  planning: string;
  working: string;
  confirm: string;
}

/** What the dialog says, by the kind of item being deleted. */
export function deleteWording(entity: Entity): Wording {
  const planning = "WORKING OUT WHAT WILL BE MOVED. NOTHING IS CHANGED YET.";
  if (entity.kind === "session") {
    return { title: "Delete session", planning, working: "MOVING TO THE TRASH", confirm: "DELETE SESSION" };
  }
  if (entity.kind === "skill") {
    return { title: "Delete skill", planning, working: "MOVING TO THE TRASH", confirm: "DELETE SKILL" };
  }
  if (entity.kind === "memory") {
    return { title: "Delete memory file", planning, working: "MOVING TO THE TRASH", confirm: "DELETE FILE" };
  }
  if (entity.kind === "mcp-server") {
    return {
      title: "Remove MCP server",
      planning: "WORKING OUT HOW CLAUDE CODE REMOVES THIS SERVER. NOTHING IS CHANGED YET.",
      working: "KEEPING A COPY, THEN ASKING CLAUDE CODE TO REMOVE IT",
      confirm: "REMOVE SERVER",
    };
  }
  return {
    title: "Delete project records",
    planning: "ASKING CLAUDE CODE WHAT IT WOULD REMOVE. NOTHING IS CHANGED YET.",
    working: "COPYING TO THE TRASH, THEN REMOVING",
    confirm: "DELETE RECORDS",
  };
}

/** The files a plan copies, moves or keeps a value from, for the "files involved" list. */
function filesInvolved(plan: ChangePlan): { action: string; path: string }[] {
  return plan.ops.flatMap((op) => {
    if (op.op === "backup") {
      return [{ action: "COPY", path: op.path }];
    }
    if (op.op === "trash") {
      return [{ action: "MOVE", path: op.path }];
    }
    if (op.op === "keep-value") {
      return [{ action: "KEEP", path: `${op.name}, from ${op.path}` }];
    }
    return [];
  });
}

/** The commands a plan asks the tool to run, written the way you would type them. */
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
 * Shows exactly what a delete will do, then does it only on an explicit
 * confirmation. Opening the dialog changes nothing: the plan is a dry run.
 */
export function DeleteDialog({ entity, onClose, onDone }: DeleteDialogProps) {
  const [phase, setPhase] = useState<Phase>({ step: "planning" });
  const [typed, setTyped] = useState("");
  const inputId = useId();
  const wording = deleteWording(entity);

  useEffect(() => {
    let cancelled = false;
    planDelete(entity.id)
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
  }, [entity.id]);

  async function apply(pending: PendingPlan) {
    setPhase({ step: "working", pending });
    try {
      const receipt = await applyPlan(pending.planId, pending.plan.confirmWord ? typed : null);
      onDone(entity, receipt);
    } catch (error) {
      // The plan was used up; a new attempt needs a new plan.
      setPhase({ step: "refused", message: errorText(error) });
    }
  }

  const plan = phase.step === "ready" || phase.step === "working" ? phase.pending.plan : null;
  const confirmWord = plan?.confirmWord ?? null;
  const ready = phase.step === "ready" && (confirmWord === null || typed === confirmWord);
  const files = plan ? filesInvolved(plan) : [];
  const commands = plan ? commandsInvolved(plan) : [];

  return (
    <Dialog title={wording.title} onClose={onClose}>
      <p className="text-base font-semibold break-words">{entity.name}</p>
      <p className="text-xs break-all text-dim">{entity.source.path}</p>

      {phase.step === "planning" && (
        <p role="status" className="mt-4 text-sm">
          <span className="text-accent">[..]</span> {wording.planning}
        </p>
      )}

      {phase.step === "refused" && (
        <p role="alert" className="mt-4 font-sans text-sm">
          <span className="font-mono text-accent">[--]</span> {phase.message}
        </p>
      )}

      {plan && (
        <>
          <h3 className="mt-4 text-xs tracking-widest text-dim">WHAT WILL HAPPEN</h3>
          <ol className="mt-1 list-decimal space-y-1 pl-6 font-sans text-sm">
            {plan.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>

          {plan.warnings.length > 0 && (
            <>
              <h3 className="mt-4 text-xs tracking-widest text-dim">BEFORE YOU AGREE</h3>
              <ul className="mt-1 space-y-1 text-sm">
                {plan.warnings.map((warning) => (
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
                {files.map((file) => (
                  <li key={`${file.action}|${file.path}`} className="flex gap-2">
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
                {commands.map((command) => (
                  <li key={command.line} className="break-all">
                    {command.line}
                    {command.cwd && <span className="block text-dim">IN {command.cwd}</span>}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {plan.toolPreview && (
            <details className="mt-2 text-sm">
              <summary className="cursor-pointer text-xs tracking-widest text-dim">
                WHAT CLAUDE CODE SAYS IT WILL REMOVE
              </summary>
              {/* Scrollable, so it must be reachable from the keyboard. */}
              <pre
                tabIndex={0}
                role="region"
                aria-label="What Claude Code says it will remove"
                className="mt-2 max-h-56 overflow-auto border border-line p-2 text-xs break-words whitespace-pre-wrap focus-visible:-outline-offset-2"
              >
                {plan.toolPreview}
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
          <span className="text-accent">[..]</span> {wording.working}
        </p>
      )}

      <div className="mt-5 flex flex-wrap justify-end gap-3">
        <ActionButton onClick={onClose} autoFocus>
          {phase.step === "refused" ? "CLOSE" : "CANCEL"}
        </ActionButton>
        {phase.step !== "refused" && (
          <ActionButton
            tone="danger"
            disabled={!ready}
            onClick={() => {
              if (phase.step === "ready") {
                void apply(phase.pending);
              }
            }}
          >
            {wording.confirm}
          </ActionButton>
        )}
      </div>
    </Dialog>
  );
}
