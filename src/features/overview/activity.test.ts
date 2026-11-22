import { describe, expect, it } from "vitest";
import type { Entity } from "../../lib/api";
import { sampleInventory } from "../../lib/sample";
import { ACTIVITY_LEVELS, ACTIVITY_WEEKS, activitySummary, buildActivity, dayKey, dayLabel, dayName, levelOf, sessionSpan } from "./activity";

let serial = 0;

/** A session that ran from `start` to `end`, both given as local moments. */
function session(start: Date | null, end: Date | null, extra: Partial<Entity> = {}): Entity {
  serial += 1;
  return {
    id: `session:${serial}`,
    provider: "claude",
    kind: "session",
    scope: "project",
    name: `Session ${serial}`,
    description: null,
    source: { path: `/home/me/.claude/projects/app/${serial}.jsonl`, pointer: null },
    project: "/work/app",
    consumers: [],
    status: "active",
    sizeBytes: 1000,
    modifiedMs: end ? end.getTime() : null,
    sensitive: false,
    attrs: { started: start ? start.toISOString() : null, lastActivity: end ? end.toISOString() : null, userMessages: 5 },
    ...extra,
  };
}

// Local moments, so every assertion holds in whatever time zone the tests run.
const NOW = new Date(2026, 10, 22, 15, 30); // Sunday 22 November 2026
const at = (year: number, month: number, day: number, hour = 12, minute = 0) => new Date(year, month - 1, day, hour, minute);
const days = (grid: ReturnType<typeof buildActivity>) => grid.weeks.flat();
const find = (grid: ReturnType<typeof buildActivity>, key: string) => {
  const day = days(grid).find((item) => item.key === key);
  if (!day) {
    throw new Error(`no day ${key}`);
  }
  return day;
};

describe("the calendar's shape", () => {
  it("covers 26 whole weeks, Monday first, ending with the week of today", () => {
    const grid = buildActivity([], NOW.getTime());
    expect(grid.weeks).toHaveLength(ACTIVITY_WEEKS);
    for (const week of grid.weeks) {
      expect(week).toHaveLength(7);
      expect(new Date(week[0].startMs).getDay()).toBe(1);
    }
    const last = days(grid)[days(grid).length - 1];
    expect(last.key).toBe("2026-11-22");
    expect(days(grid)[0].key).toBe("2026-05-25");
    expect(grid.days).toBe(ACTIVITY_WEEKS * 7);
  });

  it("marks the rest of the current week as not yet come", () => {
    // A Wednesday: Thursday to Sunday are still ahead.
    const grid = buildActivity([], at(2026, 11, 18).getTime());
    const week = grid.weeks[grid.weeks.length - 1];
    expect(week.map((day) => day.future)).toEqual([false, false, false, true, true, true, true]);
    expect(grid.days).toBe(ACTIVITY_WEEKS * 7 - 4);
  });

  it.each([
    ["across the autumn clock change", at(2026, 11, 22)],
    ["across the spring clock change", at(2026, 5, 3)],
    ["across a new year", at(2027, 1, 9)],
  ])("never drops or repeats a day %s", (_label, now) => {
    const all = days(buildActivity([], now.getTime()));
    expect(new Set(all.map((day) => day.key)).size).toBe(all.length);
    all.forEach((day, index) => {
      // Each day begins at its first moment and ends where the next begins. That moment is
      // not always 00:00: where clocks go forward at midnight, the day starts at 01:00.
      const start = new Date(day.startMs);
      expect(day.key).toBe(dayKey(start));
      expect(dayKey(day.startMs - 1)).not.toBe(day.key);
      expect(dayKey(day.endMs - 1)).toBe(day.key);
      if (index > 0) {
        expect(all[index - 1].endMs).toBe(day.startMs);
        const before = new Date(all[index - 1].startMs);
        expect(dayKey(new Date(before.getFullYear(), before.getMonth(), before.getDate() + 1))).toBe(day.key);
      }
      expect(day.week).toBe(Math.floor(index / 7));
      expect(day.weekday).toBe(index % 7);
    });
  });

  it("names the months above the week they start in", () => {
    const grid = buildActivity([], NOW.getTime());
    // The calendar begins in the last week of May; its name would run into June's, so it is left out.
    expect(grid.months.map((month) => month.label)).toEqual(["Jun", "Jul", "Aug", "Sep", "Oct", "Nov"]);
    expect(grid.months[0].week).toBe(1);
    for (const month of grid.months) {
      expect(new Date(grid.weeks[month.week][0].startMs).getDate()).toBeLessThanOrEqual(7);
    }
  });
});

