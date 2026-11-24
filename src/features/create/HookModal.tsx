import { KeyRound } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useWorkbench } from "../../app/workbench";
import { Button } from "../../components/ui/Button";
import { Dialog } from "../../components/ui/Dialog";
import { Field, Input, Select, Textarea } from "../../components/ui/Field";
import { Segmented, type SegmentOption } from "../../components/ui/Segmented";
import { type Entity, errorText, getHookEditDraft, type HookHandlerType, type HookInput } from "../../lib/api";
import type { CreateTarget } from "../../lib/kinds";
import { MASK } from "../../lib/mask";
import { toolWord } from "../../lib/tools";
import { extractProjects } from "./builders";
import { COMMON_EVENTS, eventsOf, HOOK_EVENTS, hookEvent } from "./hookEvents";
import { CatalogHint, DialogActions, MoreOptions, placesNotOffered, placesOf, type SubmitChange, ToolPicker, useTarget, useToolChoice, withPlace } from "./parts";
import { ScopePicker } from "./ScopePicker";

interface HookModalProps {
  entities: Entity[];
  /** Present when changing an existing hook; null when adding a new one. */
  editingEntity: Entity | null;
  /** Where a new hook goes by default: the place the dialog was opened from. */
  target?: CreateTarget;
  onOpenCatalog: () => void;
  onClose: () => void;
  onSubmit: SubmitChange;
}

const MATCHER_PRESETS: { label: string; value: string }[] = [
  { label: "Every tool", value: "" },
  { label: "Bash", value: "Bash" },
  { label: "Edit|Write", value: "Edit|Write" },
  { label: "Read|Edit|Write", value: "Read|Edit|Write" },
  { label: "MCP tools", value: "mcp__.*" },
];

const HANDLERS: (SegmentOption<HookHandlerType> & { field: string; placeholder: string })[] = [
  { value: "command", label: "Shell command", field: "Command", placeholder: "npx prettier --write ." },
  { value: "agent", label: "Agent check", field: "What the agent verifies", placeholder: "Verify that unit tests pass for every modified file before concluding." },
  { value: "prompt", label: "LLM prompt", field: "Prompt", placeholder: "Check whether the answer meets all of the user's acceptance criteria." },
  { value: "http", label: "HTTP webhook", field: "Webhook URL", placeholder: "https://localhost:8080/hooks/claude" },
];

/** Where an edited hook stays, and what to do instead of moving it. */
const STAYS = "A hook stays in its settings file. To put it somewhere else, use Copy to… and then remove this one.";

const SETTINGS_PATHS = { user: "~/.claude/settings.json", project: ".claude/settings.json", "project-local": ".claude/settings.local.json" };

/** The label a hook has in the lists: its event, and its matcher when it has one. */
function hookLabel(event: string, matcher: string): string {
  return matcher ? `${event} [${matcher}]` : event;
}

/**
 * Add a hook, or change one: a command of yours that runs at a set moment of
 * a session. A changed hook stays in its settings file, and keeps the fields
 * this form does not show.
 */
