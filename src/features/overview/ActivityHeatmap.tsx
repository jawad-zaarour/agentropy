import { CalendarDays } from "lucide-react";
import { type KeyboardEvent, useId, useMemo, useRef, useState } from "react";
import { Card, EmptyState } from "../../components/ui/Card";
import type { Entity } from "../../lib/api";
import { formatCount, plural } from "../../lib/format";
import { ACTIVITY_LEVELS, ACTIVITY_WEEKS, type ActivityDay, activitySummary, buildActivity, dayLabel, dayName, weekdayName } from "./activity";

interface ActivityHeatmapProps {
  entities: Entity[];
  /** The moment the calendar ends at: the time of the scan. */
  nowMs: number;
  /** When given, a day with sessions can be chosen (click, Enter or Space). */
  onSelectDay?: (day: ActivityDay) => void;
  /** Claude Code's sessions are among those counted: it is the tool that deletes its old ones by itself. */
  withClaude?: boolean;
  className?: string;
}

/** The side of a day's square, and the gap between squares, in pixels. */
const CELL = 14;
const GAP = 3;
/**
 * How large the mark inside a square is, by level. Busier days get a larger
 * mark in the same strong colour, so the steps read by size as well as by
 * colour, in both themes and without colour vision.
 */
const MARK = [0, 5, 8, 11, CELL];
/** The width of the weekday names, and of the whole calendar with them. */
const NAMES = 32;
const WIDTH = NAMES + GAP + ACTIVITY_WEEKS * (CELL + GAP) - GAP;

function Mark({ level }: { level: number }) {
  const size = MARK[Math.min(level, ACTIVITY_LEVELS)];
  return (
    <span aria-hidden="true" className="grid shrink-0 place-items-center rounded-[3px] bg-raised shadow-[inset_0_0_0_1px_var(--line)]" style={{ width: CELL, height: CELL }}>
      {size > 0 && <span className="block rounded-[2px] bg-accent" style={{ width: size, height: size }} />}
    </span>
  );
}

/**
 * Sessions per day over the last half year, as a calendar: one column per
 * week, one square per day. The same facts are written out in a sentence, in
 * the legend and in each square's name.
 */
