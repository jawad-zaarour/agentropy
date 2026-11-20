import { useMemo, useState } from "react";
import { ActionButton, Dialog } from "../../components/ui/Dialog";
import type { Change, Entity, HookHandlerType, Scope } from "../../lib/api";
import { extractProjects } from "./builders";
import { ScopePicker } from "./ScopePicker";

interface HookModalProps {
  entities: Entity[];
  initialProject?: string | null;
  onOpenCatalog?: () => void;
  onClose: () => void;
  onSubmit: (title: string, subject: string, change: Change) => void;
}

const HOOK_EVENTS: { event: string; summary: string; usesMatcher: boolean }[] = [
  { event: "PreToolUse", summary: "Runs before Claude executes a tool call (can approve, deny, or inspect input).", usesMatcher: true },
  { event: "PostToolUse", summary: "Runs immediately after a tool call succeeds (ideal for formatters & linters).", usesMatcher: true },
  { event: "PostToolUseFailure", summary: "Runs when a tool call fails.", usesMatcher: true },
  { event: "PermissionRequest", summary: "Runs when Claude asks permission to run a tool.", usesMatcher: true },
  { event: "UserPromptSubmit", summary: "Runs when you submit a prompt, before Claude processes it.", usesMatcher: false },
  { event: "Stop", summary: "Runs when Claude finishes responding (e.g. verify tests pass before stopping).", usesMatcher: false },
  { event: "SessionStart", summary: "Runs when a session starts or resumes (inject git/context info).", usesMatcher: true },
  { event: "SessionEnd", summary: "Runs when a session terminates.", usesMatcher: true },
  { event: "SubagentStart", summary: "Runs when a subagent is spawned.", usesMatcher: true },
  { event: "SubagentStop", summary: "Runs when a subagent finishes.", usesMatcher: true },
  { event: "Notification", summary: "Runs when Claude Code sends a desktop/status notification.", usesMatcher: true },
  { event: "PreCompact", summary: "Runs right before conversation context compaction.", usesMatcher: true },
];

const MATCHER_PRESETS = [
  { label: "ALL (*)", value: "" },
  { label: "Bash", value: "Bash" },
  { label: "Edit|Write", value: "Edit|Write" },
  { label: "Read|Edit|Write", value: "Read|Edit|Write" },
  { label: "MCP Tools", value: "mcp__.*" },
];

const HANDLER_TYPES: { value: HookHandlerType; label: string; fieldLabel: string; placeholder: string }[] = [
  {
    value: "command",
    label: "COMMAND (SHELL)",
    fieldLabel: "SHELL COMMAND *",
    placeholder: "e.g. npx prettier --write .",
  },
  {
    value: "agent",
    label: "AGENT VERIFIER",
    fieldLabel: "VERIFICATION PROMPT *",
    placeholder: "Verify that unit tests pass for any modified files before concluding.",
  },
  {
    value: "prompt",
    label: "LLM PROMPT",
    fieldLabel: "EVALUATION PROMPT *",
    placeholder: "Check whether the response satisfies all user acceptance criteria.",
  },
  {
    value: "http",
    label: "HTTP WEBHOOK",
    fieldLabel: "WEBHOOK URL *",
    placeholder: "https://localhost:8080/hooks/claude",
  },
];