describe("an empty inventory", () => {
  const grid = buildActivity([], NOW.getTime());

  it("is a calendar of empty days", () => {
    expect(days(grid).every((day) => day.sessions === 0 && day.level === 0 && day.sessionIds.length === 0)).toBe(true);
    expect(grid.sessions).toBe(0);
    expect(grid.activeDays).toBe(0);
    expect(grid.busiest).toBeNull();
    expect(grid.legend).toEqual([]);
    expect(grid.oldestMs).toBeNull();
    expect(grid.earlier).toBe(0);
  });

  it("says so in words", () => {
    expect(activitySummary(grid)).toBe("No sessions in the last 26 weeks.");
    expect(dayLabel(find(grid, "2026-11-20"))).toBe("Fri 20 Nov 2026: no sessions");
  });

  it("ignores items that are not sessions", () => {
    const project = session(at(2026, 11, 20), at(2026, 11, 20), { kind: "project" });
    expect(buildActivity([project], NOW.getTime()).sessions).toBe(0);
  });
});

describe("putting sessions on days", () => {
  it("uses the local calendar day, so midnight is the boundary", () => {
    const late = session(at(2026, 11, 17, 23, 10), at(2026, 11, 17, 23, 50));
    const early = session(at(2026, 11, 18, 0, 5), at(2026, 11, 18, 0, 40));
    const grid = buildActivity([late, early], NOW.getTime());
    expect(find(grid, "2026-11-17").sessionIds).toEqual([late.id]);
    expect(find(grid, "2026-11-18").sessionIds).toEqual([early.id]);
    // The same answer the clock on this machine gives for the recorded moments.
    expect(find(grid, dayKey(Date.parse(String(late.attrs.started)))).sessions).toBe(1);
  });

  it("counts a session on its first and its last day, once in total, and on no day between", () => {
    const long = session(at(2026, 11, 10, 9), at(2026, 11, 13, 18));
    const grid = buildActivity([long], NOW.getTime());
    expect(find(grid, "2026-11-10").sessions).toBe(1);
    expect(find(grid, "2026-11-11").sessions).toBe(0);
    expect(find(grid, "2026-11-12").sessions).toBe(0);
    expect(find(grid, "2026-11-13").sessions).toBe(1);
    expect(grid.sessions).toBe(1);
    expect(grid.activeDays).toBe(2);
  });

  it("counts a session that began and ended on one day once", () => {
    const grid = buildActivity([session(at(2026, 11, 10, 9), at(2026, 11, 10, 18))], NOW.getTime());
    expect(find(grid, "2026-11-10")).toMatchObject({ sessions: 1, prompts: 5 });
    expect(grid.activeDays).toBe(1);
  });

  it("falls back to the file's modified time when the transcript gave no times", () => {
    const unread = session(null, null, { modifiedMs: at(2026, 11, 5, 8).getTime(), attrs: {} });
    const garbled = session(null, null, { modifiedMs: at(2026, 11, 6, 8).getTime(), attrs: { started: "not a date", lastActivity: 12 } });
    const nothing = session(null, null, { modifiedMs: null, attrs: {} });
    expect(sessionSpan(nothing)).toBeNull();
    const grid = buildActivity([unread, garbled, nothing], NOW.getTime());
    expect(find(grid, "2026-11-05").sessions).toBe(1);
    expect(find(grid, "2026-11-06").sessions).toBe(1);
    expect(grid.sessions).toBe(2);
  });

  it("leaves out sessions older than the calendar, and says how many", () => {
    const old = session(at(2026, 3, 2), at(2026, 3, 2, 14));
    const edge = session(at(2026, 5, 20), at(2026, 5, 25, 10));
    const grid = buildActivity([old, edge], NOW.getTime());
    expect(grid.earlier).toBe(1);
    expect(grid.sessions).toBe(1);
    // It ended on the calendar's first day, so it counts on that day only.
    expect(find(grid, "2026-05-25").sessions).toBe(1);
    expect(grid.activeDays).toBe(1);
    expect(grid.oldestMs).toBe(at(2026, 3, 2).getTime());
  });

  it("finds the busiest day and the project most of its sessions belong to", () => {
    const sessions = [
      session(at(2026, 11, 3, 9), at(2026, 11, 3, 10), { project: "/work/app" }),
      session(at(2026, 11, 3, 11), at(2026, 11, 3, 12), { project: "/work/site" }),
      session(at(2026, 11, 3, 13), at(2026, 11, 3, 14), { project: "/work/site" }),
      session(at(2026, 11, 4, 9), at(2026, 11, 4, 10), { project: "/work/app" }),
    ];
    const grid = buildActivity(sessions, NOW.getTime());
    expect(grid.busiest?.key).toBe("2026-11-03");
    expect(find(grid, "2026-11-03")).toMatchObject({ sessions: 3, prompts: 15, topProject: "/work/site", level: ACTIVITY_LEVELS });
    expect(find(grid, "2026-11-04").level).toBe(2);
    expect(activitySummary(grid)).toBe("4 sessions on 2 days of the last 182. Busiest: Tue 3 Nov 2026, with 3 sessions.");
    expect(dayLabel(find(grid, "2026-11-03"))).toBe("Tue 3 Nov 2026: 3 sessions, 15 prompts in them");
    expect(dayLabel(find(grid, "2026-11-04"))).toBe("Wed 4 Nov 2026: 1 session, 5 prompts in it");
  });
});

