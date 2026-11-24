import { describe, expect, it } from "vitest";
import type { SessionPage, SessionTurn } from "../../lib/api";
import { firstPage, morePages, nextCursor, readShare } from "./sessionPages";
import { exchangesOf } from "./timeline";

function entry(role: SessionTurn["role"], text: string): SessionTurn {
  return { role, label: null, text, omitted: 0, result: null, resultOmitted: 0, failed: false, timestamp: null, ended: null, durationMs: null, tokens: null };
}

function page(texts: string[], offset: number, nextOffset: number | null, extra: Partial<SessionPage> = {}): SessionPage {
  return {
    turns: texts.map((text) => entry(text.startsWith("prompt") ? "user" : "assistant", text)),
    offset,
    nextOffset,
    totalBytes: 1000,
    masked: false,
    skippedLines: 0,
    ...extra,
  };
}

const texts = (entries: SessionTurn[]) => entries.map((item) => item.text);

describe("a conversation read from its end", () => {
  // The transcript holds five entries, read as three pages: 600-1000, 200-600, 0-200.
  const newest = firstPage(page(["prompt 3", "answer 3"], 600, null), "newest");
  const older = morePages(newest, page(["answer 2a", "answer 2b"], 200, 600, { masked: true, skippedLines: 2 }), "newest");
  const oldest = morePages(older, page(["prompt 2"], 0, 200, { skippedLines: 1 }), "newest");

  it("puts older pages in front, and keeps the entries oldest first", () => {
    expect(texts(newest.entries)).toEqual(["prompt 3", "answer 3"]);
    expect(texts(older.entries)).toEqual(["answer 2a", "answer 2b", "prompt 3", "answer 3"]);
    expect(texts(oldest.entries)).toEqual(["prompt 2", "answer 2a", "answer 2b", "prompt 3", "answer 3"]);
  });

  it("never changes the place of an entry it has", () => {
    expect([newest.firstPlace, older.firstPlace, oldest.firstPlace]).toEqual([0, -2, -3]);
    // "prompt 3" is at place 0 in every state.
    for (const loaded of [newest, older, oldest]) {
      expect(loaded.entries[0 - loaded.firstPlace].text).toBe("prompt 3");
    }
    // The exchange that was cut is named by its last entry, which stays where it was while its beginning arrives.
    const cut = exchangesOf(older.entries, older.firstPlace)[0];
    const whole = exchangesOf(oldest.entries, oldest.firstPlace)[0];
    expect([cut.opener, cut.last]).toEqual([null, -1]);
    expect([whole.opener?.entry.text, whole.last]).toEqual(["prompt 2", -1]);
  });

  it("knows where the page in front ends, until the start is reached", () => {
    expect([nextCursor(newest, "newest"), nextCursor(older, "newest"), nextCursor(oldest, "newest")]).toEqual([600, 200, null]);
    expect([readShare(newest, "newest"), readShare(older, "newest"), readShare(oldest, "newest")]).toEqual([40, 80, null]);
  });

  it("adds up what was masked and what could not be read", () => {
    expect([newest.masked, older.masked, oldest.masked]).toEqual([false, true, true]);
    expect([newest.skippedLines, older.skippedLines, oldest.skippedLines]).toEqual([0, 2, 3]);
  });

  it("is complete at once when the first page starts at the beginning", () => {
    const all = firstPage(page(["prompt 1", "answer 1"], 0, null), "newest");
    expect(nextCursor(all, "newest")).toBeNull();
    expect(readShare(all, "newest")).toBeNull();
  });
});

describe("a conversation read from its start", () => {
  const first = firstPage(page(["prompt 1", "answer 1"], 0, 400), "oldest");
  const second = morePages(first, page(["prompt 2"], 400, 990), "oldest");
  const last = morePages(second, page(["answer 2"], 990, null), "oldest");

  it("adds newer pages at the end", () => {
    expect(texts(last.entries)).toEqual(["prompt 1", "answer 1", "prompt 2", "answer 2"]);
    expect([first.firstPlace, second.firstPlace, last.firstPlace]).toEqual([0, 0, 0]);
  });

  it("knows where the next page starts, until the end is reached", () => {
    expect([nextCursor(first, "oldest"), nextCursor(second, "oldest"), nextCursor(last, "oldest")]).toEqual([400, 990, null]);
    // Never a hundred percent while something is left to read.
    expect([readShare(first, "oldest"), readShare(second, "oldest"), readShare(last, "oldest")]).toEqual([40, 99, null]);
  });

  it("does not take an empty transcript for an unread one", () => {
    const empty = firstPage(page([], 0, null, { totalBytes: 0 }), "oldest");
    expect(nextCursor(empty, "oldest")).toBeNull();
    expect(readShare(empty, "oldest")).toBeNull();
  });
});
