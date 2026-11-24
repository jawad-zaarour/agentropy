import { describe, expect, it } from "vitest";
// The core's own list, read from its source: the dialog must offer exactly what the core accepts.
import coreSource from "../../../crates/core/src/providers/claude/hooks.rs?raw";
import kitSource from "../../../crates/core/src/providers/kit/hooks.rs?raw";
import { COMMON_EVENTS, eventsOf, HOOK_EVENTS, hookEvent } from "./hookEvents";

function coreEvents(): string[] {
  const list = /pub const HOOK_EVENTS: &\[&str\] = &\[([\s\S]*?)\];/.exec(coreSource);
  if (!list) {
    throw new Error("HOOK_EVENTS was not found in hooks.rs");
  }
  return [...list[1].matchAll(/"([A-Za-z]+)"/g)].map((match) => match[1]);
}

describe("hook events", () => {
  it("are the events the core accepts, no more and no fewer", () => {
    const core = coreEvents();
    expect(core.length).toBeGreaterThan(30);
    expect([...HOOK_EVENTS.map((item) => item.event)].sort()).toEqual([...core].sort());
  });

  it("are listed once each, the most used first", () => {
    const names = HOOK_EVENTS.map((item) => item.event);
    expect(new Set(names).size).toBe(names.length);
    expect(names.slice(0, COMMON_EVENTS)).toEqual(["PreToolUse", "PostToolUse", "UserPromptSubmit", "Stop", "SessionStart", "Notification"]);
    for (const item of HOOK_EVENTS) {
      expect(item.summary.length).toBeGreaterThan(10);
    }
  });

  it("of another tool come from the core, with what little can be said of them", () => {
    // The names the core gives for Antigravity, read from its source.
    const block = /pub\(crate\) const ANTIGRAVITY: Flavor = Flavor \{[\s\S]*?events: &\[([\s\S]*?)\]/.exec(kitSource);
    const names = [...(block?.[1] ?? "").matchAll(/"([A-Za-z]+)"/g)].map((match) => match[1]);
    expect(names).toContain("PreToolUse");
    const events = eventsOf("antigravity", "Antigravity", names);
    expect(events.map((item) => item.event)).toEqual(names);
    // Only the moments about a tool take a matcher there; in the other tools every moment may.
    expect(Object.fromEntries(events.map((item) => [item.event, item.matches]))).toMatchObject({ PreToolUse: "tool", PostToolUse: "tool", Stop: "nothing", SessionStart: "nothing" });
    expect(eventsOf("gemini", "Gemini CLI", ["BeforeTool", "SessionStart"]).map((item) => item.matches)).toEqual(["tool", "other"]);
    expect(events[0].summary).toContain("Antigravity");
  });

  it("keep an event they do not know, with its matcher", () => {
    const unknown = hookEvent("SomethingNew");
    expect(unknown.event).toBe("SomethingNew");
    expect(unknown.matches).toBe("other");
    expect(hookEvent("Stop").matches).toBe("nothing");
    expect(hookEvent("PreToolUse").matches).toBe("tool");
  });
});
