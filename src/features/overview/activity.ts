// When sessions happened, day by day. Pure: no React, no DOM.
//
// The scan records two moments for a session: its first and its last
// transcript record. That is all there is to go on, so a session counts on the
// day it started and on the day it was last active, and on no day in between.
// Days are calendar days in the local time zone, the ones the user lived.

import type { Entity } from "../../lib/api";
import { plural } from "../../lib/format";

/** How far back the calendar goes. */
export const ACTIVITY_WEEKS = 26;
/** How many steps of "busy" a day can show, above "nothing". */
export const ACTIVITY_LEVELS = 4;

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export interface ActivityDay {
  /** The local calendar date, `YYYY-MM-DD`. */
  key: string;
  /** The first moment of the day and of the next day, local time. A filter for "this day" is `startMs <= t < endMs`. */
  startMs: number;
  endMs: number;
  /** The column (0 is the oldest week) and the row (0 is Monday) the day sits in. */
  week: number;
  weekday: number;
  /** True for the days of the current week that have not come yet. */
  future: boolean;
  /** The sessions that started or were last active on this day. */
  sessionIds: string[];
  sessions: number;
  /** Prompts typed in those sessions, over their whole length: the split by day is not recorded. */
  prompts: number;
  /** The project most of those sessions belong to, by project key. */
  topProject: string | null;
  /** 0 for a day without sessions, then 1 up to `ACTIVITY_LEVELS`. */
  level: number;
}

export interface LegendStep {
  level: number;
  /** The fewest and the most sessions a day at this level has. */
  from: number;
  to: number;
}

export interface ActivityGrid {
  /** One list per week, oldest first; each holds seven days, Monday first. */
  weeks: ActivityDay[][];
  /** Where a month's name goes: above the first week that starts in it. */
  months: { week: number; label: string }[];
  /** What each level stands for. Levels no day reaches are left out. */
  legend: LegendStep[];
  /** How many days the calendar covers, up to and including today. */
  days: number;
  /** Days with at least one session. */
  activeDays: number;
  /** Sessions with a day in the calendar, each counted once. */
  sessions: number;
  /** The day with the most sessions; the latest one when several tie. */
  busiest: ActivityDay | null;
  /** Sessions on disk that are older than the calendar goes back. */
  earlier: number;
  /** When the oldest session on disk started, whether the calendar reaches it or not. */
  oldestMs: number | null;
}

function two(value: number): string {
  return value.toString().padStart(2, "0");
}