export function ActivityHeatmap({ entities, nowMs, onSelectDay, withClaude = true, className = "" }: ActivityHeatmapProps) {
  const grid = useMemo(() => buildActivity(entities, nowMs), [entities, nowMs]);
  const projectNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const entity of entities) {
      if (entity.kind === "project" && entity.project !== null) {
        names.set(entity.project, entity.name);
      }
    }
    return names;
  }, [entities]);
  const anySession = useMemo(() => entities.some((entity) => entity.kind === "session"), [entities]);

  const today = useMemo(() => {
    const days = grid.weeks.flat().filter((day) => !day.future);
    return days[days.length - 1] ?? null;
  }, [grid]);
  /** The square the arrow keys are on. It starts on today. */
  const [cursor, setCursor] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState<ActivityDay | null>(null);
  const cells = useRef(new Map<string, HTMLSpanElement>());
  const summaryId = useId();

  const cursorDay = grid.weeks.flat().find((day) => day.key === cursor && !day.future) ?? today;
  const shown = hovered ?? (focused ? cursorDay : null);
  const summary = activitySummary(grid);

  function move(to: ActivityDay | undefined) {
    if (!to || to.future) {
      return;
    }
    setCursor(to.key);
    cells.current.get(to.key)?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!cursorDay) {
      return;
    }
    const { week, weekday } = cursorDay;
    const row = grid.weeks.map((days) => days[weekday]).filter((day) => !day.future);
    const steps: Record<string, () => ActivityDay | undefined> = {
      ArrowLeft: () => grid.weeks[week - 1]?.[weekday],
      ArrowRight: () => grid.weeks[week + 1]?.[weekday],
      ArrowUp: () => grid.weeks[week][weekday - 1],
      ArrowDown: () => grid.weeks[week][weekday + 1],
      Home: () => (event.ctrlKey ? grid.weeks[0][0] : row[0]),
      End: () => (event.ctrlKey ? (today ?? undefined) : row[row.length - 1]),
    };
    const step = steps[event.key];
    if (step) {
      event.preventDefault();
      move(step());
    } else if ((event.key === "Enter" || event.key === " ") && onSelectDay && cursorDay.sessions > 0) {
      event.preventDefault();
      onSelectDay(cursorDay);
    }
  }

  const first = grid.weeks[0][0];
  const span = `${dayName(first)} to ${today ? dayName(today) : dayName(first)}`;
  const oldest = grid.oldestMs === null ? null : dayName({ startMs: grid.oldestMs });

  return (
    <Card title="Activity" icon={CalendarDays} description={`Sessions per day, last ${ACTIVITY_WEEKS} weeks`} className={className}>
      {!anySession ? (
        <EmptyState icon={CalendarDays} title="No sessions yet">
          Run one of your AI tools in a folder, then rescan. Each day you work shows up here.
        </EmptyState>
      ) : (
        <div className="flex flex-wrap items-start gap-x-10 gap-y-4 p-4">
          {/* As wide as the calendar and no wider, so the line under it never pushes the text beside it around. */}
          <div className="max-w-full min-w-0" style={{ width: WIDTH }}>
            <div className="overflow-x-auto pb-1">
              <div className="w-max">
                <div aria-hidden="true" className="relative mb-1 h-4 text-[11px] text-dim" style={{ marginLeft: NAMES + GAP }}>
                  {grid.months.map((month) => (
                    <span key={`${month.week}-${month.label}`} className="absolute top-0" style={{ left: month.week * (CELL + GAP) }}>
                      {month.label}
                    </span>
                  ))}
                </div>
                <div
                  role="grid"
                  aria-label={`Sessions per day, ${span}`}
                  aria-describedby={summaryId}
                  onKeyDown={onKeyDown}
                  onFocus={() => setFocused(true)}
                  onBlur={() => setFocused(false)}
                  onMouseLeave={() => setHovered(null)}
                  className="flex flex-col"
                  style={{ gap: GAP }}
                >
                  {Array.from({ length: 7 }, (_, weekday) => (
                    <div key={weekday} role="row" className="flex items-center" style={{ gap: GAP }}>
                      <span role="rowheader" className="shrink-0 text-[11px] leading-none text-dim" style={{ width: NAMES }}>
                        {/* Every second name is enough to read the rows by; all seven are there for a screen reader. */}
                        <span className={weekday % 2 === 0 ? undefined : "sr-only"}>{weekdayName(weekday)}</span>
                      </span>
                      {grid.weeks.map((days) => {
                        const day = days[weekday];
                        if (day.future) {
                          return <span key={day.key} aria-hidden="true" style={{ width: CELL, height: CELL }} />;
                        }
                        const label = dayLabel(day);
                        const selectable = onSelectDay !== undefined && day.sessions > 0;
                        return (
                          <span
                            key={day.key}
                            ref={(node) => {
                              if (node) {
                                cells.current.set(day.key, node);
                              } else {
                                cells.current.delete(day.key);
                              }
                            }}
                            role="gridcell"
                            aria-label={label}
                            title={label}
                            tabIndex={day.key === cursorDay?.key ? 0 : -1}
                            onFocus={() => setCursor(day.key)}
                            onMouseEnter={() => setHovered(day)}
                            onClick={selectable ? () => onSelectDay(day) : undefined}
                            className={`rounded-[3px] focus-visible:outline-offset-1 ${selectable ? "cursor-pointer" : ""}`}
                          >
                            <Mark level={day.level} />
                          </span>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            </div>
            {/* What the pointer or the arrow keys are on, written out. */}
            <p aria-hidden="true" className="mt-2 min-h-9 text-xs text-dim" style={{ marginLeft: NAMES + GAP }}>
              {shown ? (
                <>
                  <span className="text-fg">{dayName(shown)}</span>
                  {shown.sessions === 0
                    ? " · no sessions"
                    : ` · ${plural(shown.sessions, "session")} · ${plural(shown.prompts, "prompt")} in ${shown.sessions === 1 ? "it" : "them"}`}
                  {shown.topProject !== null && ` · mostly ${projectNames.get(shown.topProject) ?? shown.topProject}`}
                </>
              ) : (
                "Point at a day, or move over the days with the arrow keys, to read it."
              )}
            </p>
          </div>

          <div className="flex min-w-56 flex-1 basis-64 flex-col gap-3 text-xs">
            <p id={summaryId} className="text-[13px]">
              {summary}
            </p>
            {grid.legend.length > 0 && (
              <ul aria-label="What the squares mean" className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-dim">
                <li className="flex items-center gap-1.5">
                  <Mark level={0} />
                  No sessions
                </li>
                {grid.legend.map((step, index) => (
                  <li key={step.level} className="flex items-center gap-1.5">
                    <Mark level={step.level} />
                    {step.from === step.to ? formatCount(step.from) : `${formatCount(step.from)}–${formatCount(step.to)}`}
                    {index === grid.legend.length - 1 ? (step.to === 1 ? " session" : " sessions") : ""}
                  </li>
                ))}
              </ul>
            )}
            <p className="max-w-prose text-dim">
              A session counts on the day it started and on the day it was last active. Only sessions still on disk are counted
              {withClaude ? (
                <>
                  : Claude Code deletes old transcripts (the <code className="text-fg">cleanupPeriodDays</code> setting), so earlier work is missing.
                </>
              ) : (
                "."
              )}
              {oldest !== null && ` The oldest session on disk started on ${oldest}.`}
              {grid.earlier > 0 && ` ${plural(grid.earlier, "session")} on disk ${grid.earlier === 1 ? "is" : "are"} older than this calendar goes back.`}
            </p>
          </div>
        </div>
      )}
    </Card>
  );
}
