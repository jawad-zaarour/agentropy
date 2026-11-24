import { describe, expect, it } from "vitest";
import type { SessionTurn } from "../../lib/api";
import { barsOf, exchangesOf, stepDuration, ticksFor, timeOf, totalsOf } from "./timeline";

const START = Date.UTC(2026, 10, 12, 9, 0, 0);

/** An entry written `seconds` after nine o'clock. */
function entry(role: SessionTurn["role"], seconds: number | null, extra: Partial<SessionTurn> = {}): SessionTurn {
  return {
    role,
    label: null,
    text: "",
    omitted: 0,
    result: null,
    resultOmitted: 0,
    failed: false,
    timestamp: seconds === null ? null : new Date(START + seconds * 1000).toISOString(),
    ended: null,
    durationMs: null,
    tokens: null,
    ...extra,
  };
}

const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();
const prompt = (seconds: number | null, text = "do it") => entry("user", seconds, { text });
const thinking = (seconds: number | null) => entry("note", seconds, { label: "Thinking" });
const said = (seconds: number | null, text = "done") => entry("assistant", seconds, { text });
const tool = (called: number | null, ended: number | null, label = "Read") => entry("tool", called, { label, ended: ended === null ? null : at(ended) });
const done = (seconds: number | null, durationMs: number | null = null) => entry("done", seconds, { durationMs });
const tokens = (output: number) => ({ input: 2, output, cacheRead: 1000, cacheWrite: 50 });

describe("an exchange", () => {
  it("is a prompt, the steps that followed and how long they took", () => {
    const [exchange, ...rest] = exchangesOf([
      prompt(0, "fix the login bug"),
      thinking(6),
      { ...tool(7, 9), tokens: tokens(194) },
      { ...said(15, "Fixed."), tokens: tokens(452) },
      done(15.2, 15_200),
    ]);
    expect(rest).toEqual([]);
    expect(exchange.opener?.entry.text).toBe("fix the login bug");
    expect(exchange.mine).toBe(true);
    expect([exchange.first, exchange.last]).toEqual([0, 3]);
    expect(exchange.steps.map((step) => [step.kind, step.from, step.called, step.to])).toEqual([
      ["thinking", 0, null, 6000],
      // Claude wrote the call for a second, then the tool ran for two.
      ["tool", 6000, 7000, 9000],
      // The answer was started when the tool's result came back.
      ["writing", 9000, null, 15000],
    ]);
    expect(exchange.startMs).toBe(START);
    expect(exchange.durationMs).toBe(15_200);
    expect(exchange.reportedMs).toBe(15_200);
    expect(exchange.finished).toBe(true);
    expect(exchange.time).toEqual({ thinking: 6000, writing: 7000, tool: 2000, other: 200 });
    expect(exchange.answer?.entry.text).toBe("Fixed.");
    expect(exchange.tokens).toEqual({ input: 4, output: 646, cacheRead: 2000, cacheWrite: 100 });
    expect([exchange.tools, exchange.failed, exchange.interrupted]).toEqual([1, 0, false]);
    // The mark that the work ended is not an entry to read.
    expect(exchange.entries.map((item) => item.entry.role)).toEqual(["note", "tool", "assistant"]);
  });

  it("gives tools that run side by side their own times, and counts the time once", () => {
    const [exchange] = exchangesOf([
      prompt(0),
      tool(10, 15, "Bash"),
      // Written while the first one already runs, and back before it.
      tool(11, 13, "Grep"),
      said(20),
    ]);
    expect(exchange.steps.map((step) => [step.from, step.called, step.to])).toEqual([
      [0, 10_000, 15_000],
      [10_000, 11_000, 13_000],
      // The answer starts when the last result is back, not the first.
      [15_000, null, 20_000],
    ]);
    // Writing: 0-10, 10-11 and 15-20. Tools: 10-15, less the second Claude spent writing.
    expect(exchange.time).toEqual({ thinking: 0, writing: 16_000, tool: 4000, other: 0 });
    expect(exchange.durationMs).toBe(20_000);
    expect(exchange.tools).toBe(2);
  });

  it("ends with its last step when Claude Code wrote down no end, and says when it was interrupted", () => {
    const [exchange] = exchangesOf([prompt(0), thinking(4), tool(5, 6), entry("note", 30, { label: "Interrupted", text: "[Request interrupted by user]" })]);
    expect(exchange.finished).toBe(false);
    expect(exchange.reportedMs).toBeNull();
    // The note is not work: the exchange ends when the tool's result came back.
    expect(exchange.durationMs).toBe(6000);
    expect(exchange.interrupted).toBe(true);
    // It ended with a tool, so there is no answer.
    expect(exchange.answer).toBeNull();
  });

  it("is not made longer by what is written after its end", () => {
    const exchanges = exchangesOf([prompt(0), said(8), done(8.1, 8_100), entry("note", 3600, { label: "Note added by Claude Code", text: "welcome back" })]);
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0].durationMs).toBe(8_100);
    expect(exchanges[0].entries).toHaveLength(2);
  });

  it("counts a failed tool and a failed answer", () => {
    const [exchange] = exchangesOf([prompt(0), { ...tool(1, 2), failed: true }, { ...said(3, "API Error: 529"), failed: true }, tool(4, 5)]);
    expect([exchange.tools, exchange.failed]).toEqual([2, 2]);
  });

  it("waits for the user without that being anyone's work", () => {
    // A prompt with nothing after it: a command, or the newest prompt of a session that is open.
    const [exchange] = exchangesOf([prompt(0, "/model")]);
    expect(exchange.steps).toEqual([]);
    expect(exchange.durationMs).toBe(0);
    expect(exchange.time).toEqual({ thinking: 0, writing: 0, tool: 0, other: 0 });
    expect(exchange.tokens).toBeNull();
  });
});