export function HookModal({ entities, initialProject = null, onOpenCatalog, onClose, onSubmit }: HookModalProps) {
  const projects = useMemo(() => extractProjects(entities), [entities]);
  const [scope, setScope] = useState<Scope>(initialProject ? "project" : "user");
  const [project, setProject] = useState<string>(initialProject ?? projects[0]?.key ?? "");
  const [event, setEvent] = useState("PreToolUse");
  const [matcher, setMatcher] = useState("Bash");
  const [handlerType, setHandlerType] = useState<HookHandlerType>("command");
  const [action, setAction] = useState("");
  const [timeoutText, setTimeoutText] = useState("15");

  const eventInfo = HOOK_EVENTS.find((item) => item.event === event) ?? HOOK_EVENTS[0];
  const handlerInfo = HANDLER_TYPES.find((item) => item.value === handlerType) ?? HANDLER_TYPES[0];

  const parsedTimeout = useMemo(() => {
    const trimmed = timeoutText.trim();
    if (!trimmed) return null;
    const n = Number.parseInt(trimmed, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [timeoutText]);

  const trimmedMatcher = eventInfo.usesMatcher ? matcher.trim() : "";
  const canSubmit =
    action.trim().length > 0 &&
    (handlerType !== "http" || action.trim().startsWith("http://") || action.trim().startsWith("https://")) &&
    (scope === "user" || project !== "");

  const jsonPreview = useMemo(() => {
    const leaf: Record<string, unknown> = { type: handlerType };
    if (handlerType === "command") leaf.command = action.trim() || "<command>";
    else if (handlerType === "http") leaf.url = action.trim() || "https://...";
    else leaf.prompt = action.trim() || "<prompt>";
    if (parsedTimeout !== null) leaf.timeout = parsedTimeout;

    const group: Record<string, unknown> = {};
    if (trimmedMatcher) group.matcher = trimmedMatcher;
    group.hooks = [leaf];
    return JSON.stringify({ hooks: { [event]: [group] } }, null, 2);
  }, [event, trimmedMatcher, handlerType, action, parsedTimeout]);

  function handleSubmit() {
    if (!canSubmit) return;
    const label = trimmedMatcher ? `${event} [${trimmedMatcher}]` : event;
    onSubmit("Add hook", label, {
      change: "create-hook",
      input: {
        scope,
        project: scope === "user" ? null : project,
        event,
        matcher: trimmedMatcher,
        handlerType,
        action: action.trim(),
        timeout: parsedTimeout,
      },
    });
  }

  return (
    <Dialog title="New Hook" onClose={onClose}>
      <div className="space-y-3 text-xs">
        {onOpenCatalog && (
          <div className="flex flex-wrap items-center justify-between gap-2 border border-line bg-raised px-3 py-2">
            <span className="font-sans text-xs text-dim">
              Want to search community hooks on the web or GitHub?
            </span>
            <button
              type="button"
              onClick={onOpenCatalog}
              className="border border-fg bg-bg px-2 py-0.5 text-xs font-semibold text-fg hover:bg-fg hover:text-bg"
            >
              SEARCH &amp; INSTALL HOOKS…
            </button>
          </div>
        )}

        <ScopePicker
          scope={scope}
          onScope={setScope}
          project={project}
          onProject={setProject}
          projects={projects}
          allowProjectLocal
          labels={{
            user: "ALL PROJECTS (~/.claude/settings.json)",
            project: "PROJECT SHARED (.claude/settings.json)",
            projectLocal: "PROJECT LOCAL (.claude/settings.local.json)",
          }}
        />

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-dim">LIFECYCLE EVENT *</span>
            <select
              value={event}
              onChange={(e) => setEvent(e.target.value)}
              className="w-full border border-line bg-raised px-2 py-1.5 text-xs text-fg"
            >
              {HOOK_EVENTS.map((item) => (
                <option key={item.event} value={item.event}>
                  {item.event}
                </option>
              ))}
            </select>
            <span className="mt-1 block font-sans text-[11px] text-dim">{eventInfo.summary}</span>
          </label>

          <div className="block">
            <label className="block">
              <span className="mb-1 block text-dim">
                TOOL / EVENT MATCHER REGEX {eventInfo.usesMatcher ? "(EMPTY = ALL)" : "(NOT USED BY THIS EVENT)"}
              </span>
              <input
                value={eventInfo.usesMatcher ? matcher : ""}
                disabled={!eventInfo.usesMatcher}
                onChange={(e) => setMatcher(e.target.value)}
                placeholder="e.g. Bash or Edit|Write"
                spellCheck={false}
                className="w-full border border-line bg-raised px-2 py-1 text-sm text-fg disabled:opacity-50"
              />
            </label>
            {eventInfo.usesMatcher && (
              <div className="mt-1 flex flex-wrap gap-1">
                {MATCHER_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setMatcher(preset.value)}
                    className={`border px-1.5 py-0.5 text-[11px] ${
                      matcher === preset.value ? "border-fg bg-fg text-bg font-semibold" : "border-line text-dim hover:text-fg"
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <span className="mb-1 block text-dim">HANDLER TYPE</span>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Hook handler type">
              {HANDLER_TYPES.map((item) => {
                const active = handlerType === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setHandlerType(item.value)}
                    className={`border px-2 py-1 ${
                      active ? "border-fg bg-fg font-semibold text-bg" : "border-line bg-raised text-dim hover:text-fg"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>

          <label className="block">
            <span className="mb-1 block text-dim">TIMEOUT SECONDS (OPTIONAL)</span>
            <input
              value={timeoutText}
              onChange={(e) => setTimeoutText(e.target.value)}
              inputMode="numeric"
              placeholder="15"
              className="w-full border border-line bg-raised px-2 py-1 text-xs text-fg"
            />
          </label>
        </div>

        <label className="block">
          <span className="mb-1 block text-dim">{handlerInfo.fieldLabel}</span>
          <textarea
            value={action}
            onChange={(e) => setAction(e.target.value)}
            rows={3}
            spellCheck={false}
            placeholder={handlerInfo.placeholder}
            className="w-full border border-line bg-raised p-2 font-mono text-[13px] text-fg"
          />
        </label>

        <div>
          <span className="mb-1 block text-dim">SETTINGS.JSON MERGE PREVIEW (EXISTING KEYS PRESERVED)</span>
          <pre className="max-h-36 overflow-auto border border-line bg-raised p-2 font-mono text-[11px] text-dim">
            {jsonPreview}
          </pre>
        </div>

        <div className="flex justify-end gap-3 pt-2">
          <ActionButton onClick={onClose}>CANCEL</ActionButton>
          <ActionButton disabled={!canSubmit} onClick={handleSubmit}>
            REVIEW &amp; ADD HOOK
          </ActionButton>
        </div>
      </div>
    </Dialog>
  );
}
