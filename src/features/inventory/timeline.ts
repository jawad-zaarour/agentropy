// A session's conversation as exchanges: a prompt, the work that followed,
// and where the time of that work went. Everything here is computed from the
// entries the core hands out; nothing is read from disk.

import type { SessionTurn, TurnTokens } from "../../lib/api";

/** What a stretch of the work was spent on. */
export type TimeKind = "thinking" | "writing" | "tool";

export const TIME_KINDS: TimeKind[] = ["thinking", "writing", "tool"];

/** An entry with its place in the conversation, which stays the same while more is loaded. */
export interface Placed {
  place: number;
  entry: SessionTurn;
}

/** One step of the work on a prompt. Times are milliseconds since the exchange started. */
export interface Step extends Placed {
  kind: TimeKind;
  /** When Claude started on it: when the step before it ended. */
  from: number | null;
  /** For a tool: when it was called. Until then Claude was writing the call. */
  called: number | null;
  /** When it ended. Null when the transcript does not say. */
  to: number | null;
}

/** A prompt and the work that followed it. */
export interface Exchange {
  /** The place of its first entry, */
  first: number;
  /** and of its last. One of the two stays the same while more is loaded. */
  last: number;
  /** What opened it. Null when its beginning is not among the entries. */
  opener: Placed | null;
  /** True when the user typed what opened it. */
  mine: boolean;
  /** What followed, in order, without the marks that only say the work ended. */
  entries: Placed[];
  steps: Step[];
  /** The text the work ended with, when it ended with text. */
  answer: Placed | null;
  /** When it started and ended, as milliseconds since 1970. */
  startMs: number | null;
  endMs: number | null;
  /** From its start to the end of the work. */
  durationMs: number | null;
  /** How long Claude Code itself says the work took, when it says so. */
  reportedMs: number | null;
  /** Claude Code wrote down that the work ended. */
  finished: boolean;
  /** The user stopped the work. */
  interrupted: boolean;
  /** Where the time went. `other` is what no step accounts for. */
  time: Record<TimeKind | "other", number>;
  tokens: TurnTokens | null;
  /** How many tools were called, and how many steps failed. */
  tools: number;
  failed: number;
}

const THINKING = "Thinking";
const INTERRUPTED = "Interrupted";

/** A record's time as milliseconds since 1970, or null when the transcript gives none that can be read. */
export function timeOf(at: string | null): number | null {
  if (at === null) {
    return null;
  }
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? ms : null;
}

/** What kind of step an entry is, or null when it is not a step of the work. */
export function stepKind(entry: SessionTurn): TimeKind | null {
  if (entry.role === "tool") {
    return "tool";
  }
  if (entry.role === "assistant") {
    return "writing";
  }
  return entry.role === "note" && entry.label === THINKING ? "thinking" : null;
}

function opens(entry: SessionTurn): boolean {
  return entry.role === "user" || entry.role === "notice";
}

function addTokens(sum: TurnTokens | null, more: TurnTokens | null): TurnTokens | null {
  if (more === null) {
    return sum;
  }
  if (sum === null) {
    return { ...more };
  }
  return {
    input: sum.input + more.input,
    output: sum.output + more.output,
    cacheRead: sum.cacheRead + more.cacheRead,
    cacheWrite: sum.cacheWrite + more.cacheWrite,
  };
}

type Span = [number, number];

/** Spans put in order and joined where they touch or overlap. */
function joined(spans: Span[]): Span[] {
  const sorted = spans.filter(([from, to]) => to > from).sort((a, b) => a[0] - b[0]);
  const out: Span[] = [];
  for (const [from, to] of sorted) {
    const before = out[out.length - 1];
    if (before && from <= before[1]) {
      before[1] = Math.max(before[1], to);
    } else {
      out.push([from, to]);
    }
  }
  return out;
}

function lengthOf(spans: Span[]): number {
  return spans.reduce((sum, [from, to]) => sum + (to - from), 0);
}

/** How much of `spans` lies inside `others`. Both are joined spans. */
function overlap(spans: Span[], others: Span[]): number {
  let sum = 0;
  let index = 0;
  for (const [from, to] of spans) {
    while (index < others.length && others[index][1] <= from) {
      index += 1;
    }
    for (let at = index; at < others.length && others[at][0] < to; at += 1) {
      sum += Math.max(0, Math.min(to, others[at][1]) - Math.max(from, others[at][0]));
    }
  }
  return sum;
}

/** An exchange being put together: its entries and what is known before the times are worked out. */
interface Draft {
  opener: Placed | null;
  entries: Placed[];
  /** The mark that the work ended, when there is one. */
  done: SessionTurn | null;
}

