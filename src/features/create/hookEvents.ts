// The moments a hook can run at.
//
// The names are the events in Claude Code's hooks reference
// (https://code.claude.com/docs/en/hooks, read 2026-11-22), the same list the
// core accepts (`HOOK_EVENTS` in `crates/core/src/providers/claude/hooks.rs`);
// a test keeps the two in step. They are in the order they are offered: the
// ones most hooks are written for first, then the rest as the reference
// lists them.
// Pure: no React, no DOM.

export interface HookEvent {
  event: string;
  /**
   * When it fires, in a sentence. For the less common events this says no
   * more than the name does: the reference has what each one receives.
   */
  summary: string;
  /**
   * What the matcher is compared with: a tool's name, something else the
   * event reports, or nothing at all (the matcher is ignored).
   */
  matches: "tool" | "other" | "nothing";
}

/** How many events lead the list as the most used. */
export const COMMON_EVENTS = 6;

export const HOOK_EVENTS: HookEvent[] = [
  { event: "PreToolUse", summary: "Before Claude runs a tool. Can approve, deny or inspect the call.", matches: "tool" },
  { event: "PostToolUse", summary: "Right after a tool call succeeds. Good for formatters and linters.", matches: "tool" },
  { event: "UserPromptSubmit", summary: "When you send a prompt, before Claude reads it.", matches: "nothing" },
  { event: "Stop", summary: "When Claude finishes answering. Good for checking that tests pass.", matches: "nothing" },
  { event: "SessionStart", summary: "When a session starts or resumes. Good for adding context.", matches: "other" },
  { event: "Notification", summary: "When Claude Code sends a notification.", matches: "other" },

  { event: "Setup", summary: "When Claude Code sets a project up.", matches: "other" },
  { event: "SessionEnd", summary: "When a session ends.", matches: "other" },
  { event: "UserPromptExpansion", summary: "When a prompt you sent is expanded.", matches: "other" },
  { event: "PermissionRequest", summary: "When Claude asks for permission to run a tool.", matches: "tool" },
  { event: "PermissionDenied", summary: "When permission to run a tool was denied.", matches: "tool" },
  { event: "PostToolUseFailure", summary: "When a tool call fails.", matches: "tool" },
  { event: "PostToolBatch", summary: "After a batch of tool calls.", matches: "other" },
  { event: "MessageDisplay", summary: "When a message is displayed.", matches: "other" },
  { event: "SubagentStart", summary: "When a subagent starts.", matches: "other" },
  { event: "SubagentStop", summary: "When a subagent finishes.", matches: "other" },
  { event: "TaskCreated", summary: "When a task is created.", matches: "other" },
  { event: "TaskCompleted", summary: "When a task is completed.", matches: "other" },
  { event: "TeammateIdle", summary: "When a teammate agent becomes idle.", matches: "other" },
  { event: "StopFailure", summary: "When Claude's turn ends in a failure.", matches: "other" },
  { event: "InstructionsLoaded", summary: "When an instruction file such as CLAUDE.md is loaded.", matches: "other" },
  { event: "ConfigChange", summary: "When a configuration file changes during a session.", matches: "other" },
  { event: "CwdChanged", summary: "When the working directory changes.", matches: "other" },
  { event: "DirectoryAdded", summary: "When a directory is added to the session.", matches: "other" },
  { event: "FileChanged", summary: "When a watched file changes.", matches: "other" },
  { event: "WorktreeCreate", summary: "When a worktree is created.", matches: "other" },
  { event: "WorktreeRemove", summary: "When a worktree is removed.", matches: "other" },
  { event: "PreCompact", summary: "Right before the conversation is compacted.", matches: "other" },
  { event: "PostCompact", summary: "Right after the conversation is compacted.", matches: "other" },
  { event: "PreModelSwitch", summary: "Before the model is switched.", matches: "other" },
  { event: "PostModelSwitch", summary: "After the model is switched.", matches: "other" },
  { event: "Elicitation", summary: "When an MCP server asks you for input.", matches: "other" },
  { event: "ElicitationResult", summary: "When the answer to an MCP server's request is returned.", matches: "other" },
];

/**
 * The events of a tool other than Claude Code, from the names the core gives.
 * Little is claimed about them: when one fires is in the tool's own reference.
 * An event about a tool takes the tool's name as its matcher. Antigravity's
 * other events take no matcher at all.
 */
export function eventsOf(toolId: string, toolName: string, names: string[]): HookEvent[] {
  return names.map((event) => ({
    event,
    summary: `A moment of a ${toolName} session. Its reference says what the hook is given.`,
    matches: /Tool/.test(event) ? "tool" : toolId === "antigravity" ? "nothing" : "other",
  }));
}

/**
 * What is known about an event. One that is not in the list (a newer Claude
 * Code, a hand-edited settings file) is taken as it is: its matcher is kept
 * and nothing is claimed about it.
 */
export function hookEvent(event: string): HookEvent {
  return (
    HOOK_EVENTS.find((item) => item.event === event) ?? {
      event,
      summary: "This version of agentropy does not know this event. It is kept as long as you do not change it.",
      matches: "other",
    }
  );
}