/** The local calendar date of a moment, `YYYY-MM-DD`. */
export function dayKey(moment: Date | number): string {
  const date = typeof moment === "number" ? new Date(moment) : moment;
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** `Tue 17 Nov 2026`. */
export function dayName(day: Pick<ActivityDay, "startMs">): string {
  const date = new Date(day.startMs);
  return `${WEEKDAYS[(date.getDay() + 6) % 7]} ${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

export function weekdayName(weekday: number): string {
  return WEEKDAYS[weekday] ?? "";
}

function parseTime(value: unknown): number | null {
  if (typeof value !== "string") {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * When a session started and when it was last active. The file's modified
 * time stands in when the transcript could not be read.
 */
export function sessionSpan(session: Entity): { startMs: number; endMs: number } | null {
  const end = parseTime(session.attrs.lastActivity) ?? session.modifiedMs;
  const start = parseTime(session.attrs.started) ?? end;
  if (start === null || end === null || !Number.isFinite(start) || !Number.isFinite(end)) {
    return null;
  }
  return { startMs: Math.min(start, end), endMs: Math.max(start, end) };
}

/** How busy a day is, from 0 (nothing) to `ACTIVITY_LEVELS`, measured against the busiest day. */
export function levelOf(sessions: number, most: number): number {
  if (sessions <= 0 || most <= 0) {
    return 0;
  }
  return Math.min(ACTIVITY_LEVELS, Math.ceil((sessions / most) * ACTIVITY_LEVELS));
}

/**
 * The calendar of the last `weeks` weeks, ending with the week `nowMs` is in.
 * Days are stepped by calendar date, not by 24 hours, so a clock change never
 * drops or repeats a day.
 */
export function buildActivity(entities: Entity[], nowMs: number, weeks: number = ACTIVITY_WEEKS): ActivityGrid {
  const now = new Date(nowMs);
  const todayKey = dayKey(now);
  const sinceMonday = (now.getDay() + 6) % 7;
  const first = { year: now.getFullYear(), month: now.getMonth(), date: now.getDate() - sinceMonday - (weeks - 1) * 7 };
  const at = (offset: number) => new Date(first.year, first.month, first.date + offset);

  const all: ActivityDay[] = [];
  const byKey = new Map<string, ActivityDay>();
  for (let offset = 0; offset < weeks * 7; offset += 1) {
    const start = at(offset);
    const day: ActivityDay = {
      key: dayKey(start),
      startMs: start.getTime(),
      endMs: at(offset + 1).getTime(),
      week: Math.floor(offset / 7),
      weekday: offset % 7,
      future: false,
      sessionIds: [],
      sessions: 0,
      prompts: 0,
      topProject: null,
      level: 0,
    };
    all.push(day);
    byKey.set(day.key, day);
  }
  // Dates as text sort in calendar order, so "after today" is a plain comparison.
  for (const day of all) {
    day.future = day.key > todayKey;
  }

  const projectsOf = new Map<ActivityDay, Map<string, number>>();
  const counted = new Set<string>();
  let earlier = 0;
  let oldestMs: number | null = null;
  for (const session of entities) {
    if (session.kind !== "session") {
      continue;
    }
    const span = sessionSpan(session);
    if (span === null) {
      continue;
    }
    oldestMs = oldestMs === null ? span.startMs : Math.min(oldestMs, span.startMs);
    if (span.endMs < all[0].startMs) {
      earlier += 1;
      continue;
    }
    const prompts = typeof session.attrs.userMessages === "number" ? session.attrs.userMessages : 0;
    for (const key of new Set([dayKey(span.startMs), dayKey(span.endMs)])) {
      const day = byKey.get(key);
      if (!day || day.future) {
        continue;
      }
      day.sessionIds.push(session.id);
      day.sessions += 1;
      day.prompts += prompts;
      counted.add(session.id);
      if (session.project !== null) {
        const projects = projectsOf.get(day) ?? new Map<string, number>();
        projects.set(session.project, (projects.get(session.project) ?? 0) + 1);
        projectsOf.set(day, projects);
      }
    }
  }

  let busiest: ActivityDay | null = null;
  for (const day of all) {
    if (day.sessions > 0 && (busiest === null || day.sessions >= busiest.sessions)) {
      busiest = day;
    }
    const projects = projectsOf.get(day);
    if (projects) {
      // The most sessions wins; on a tie, the name that sorts first, so the answer never flickers.
      day.topProject = [...projects.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
    }
  }
  const most = busiest?.sessions ?? 0;
  for (const day of all) {
    day.level = levelOf(day.sessions, most);
  }

  const legend: LegendStep[] = [];
  for (let count = 1; count <= most; count += 1) {
    const level = levelOf(count, most);
    const step = legend[legend.length - 1];
    if (step && step.level === level) {
      step.to = count;
    } else {
      legend.push({ level, from: count, to: count });
    }
  }

  const grid: ActivityDay[][] = [];
  for (let week = 0; week < weeks; week += 1) {
    grid.push(all.slice(week * 7, week * 7 + 7));
  }

  const months: { week: number; label: string }[] = [];
  grid.forEach((days, week) => {
    const month = new Date(days[0].startMs).getMonth();
    const before = week === 0 ? -1 : new Date(grid[week - 1][0].startMs).getMonth();
    if (month !== before) {
      months.push({ week, label: MONTHS[month] });
    }
  });
  // A month that starts in the second or third column would print over the first label.
  if (months.length > 1 && months[1].week < 3) {
    months.shift();
  }

  return {
    weeks: grid,
    months,
    legend,
    days: all.filter((day) => !day.future).length,
    activeDays: all.filter((day) => day.sessions > 0).length,
    sessions: counted.size,
    busiest,
    earlier,
    oldestMs,
  };
}

/** What a day's cell says: `Tue 17 Nov 2026: 3 sessions, 41 prompts in them`. */
export function dayLabel(day: ActivityDay): string {
  const name = dayName(day);
  if (day.future) {
    return `${name}: not yet`;
  }
  if (day.sessions === 0) {
    return `${name}: no sessions`;
  }
  return `${name}: ${plural(day.sessions, "session")}, ${plural(day.prompts, "prompt")} in ${day.sessions === 1 ? "it" : "them"}`;
}

/** The calendar in one sentence, for readers who do not see the grid. */
export function activitySummary(grid: ActivityGrid): string {
  if (grid.sessions === 0 || grid.busiest === null) {
    return `No sessions in the last ${grid.weeks.length} weeks.`;
  }
  const active = `${plural(grid.sessions, "session")} on ${plural(grid.activeDays, "day")} of the last ${grid.days}.`;
  return `${active} Busiest: ${dayName(grid.busiest)}, with ${plural(grid.busiest.sessions, "session")}.`;
}