function finish(draft: Draft): Exchange {
  const all = draft.opener ? [draft.opener, ...draft.entries] : draft.entries;
  const startMs = (draft.opener ? timeOf(draft.opener.entry.timestamp) : null) ?? all.map((item) => timeOf(item.entry.timestamp)).find((ms) => ms !== null) ?? null;

  // Where Claude is in time: every step starts where the one before it ended.
  let cursor = startMs;
  // Tools that are running: when each one's result came back.
  let running: number[] = [];
  // The last moment anything of the work is recorded at.
  let lastMs = startMs;
  const reach = (ms: number | null) => {
    if (ms !== null) {
      lastMs = Math.max(lastMs ?? ms, ms);
    }
  };
  const steps: Step[] = [];
  const working: Record<"thinking" | "writing", Span[]> = { thinking: [], writing: [] };
  const toolSpans: Span[] = [];
  let tokens: TurnTokens | null = null;
  let tools = 0;
  let failed = 0;
  let interrupted = false;

  for (const item of draft.entries) {
    const { entry } = item;
    tokens = addTokens(tokens, entry.tokens);
    if (entry.failed) {
      failed += 1;
    }
    if (entry.role === "note" && entry.label === INTERRUPTED) {
      interrupted = true;
    }
    const kind = stepKind(entry);
    if (kind === null) {
      continue;
    }
    const at = timeOf(entry.timestamp);
    if (at !== null && cursor !== null) {
      // What came back before this record was written is what Claude went on from.
      const back = running.filter((end) => end <= at);
      running = running.filter((end) => end > at);
      cursor = Math.max(cursor, ...back);
    }
    const from = cursor !== null && at !== null ? Math.min(cursor, at) : cursor;
    const offset = (ms: number | null) => (ms === null || startMs === null ? null : Math.max(0, ms - startMs));
    if (kind === "tool") {
      tools += 1;
      const end = timeOf(entry.ended);
      steps.push({ ...item, kind, from: offset(from), called: offset(at), to: offset(end === null || at === null ? end : Math.max(end, at)) });
      if (from !== null && at !== null) {
        working.writing.push([from, at]);
      }
      if (at !== null && end !== null) {
        toolSpans.push([at, Math.max(end, at)]);
        running.push(Math.max(end, at));
      }
      reach(end);
    } else {
      steps.push({ ...item, kind, from: offset(from), called: null, to: offset(at) });
      if (from !== null && at !== null) {
        working[kind].push([from, at]);
      }
    }
    reach(at);
    if (at !== null) {
      cursor = Math.max(cursor ?? at, at);
    }
  }

  const reportedMs = draft.done?.durationMs ?? null;
  const doneAt = draft.done ? (timeOf(draft.done.timestamp) ?? (startMs !== null && reportedMs !== null ? startMs + reportedMs : null)) : null;
  // The mark is written when the work ends. Without one, the work ended with its last step.
  const endMs = startMs === null ? null : Math.max(startMs, doneAt ?? lastMs ?? startMs);
  const durationMs = startMs === null || endMs === null ? null : endMs - startMs;

  const model = joined([...working.thinking, ...working.writing]);
  const thinking = lengthOf(joined(working.thinking));
  const writing = lengthOf(model) - thinking;
  const ranTools = joined(toolSpans);
  // A tool that runs while Claude writes the next call is counted as Claude's time once.
  const tool = lengthOf(ranTools) - overlap(ranTools, model);
  const other = Math.max(0, (durationMs ?? 0) - thinking - writing - tool);

  const lastStep = steps[steps.length - 1];
  return {
    first: all[0].place,
    last: all[all.length - 1].place,
    opener: draft.opener,
    mine: draft.opener?.entry.role === "user",
    entries: draft.entries,
    steps,
    answer: lastStep && lastStep.kind === "writing" ? { place: lastStep.place, entry: lastStep.entry } : null,
    startMs,
    endMs,
    durationMs,
    reportedMs,
    finished: draft.done !== null,
    interrupted,
    time: { thinking, writing: Math.max(0, writing), tool: Math.max(0, tool), other },
    tokens,
    tools,
    failed,
  };
}

/**
 * The entries of a conversation as exchanges, oldest first.
 *
 * A prompt opens an exchange, and so does a notice Claude Code sent in the
 * user's place. When the work on one has ended and Claude goes on without
 * either, that is an exchange too. Entries before the first prompt (the page
 * starts in the middle of an answer) make an exchange without an opener.
 *
 * `firstPlace` is the place of `entries[0]`: places stay the same when older
 * entries are put in front, so they can be used as keys.
 */
