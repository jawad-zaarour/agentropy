import { describe, expect, it, vi } from "vitest";
import type { Workbench } from "../../app/workbench";
import type { Entity, Kind } from "../../lib/api";
import { entityActions, resumeCommandOf } from "./entityActions";

function item(kind: Kind, attrs: Record<string, unknown> = {}, more: Partial<Entity> = {}): Entity {
  return {
    id: `${kind}-1`,
    provider: "claude",
    kind,
    name: "One",
    description: null,
    scope: "project",
    project: null,
    source: { path: "/x/one", pointer: null },
    status: "active",
    consumers: [],
    sizeBytes: 0,
    modifiedMs: null,
    sensitive: false,
    attrs,
    ...more,
  };
}

function bench(): Workbench {
  return { tools: [], resume: vi.fn(), reveal: vi.fn(), showInMap: vi.fn(), showInList: vi.fn(), remove: vi.fn() } as unknown as Workbench;
}

describe("resuming a session", () => {
  it("takes the command the scan found", () => {
    expect(resumeCommandOf(item("session", { resumeCommand: "claude --resume abc" }))).toBe("claude --resume abc");
    expect(resumeCommandOf(item("session", { resumeCommand: "" }))).toBeNull();
    expect(resumeCommandOf(item("session", { resumeCommand: 3 }))).toBeNull();
    expect(resumeCommandOf(item("session"))).toBeNull();
    // Only sessions are resumed, whatever their attributes say.
    expect(resumeCommandOf(item("skill", { resumeCommand: "claude --resume abc" }))).toBeNull();
  });

  it("is the first action of a session that can be resumed, and opens it", () => {
    const workbench = bench();
    const session = item("session", { resumeCommand: "codex resume abc -C ." }, { provider: "codex" });
    const actions = entityActions(session, workbench, { place: "list" });
    expect(actions[0].label).toBe("Resume in terminal");
    actions[0].onSelect();
    expect(workbench.resume).toHaveBeenCalledWith(session);
  });

  it("is unavailable while the session is open, and says why", () => {
    for (const attrs of [{ openNow: true }, { stillBeingWritten: true }]) {
      const workbench = bench();
      const session = item("session", { resumeCommand: "agy --conversation abc", ...attrs }, { provider: "antigravity" });
      const [resume] = entityActions(session, workbench, { place: "list" });
      expect(resume.label).toBe("Resume in terminal");
      expect(resume.unavailable).toBe(true);
      expect(resume.hint).toMatch(/open now/);
      resume.onSelect();
      expect(workbench.resume).not.toHaveBeenCalled();
    }
  });

  it("is not offered when the session cannot be resumed", () => {
    const labels = entityActions(item("session"), bench(), { place: "list" }).map((action) => action.label);
    expect(labels).not.toContain("Resume in terminal");
  });
});