describe("levels and the legend", () => {
  it("gives the busiest day the top level and an empty day none", () => {
    expect(levelOf(0, 9)).toBe(0);
    expect(levelOf(3, 0)).toBe(0);
    expect(levelOf(9, 9)).toBe(ACTIVITY_LEVELS);
    expect(levelOf(1, 1)).toBe(ACTIVITY_LEVELS);
    expect(levelOf(1, 9)).toBe(1);
  });

  it.each([1, 2, 3, 4, 5, 9, 40])("the legend covers every count up to %i without a gap", (most) => {
    const sessions = Array.from({ length: most }, (_, index) => session(at(2026, 11, 3, 1 + (index % 20)), at(2026, 11, 3, 2 + (index % 20))));
    const { legend } = buildActivity(sessions, NOW.getTime());
    expect(legend[0].from).toBe(1);
    expect(legend[legend.length - 1].to).toBe(most);
    expect(legend[legend.length - 1].level).toBe(ACTIVITY_LEVELS);
    legend.forEach((step, index) => {
      expect(step.from).toBeLessThanOrEqual(step.to);
      if (index > 0) {
        expect(step.from).toBe(legend[index - 1].to + 1);
        expect(step.level).toBeGreaterThan(legend[index - 1].level);
      }
    });
  });
});

describe("on the sample data", () => {
  const inventory = sampleInventory();
  const grid = buildActivity(inventory.entities, inventory.scannedAtMs);

  it("shows work spread over several weeks", () => {
    const weeksWithWork = grid.weeks.filter((week) => week.some((day) => day.sessions > 0)).length;
    expect(weeksWithWork).toBeGreaterThanOrEqual(8);
    expect(grid.legend.length).toBeGreaterThanOrEqual(3);
    expect(grid.earlier).toBe(0);
  });

  it("accounts for every session", () => {
    expect(grid.sessions).toBe(inventory.entities.filter((entity) => entity.kind === "session").length);
    expect(dayName({ startMs: grid.oldestMs ?? 0 })).toMatch(/2026$/);
  });
});
