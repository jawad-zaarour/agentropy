import { useEffect, useId, useState } from "react";
import { ActionButton, Dialog } from "../../components/ui/Dialog";
import { Tag } from "../../components/ui/Tag";
import { applyPlan, type Entity, errorText, type PendingPlan, planDelete, type Receipt } from "../../lib/api";

type Phase =
  | { step: "planning" }
  | { step: "refused"; message: string }
  | { step: "ready"; pending: PendingPlan; failure: string | null }
  | { step: "working"; pending: PendingPlan };

interface DeleteDialogProps {
  entity: Entity;
  onClose: () => void;
  onDone: (entity: Entity, receipt: Receipt) => void;
}

/**
 * Shows exactly what deleting a project's records will do, then does it only
 * on an explicit confirmation. Opening the dialog changes nothing: the plan is
 * a dry run.
 */
export function DeleteDialog({ entity, onClose, onDone }: DeleteDialogProps) {
  const [phase, setPhase] = useState<Phase>({ step: "planning" });
  const [typed, setTyped] = useState("");
  const inputId = useId();

  useEffect(() => {
    let cancelled = false;
    planDelete(entity.id)
      .then((pending) => {
        if (!cancelled) {
          setPhase({ step: "ready", pending, failure: null });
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

  return (
    <Dialog title="Delete project records" onClose={onClose}>
      <p className="text-base font-semibold break-words">{entity.name}</p>
      <p className="text-xs break-all text-dim">{entity.source.path}</p>

      {phase.step === "planning" && (
        <p role="status" className="mt-4 text-sm">
          <span className="text-accent">[..]</span> ASKING CLAUDE CODE WHAT IT WOULD REMOVE. NOTHING IS CHANGED YET.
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

          {plan.toolPreview && (
            <details className="mt-4 text-sm">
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
                Another project is affected. Type <strong className="font-mono">{confirmWord}</strong> to confirm:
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

      {phase.step === "ready" && phase.failure && (
        <p role="alert" className="mt-4 font-sans text-sm">
          <span className="font-mono text-danger">[ERR]</span> {phase.failure}
        </p>
      )}
      {phase.step === "working" && (
        <p role="status" className="mt-4 text-sm">
          <span className="text-accent">[..]</span> COPYING TO THE TRASH, THEN REMOVING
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
            DELETE RECORDS
          </ActionButton>
        )}
      </div>
    </Dialog>
  );
}
