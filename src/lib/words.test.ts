import { describe, expect, it } from "vitest";
import { hasEveryWord, typedWords } from "./words";

describe("filtering by what was typed", () => {
  it("cuts what was typed into lower-case words", () => {
    expect(typedWords("  Code   REVIEW ")).toEqual(["code", "review"]);
    expect(typedWords("")).toEqual([]);
    expect(typedWords(" \t\n ")).toEqual([]);
  });

  it("finds a text that holds every word, in any order", () => {
    const text = "code-review\nReviews a diff for bugs\nC:\\work\\app\\.claude\\skills\\code-review\nGlobal";
    expect(hasEveryWord(text, "code")).toBe(true);
    expect(hasEveryWord(text, "review code")).toBe(true);
    expect(hasEveryWord(text, "REVIEW  bugs")).toBe(true);
    expect(hasEveryWord(text, "app skills")).toBe(true);
    expect(hasEveryWord(text, "global rev")).toBe(true);
    expect(hasEveryWord(text, "code python")).toBe(false);
    expect(hasEveryWord(text, "zzz")).toBe(false);
  });

  it("matches everything while nothing is typed", () => {
    expect(hasEveryWord("anything", "")).toBe(true);
    expect(hasEveryWord("", "   ")).toBe(true);
    expect(hasEveryWord("", "x")).toBe(false);
  });

  it("takes signs as they are typed", () => {
    expect(hasEveryWord("C:\\work\\app", "c:\\work")).toBe(true);
    expect(hasEveryWord("PreToolUse [Bash]", "[bash]")).toBe(true);
    expect(hasEveryWord("a.*b", ".*")).toBe(true);
    expect(hasEveryWord("plain text", ".*")).toBe(false);
  });
});