describe("where an exchange starts", () => {
  it("is at every prompt and at every notice", () => {
    const exchanges = exchangesOf([
      prompt(0, "one"),
      said(5),
      done(5),
      entry("notice", 60, { label: "Background task", text: 'Agent "docs" finished' }),
      thinking(62),
      said(66),
      done(66),
      prompt(120, "two"),
      prompt(130, "three"),
      said(140),
    ]);
    expect(exchanges.map((exchange) => [exchange.opener?.entry.text, exchange.mine, exchange.durationMs])).toEqual([
      ["one", true, 5000],
      ['Agent "docs" finished', false, 6000],
      ["two", true, 0],
      ["three", true, 10_000],
    ]);
    expect(totalsOf(exchanges)).toMatchObject({ prompts: 3, workedMs: 21_000, longestMs: 10_000, startMs: START, endMs: START + 140_000 });
  });

  it("is also where Claude goes on after the work had ended", () => {
    const exchanges = exchangesOf([prompt(0), said(5), done(5), thinking(100), said(104)]);
    expect(exchanges).toHaveLength(2);
    expect(exchanges[1].opener).toBeNull();
    expect(exchanges[1].mine).toBe(false);
    expect([exchanges[1].startMs, exchanges[1].durationMs]).toEqual([START + 100_000, 4000]);
  });

  it("leaves the end of an answer without its prompt when the page starts inside it", () => {
    // Older entries are put in front later: places go below zero and stay what they were.
    const loaded = [tool(50, 52), said(60), done(60), prompt(100, "next"), said(105)];
    const exchanges = exchangesOf(loaded, 0);
    expect(exchanges.map((exchange) => [exchange.opener?.entry.text ?? null, exchange.first, exchange.last])).toEqual([
      [null, 0, 1],
      ["next", 3, 4],
    ]);
    const older = [prompt(0, "first"), thinking(10)];
    const all = exchangesOf([...older, ...loaded], -older.length);
    expect(all.map((exchange) => [exchange.opener?.entry.text ?? null, exchange.first, exchange.last])).toEqual([
      ["first", -2, 1],
      ["next", 3, 4],
    ]);
    // The answer that was cut is whole now: it runs from its prompt.
    expect(all[0].durationMs).toBe(60_000);
    expect(all[0].steps.map((step) => step.place)).toEqual([-1, 0, 1]);
    // The last entry of an exchange keeps its place, so it can name the exchange while older ones arrive.
    expect(all[0].last).toBe(exchanges[0].last);
  });

  it("is nowhere in a conversation without entries", () => {
    expect(exchangesOf([])).toEqual([]);
    expect(exchangesOf([done(5)])).toEqual([]);
    expect(totalsOf([])).toEqual({ prompts: 0, workedMs: 0, longestMs: 0, startMs: null, endMs: null, tokens: null });
  });
});