export function HookModal({ entities, editingEntity, target: initial, onOpenCatalog, onClose, onSubmit }: HookModalProps) {
  const isEdit = editingEntity !== null;
  const projects = useMemo(() => extractProjects(entities), [entities]);
  const { scope, setScope, project, setProject, target, valid } = useTarget(
    editingEntity ? { scope: editingEntity.scope, project: editingEntity.project } : initial,
    projects,
  );
  const { tools } = useWorkbench();
  const picked = useToolChoice("hook");
  // A hook that exists stays with its tool.
  const owner = editingEntity ? (tools.find((item) => item.id === editingEntity.provider) ?? null) : picked.tool;
  const toolId = editingEntity ? editingEntity.provider : picked.toolId;
  const isClaude = toolId === "claude";
  const word = toolWord(owner);
  const choice = withPlace(picked, "hook", scope, setScope);
  /** The moments this tool has, and the kinds of hook it runs. */
  const events = useMemo(
    () => (isClaude ? HOOK_EVENTS : eventsOf(toolId, word, owner?.report.capabilities.hookEvents ?? [])),
    [isClaude, toolId, word, owner],
  );
  const kinds = owner?.report.capabilities.hookHandlers ?? [];
  const handlers = kinds.length === 0 ? HANDLERS : HANDLERS.filter((item) => kinds.includes(item.value));
  const [loading, setLoading] = useState(isEdit);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** The hook as it is on disk, in edit mode: what the form started from. */
  const [draft, setDraft] = useState<HookInput | null>(null);
  const [typedEvent, setEvent] = useState("PreToolUse");
  const [typedMatcher, setMatcher] = useState<string | null>(null);
  const [typedHandler, setHandlerType] = useState<HookHandlerType>("command");
  // A new hook for another tool starts at that tool's first moment about a tool, and as a kind of hook it runs.
  const event =
    isEdit || events.some((item) => item.event === typedEvent) ? typedEvent : (events.find((item) => item.matches === "tool")?.event ?? events[0]?.event ?? typedEvent);
  // Until something is typed: Claude Code's shell for a new hook of its own, and every tool for the others.
  const matcher = typedMatcher ?? (isClaude ? "Bash" : "");
  const handlerType = handlers.some((item) => item.value === typedHandler) ? typedHandler : (handlers[0]?.value ?? typedHandler);
  const [action, setAction] = useState("");
  const [timeoutText, setTimeoutText] = useState("15");

  useEffect(() => {
    if (!editingEntity) {
      return;
    }
    let cancelled = false;
    getHookEditDraft(editingEntity.id)
      .then((loaded) => {
        if (cancelled) {
          return;
        }
        setDraft(loaded);
        setScope(loaded.scope);
        if (loaded.project) {
          setProject(loaded.project);
        }
        setEvent(loaded.event);
        setMatcher(loaded.matcher);
        setHandlerType(loaded.handlerType);
        setAction(loaded.action);
        setTimeoutText(loaded.timeout === null ? "" : String(loaded.timeout));
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(errorText(error));
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [editingEntity, setScope, setProject]);

  const eventInfo = events.find((item) => item.event === event) ?? hookEvent(event);
  const handler = HANDLERS.find((item) => item.value === handlerType) ?? HANDLERS[0];
  const timeout = useMemo(() => {
    const parsed = Number.parseInt(timeoutText.trim(), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }, [timeoutText]);

  // An event that takes no matcher has the field switched off. A hook that
  // already has one keeps it while it stays on its event: dropping it without
  // a word would move the hook to another group of its settings file.
  const keepsMatcher = draft !== null && draft.matcher !== "" && draft.event === event;
  const usesMatcher = eventInfo.matches !== "nothing" || keepsMatcher;
  const forTools = eventInfo.matches === "tool";
  const trimmedAction = action.trim();
  const trimmedMatcher = usesMatcher ? matcher.trim() : "";
  const badUrl = handlerType === "http" && trimmedAction !== "" && !/^https?:\/\//.test(trimmedAction);
  // The core sends the secret parts of an address as the mask, and keeps what is on disk when it gets the mask back.
  const hasHidden = isEdit && handlerType === "http" && action.includes(MASK);
  const unchanged =
    draft !== null &&
    draft.event === event &&
    draft.matcher === trimmedMatcher &&
    draft.handlerType === handlerType &&
    draft.action.trim() === trimmedAction &&
    draft.timeout === timeout;
  const canSubmit = !loading && !loadError && trimmedAction.length > 0 && !badUrl && valid && !unchanged;

  const jsonPreview = useMemo(() => {
    const leaf: Record<string, unknown> = { type: handlerType };
    if (handlerType === "command") {
      leaf.command = trimmedAction || "<command>";
    } else if (handlerType === "http") {
      leaf.url = trimmedAction || "https://…";
    } else {
      leaf.prompt = trimmedAction || "<prompt>";
    }
    if (timeout !== null) {
      leaf.timeout = timeout;
    }
    const group: Record<string, unknown> = trimmedMatcher ? { matcher: trimmedMatcher, hooks: [leaf] } : { hooks: [leaf] };
    return JSON.stringify({ hooks: { [event]: [group] } }, null, 2);
  }, [event, trimmedMatcher, handlerType, trimmedAction, timeout]);

  /**
   * A matcher means something else on another kind of event: a tool's name
   * says nothing about how a session started. It is cleared when the kind
   * changes, and comes back with the hook's own event.
   */
  function chooseEvent(next: string) {
    setEvent(next);
    if (draft !== null && draft.event === next) {
      setMatcher(draft.matcher);
    } else if ((events.find((item) => item.event === next) ?? hookEvent(next)).matches !== eventInfo.matches) {
      setMatcher("");
    }
  }

  function submit() {
    if (!canSubmit) {
      return;
    }
    const input: HookInput = { scope, project: target.project, event, matcher: trimmedMatcher, handlerType, action: trimmedAction, timeout, provider: toolId };
    const label = hookLabel(event, trimmedMatcher);
    if (editingEntity) {
      onSubmit("Update hook", label, { change: "update-hook", entityId: editingEntity.id, input });
    } else {
      onSubmit("Add hook", label, { change: "create-hook", input, files: [] });
    }
  }

  const known = events.some((item) => item.event === event);
  const option = (item: { event: string }) => (
    <option key={item.event} value={item.event}>
      {item.event}
    </option>
  );

  return (
    <Dialog
      title={isEdit ? `Edit hook ${editingEntity.name}` : "New hook"}
      description={`A hook runs a command of yours at a set moment of a ${word} session, for example before a tool is used.`}
      onClose={onClose}
      footer={
        loadError ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <DialogActions onCancel={onClose} onSubmit={submit} disabled={!canSubmit}>
            {isEdit ? "Review and update…" : "Review and add…"}
          </DialogActions>
        )
      }
    >
      {loading ? (
        <div role="status" aria-label="Loading the hook" className="space-y-2">
          <div className="skeleton h-8 w-full" />
          <div className="skeleton h-8 w-2/3" />
        </div>
      ) : loadError ? (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-[13px] text-danger">
          {loadError}
        </p>
      ) : (
        <div className="space-y-4">
          {!isEdit && isClaude && <CatalogHint what="hook" onOpen={onOpenCatalog} />}
          {!isEdit && <ToolPicker choice={choice} />}
          <ScopePicker
            scope={scope}
            onScope={setScope}
            project={project}
            onProject={setProject}
            projects={projects}
            allowProjectLocal={isClaude}
            paths={isClaude ? SETTINGS_PATHS : placesOf(owner, "hook")}
            unavailable={isEdit ? undefined : placesNotOffered(owner, "hook")}
            label={isEdit ? "Saved in" : "Save to"}
            locked={isEdit ? STAYS : undefined}
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="When it runs" required hint={eventInfo.summary}>
              {(id, describedBy) => (
                <Select id={id} aria-describedby={describedBy} value={event} onChange={(change) => chooseEvent(change.target.value)}>
                  {/* An event this version does not know is kept as it is, and offered so it can stay chosen. */}
                  {!known && option({ event })}
                  {isClaude ? (
                    <>
                      <optgroup label="Most used">{HOOK_EVENTS.slice(0, COMMON_EVENTS).map(option)}</optgroup>
                      <optgroup label="Every other event">{HOOK_EVENTS.slice(COMMON_EVENTS).map(option)}</optgroup>
                    </>
                  ) : (
                    events.map(option)
                  )}
                </Select>
              )}
            </Field>

            <div>
              <Field
                label={forTools ? "For tools matching" : "Only when matching"}
                hint={
                  !usesMatcher
                    ? "This event has nothing to match: it runs every time."
                    : forTools
                      ? "A regular expression on the tool's name. Empty means every tool."
                      : "A regular expression on what the event reports. Empty means every time."
                }
              >
                {(id, describedBy) => (
                  <Input
                    id={id}
                    aria-describedby={describedBy}
                    value={usesMatcher ? matcher : ""}
                    disabled={!usesMatcher}
                    onChange={(change) => setMatcher(change.target.value)}
                    placeholder={forTools ? "Every tool" : "Every time"}
                  />
                )}
              </Field>
              {forTools && isClaude && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {MATCHER_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      aria-pressed={matcher === preset.value}
                      onClick={() => setMatcher(preset.value)}
                      className={`h-6 rounded-md border px-2 text-[11px] transition-colors duration-150 ${
                        matcher === preset.value ? "border-primary bg-primary text-on-primary" : "border-line text-dim hover:text-fg"
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {handlers.length > 1 && (
            <div>
              <p className="mb-1 text-xs font-medium text-dim">What it does</p>
              <Segmented label="What the hook does" value={handlerType} onChange={setHandlerType} options={handlers} size="sm" />
            </div>
          )}

          <Field label={handler.field} required error={badUrl ? "A webhook address starts with http:// or https://." : null}>
            {(id, describedBy) => (
              <Textarea
                id={id}
                aria-describedby={describedBy}
                value={action}
                onChange={(change) => setAction(change.target.value)}
                rows={3}
                placeholder={handler.placeholder}
              />
            )}
          </Field>

          {hasHidden && (
            <p className="flex items-start gap-2 rounded-md bg-raised px-2.5 py-2 text-xs text-dim">
              <KeyRound size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span>
                Hidden values (<code className="text-fg">{MASK}</code>) stay as they are on disk. Type over one to replace it.
              </span>
            </p>
          )}

          <MoreOptions summary="Timeout and the settings entry">
            <Field label="Timeout in seconds" hint={`Leave empty for ${word}'s default.`} className="max-w-48">
              {(id, describedBy) => (
                <Input id={id} aria-describedby={describedBy} value={timeoutText} onChange={(change) => setTimeoutText(change.target.value)} inputMode="numeric" />
              )}
            </Field>
            {isClaude && (
            <div>
              <p className="mb-1 text-xs font-medium text-dim">{isEdit ? "The hook as it will stand in the settings file" : "What is merged into the settings file"}</p>
              <pre className="max-h-40 overflow-auto rounded-md border border-line bg-raised p-2.5 text-xs">{jsonPreview}</pre>
              <p className="mt-1 text-xs text-dim">
                {isEdit ? "Fields of this hook that the form does not show are kept, and so is every other key in the file." : "Every other key in the file stays as it is."}
              </p>
            </div>
            )}
          </MoreOptions>

          {isEdit && unchanged && <p className="text-xs text-dim">Nothing is changed yet.</p>}
        </div>
      )}
    </Dialog>
  );
}