export function exchangesOf(entries: SessionTurn[], firstPlace = 0): Exchange[] {
  const drafts: Draft[] = [];
  let draft: Draft | null = null;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    const item: Placed = { place: firstPlace + index, entry };
    if (entry.role === "done") {
      // A second mark for the same work says nothing new.
      if (draft !== null && draft.done === null) {
        draft.done = entry;
      }
      continue;
    }
    // The work had ended, and Claude goes on without a new prompt.
    const goesOn = draft !== null && draft.done !== null && stepKind(entry) !== null;
    if (opens(entry) || draft === null || goesOn) {
      draft = opens(entry) ? { opener: item, entries: [], done: null } : { opener: null, entries: [item], done: null };
      drafts.push(draft);
    } else {
      draft.entries.push(item);
    }
  }
  return drafts.map(finish);
}

/** What the loaded part of a session adds up to. */
export interface Totals {
  /** Exchanges the user opened by typing. */
  prompts: number;
  /** The time Claude worked: the exchanges' durations, added up. */
  workedMs: number;
  /** The longest exchange. Bars are drawn against it. */
  longestMs: number;
  startMs: number | null;
  endMs: number | null;
  tokens: TurnTokens | null;
}

export function totalsOf(exchanges: Exchange[]): Totals {
  const totals: Totals = { prompts: 0, workedMs: 0, longestMs: 0, startMs: null, endMs: null, tokens: null };
  for (const exchange of exchanges) {
    if (exchange.mine) {
      totals.prompts += 1;
    }
    totals.workedMs += exchange.durationMs ?? 0;
    totals.longestMs = Math.max(totals.longestMs, exchange.durationMs ?? 0);
    if (exchange.startMs !== null) {
      totals.startMs = Math.min(totals.startMs ?? exchange.startMs, exchange.startMs);
    }
    if (exchange.endMs !== null) {
      totals.endMs = Math.max(totals.endMs ?? exchange.endMs, exchange.endMs);
    }
    totals.tokens = addTokens(totals.tokens, exchange.tokens);
  }
  return totals;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** The distances between two marks of a time ruler, smallest first. */
const TICK_STEPS = [
  100,
  200,
  500,
  SECOND,
  2 * SECOND,
  5 * SECOND,
  10 * SECOND,
  15 * SECOND,
  30 * SECOND,
  MINUTE,
  2 * MINUTE,
  5 * MINUTE,
  10 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  2 * HOUR,
  6 * HOUR,
  12 * HOUR,
  24 * HOUR,
];

/**
 * Where a ruler for `durationMs` has its marks: round times, at most `most`
 * of them after the start, none at the very end.
 */
export function ticksFor(durationMs: number, most = 4): number[] {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return [0];
  }
  const wanted = Math.max(1, Math.floor(most));
  const step = TICK_STEPS.find((candidate) => durationMs / candidate <= wanted) ?? Math.ceil(durationMs / wanted / (24 * HOUR)) * 24 * HOUR;
  const ticks = [0];
  for (let at = step; at < durationMs * 0.97; at += step) {
    ticks.push(at);
  }
  return ticks;
}

/** What a mark of the ruler is called: `0`, `0.5 s`, `10 s`, `2 min`, `1 h`, `2 d`. */
export function tickLabel(ms: number): string {
  if (ms <= 0) {
    return "0";
  }
  const [amount, unit] = ms < MINUTE ? [ms / SECOND, "s"] : ms < HOUR ? [ms / MINUTE, "min"] : ms < 24 * HOUR ? [ms / HOUR, "h"] : [ms / (24 * HOUR), "d"];
  return `${Number(amount.toFixed(1))} ${unit}`;
}

/** A step's bar on a ruler of `durationMs`: where each part starts and how wide it is, as shares of the ruler. */
export interface Bar {
  kind: TimeKind;
  left: number;
  width: number;
}

/**
 * The bars of one step. A tool has two: Claude writing the call, then the
 * tool running. A step whose end is unknown gets a bar of no width where it
 * started, so that it is still marked.
 */
export function barsOf(step: Step, durationMs: number): Bar[] {
  const share = (ms: number) => (durationMs > 0 ? Math.min(1, Math.max(0, ms / durationMs)) : 0);
  const bar = (kind: TimeKind, from: number | null, to: number | null): Bar | null => {
    if (from === null) {
      return null;
    }
    const left = share(from);
    return { kind, left, width: to === null ? 0 : Math.max(0, share(to) - left) };
  };
  const bars =
    step.kind === "tool"
      ? [step.called !== null && step.from !== null && step.called > step.from ? bar("writing", step.from, step.called) : null, bar("tool", step.called ?? step.from, step.to)]
      : [bar(step.kind, step.from, step.to)];
  return bars.filter((item): item is Bar => item !== null);
}

/** How long a step took from its start to its end, or null when one of the two is unknown. */
export function stepDuration(step: Step): number | null {
  return step.from === null || step.to === null ? null : Math.max(0, step.to - step.from);
}