describe("times the transcript gives badly", () => {
  it("are left out without breaking the rest", () => {
    expect(timeOf(null)).toBeNull();
    expect(timeOf("yesterday-ish")).toBeNull();
    expect(timeOf("2026-11-12T09:00:00.000Z")).toBe(START);

    const [exchange] = exchangesOf([prompt(null), thinking(null), { ...tool(null, null), timestamp: "garbled" }, said(null)]);
    expect(exchange.startMs).toBeNull();
    expect(exchange.durationMs).toBeNull();
    expect(exchange.steps.map((step) => [step.from, step.called, step.to])).toEqual([
      [null, null, null],
      [null, null, null],
      [null, null, null],
    ]);
    expect(exchange.time).toEqual({ thinking: 0, writing: 0, tool: 0, other: 0 });
    expect(exchange.steps.map(stepDuration)).toEqual([null, null, null]);
  });

  it("never give a step that ends before it starts", () => {
    // The answer is stamped before the tool it follows, and the tool's result before its call.
    const [exchange] = exchangesOf([prompt(10), tool(20, 15), said(12), done(11, 500)]);
    for (const step of exchange.steps) {
      expect(step.from).toBeGreaterThanOrEqual(0);
      expect(stepDuration(step)).toBeGreaterThanOrEqual(0);
      for (const bar of barsOf(step, exchange.durationMs ?? 0)) {
        expect(bar.left).toBeGreaterThanOrEqual(0);
        expect(bar.width).toBeGreaterThanOrEqual(0);
        expect(bar.left + bar.width).toBeLessThanOrEqual(1);
      }
    }
    expect(exchange.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("start an exchange at its first timed entry when the prompt has no time", () => {
    const [exchange] = exchangesOf([prompt(null), thinking(30), said(40)]);
    expect(exchange.startMs).toBe(START + 30_000);
    expect(exchange.durationMs).toBe(10_000);
  });
});

describe("any conversation", () => {
  it("keeps every entry once, in order, and never counts more time than passed", () => {
    // A fixed sequence of numbers that looks random: the same conversation every run.
    let seed = 20261123;
    const roll = (sides: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % sides;
    };
    const entries: SessionTurn[] = [];
    let clock = 0;
    for (let n = 0; n < 400; n += 1) {
      clock += roll(40);
      const stamp = roll(25) === 0 ? null : clock;
      switch (roll(9)) {
        case 0:
          entries.push(prompt(stamp, `prompt ${n}`));
          break;
        case 1:
          entries.push(done(stamp, roll(3) === 0 ? null : roll(90_000)));
          break;
        case 2:
          entries.push(entry("notice", stamp, { label: "Background task", text: `task ${n}` }));
          break;
        case 3:
          entries.push(thinking(stamp));
          break;
        case 4:
          entries.push(entry("note", stamp, { label: roll(4) === 0 ? "Interrupted" : "Note added by Claude Code", text: "note" }));
          break;
        case 5:
          entries.push(said(stamp, `answer ${n}`));
          break;
        default:
          // A result can be missing, or stamped before its call.
          entries.push({ ...tool(stamp, roll(6) === 0 ? null : clock + roll(60) - 5), tokens: roll(2) === 0 ? tokens(roll(900)) : null, failed: roll(7) === 0 });
      }
    }
    const firstPlace = -137;
    const exchanges = exchangesOf(entries, firstPlace);

    const places = exchanges.flatMap((exchange) => [...(exchange.opener ? [exchange.opener.place] : []), ...exchange.entries.map((item) => item.place)]);
    const expected = entries.flatMap((item, index) => (item.role === "done" ? [] : [firstPlace + index]));
    expect(places).toEqual(expected);

    let written = 0;
    for (const exchange of exchanges) {
      expect(exchange.first).toBeLessThanOrEqual(exchange.last);
      const duration = exchange.durationMs ?? 0;
      expect(duration).toBeGreaterThanOrEqual(0);
      const { thinking: thought, writing, tool: ran, other } = exchange.time;
      for (const part of [thought, writing, ran, other]) {
        expect(part).toBeGreaterThanOrEqual(0);
      }
      // What the steps account for can be more than the exchange lasted only
      // when a step is stamped after the mark that the work ended.
      if (!exchange.finished) {
        expect(thought + writing + ran).toBeLessThanOrEqual(duration);
        expect(thought + writing + ran + other).toBe(duration);
      }
      for (const step of exchange.steps) {
        for (const bar of barsOf(step, duration)) {
          expect(Number.isFinite(bar.left) && Number.isFinite(bar.width)).toBe(true);
          expect(bar.left).toBeGreaterThanOrEqual(0);
          expect(bar.left + bar.width).toBeLessThanOrEqual(1 + 1e-9);
        }
      }
      written += exchange.tokens?.output ?? 0;
    }
    expect(written).toBe(entries.reduce((sum, item) => sum + (item.tokens?.output ?? 0), 0));
    expect(totalsOf(exchanges).tokens?.output).toBe(written);
  });
});

describe("a time ruler", () => {
  const second = 1000;
  const minute = 60 * second;

  it("has a few marks at round times", () => {
    expect(ticksFor(38 * second)).toEqual([0, 10 * second, 20 * second, 30 * second]);
    expect(ticksFor(280 * second)).toEqual([0, 2 * minute, 4 * minute]);
    expect(ticksFor(950)).toEqual([0, 500]);
    expect(ticksFor(70 * minute)).toEqual([0, 30 * minute, 60 * minute]);
    // No mark where the ruler ends: the end is labelled on its own.
    expect(ticksFor(20 * second)).toEqual([0, 5 * second, 10 * second, 15 * second]);
    expect(ticksFor(3 * 24 * 60 * minute)).toEqual([0, 24 * 60 * minute, 48 * 60 * minute]);
  });

  it("is a single mark for no time at all", () => {
    expect(ticksFor(0)).toEqual([0]);
    expect(ticksFor(-5)).toEqual([0]);
    expect(ticksFor(Number.NaN)).toEqual([0]);
  });

  it("never has more marks than asked for, whatever the length", () => {
    for (let ms = 1; ms < 400 * 24 * 60 * minute; ms = Math.ceil(ms * 1.37)) {
      const ticks = ticksFor(ms, 4);
      expect(ticks.length).toBeLessThanOrEqual(5);
      expect(ticks[0]).toBe(0);
      expect(ticks[ticks.length - 1]).toBeLessThan(ms);
    }
  });
});

describe("the bars of a step", () => {
  const [exchange] = exchangesOf([prompt(0), thinking(10), tool(30, 40), tool(50, null), said(100)]);
  const [thought, ran, unfinished, answer] = exchange.steps;
  /** Bars with their shares rounded, so that 0.1 is 0.1. */
  const bars = (step: (typeof exchange.steps)[number], durationMs: number) =>
    barsOf(step, durationMs).map((bar) => ({ ...bar, left: Number(bar.left.toFixed(6)), width: Number(bar.width.toFixed(6)) }));

  it("show Claude writing a call and then the tool running", () => {
    expect(bars(thought, 100_000)).toEqual([{ kind: "thinking", left: 0, width: 0.1 }]);
    expect(bars(ran, 100_000)).toEqual([
      { kind: "writing", left: 0.1, width: 0.2 },
      { kind: "tool", left: 0.3, width: 0.1 },
    ]);
    expect(bars(answer, 100_000)).toEqual([{ kind: "writing", left: 0.5, width: 0.5 }]);
    expect(stepDuration(ran)).toBe(30_000);
  });

  it("mark a tool whose end is unknown where it was called", () => {
    expect(bars(unfinished, 100_000)).toEqual([
      { kind: "writing", left: 0.4, width: 0.1 },
      { kind: "tool", left: 0.5, width: 0 },
    ]);
    expect(stepDuration(unfinished)).toBeNull();
  });

  it("stay on the ruler when it is shorter than the step, or has no length", () => {
    expect(bars(answer, 60_000)).toEqual([{ kind: "writing", left: 0.833333, width: 0.166667 }]);
    // A ruler of no length: every bar is a mark at its start.
    expect(barsOf(ran, 0).map((bar) => [bar.left, bar.width])).toEqual([
      [0, 0],
      [0, 0],
    ]);
  });
});
