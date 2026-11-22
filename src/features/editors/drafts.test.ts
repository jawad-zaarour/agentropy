import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearDrafts,
  discardDraft,
  draftIds,
  draftIsBehind,
  draftSaved,
  fileLoaded,
  getDraft,
  hasDrafts,
  rebaseDraft,
  subscribeDrafts,
  writeDraft,
} from "./drafts";

const file = { text: "saved text", hash: "h1" };

beforeEach(() => {
  clearDrafts();
});

describe("drafts", () => {
  it("keeps what was typed until it is saved or discarded", () => {
    expect(hasDrafts()).toBe(false);
    writeDraft("skill:1", "saved text, and more", file);
    expect(getDraft("skill:1")).toEqual({ text: "saved text, and more", baseHash: "h1" });
    expect(draftIds()).toEqual(["skill:1"]);
    expect(hasDrafts()).toBe(true);

    // Another item is edited: the first draft is untouched.
    writeDraft("rule:2", "other", { text: "", hash: "h9" });
    expect(getDraft("skill:1")?.text).toBe("saved text, and more");
    expect(draftIds()).toEqual(["skill:1", "rule:2"]);

    discardDraft("skill:1");
    expect(getDraft("skill:1")).toBeUndefined();
    expect(draftIds()).toEqual(["rule:2"]);
  });

  it("does not call text that equals the file a draft", () => {
    writeDraft("a", "saved text", file);
    expect(hasDrafts()).toBe(false);

    // A change that is typed back leaves nothing unsaved.
    writeDraft("a", "saved text!", file);
    expect(hasDrafts()).toBe(true);
    writeDraft("a", "saved text", file);
    expect(hasDrafts()).toBe(false);
  });

  it("remembers the version of the file a draft was started from", () => {
    writeDraft("a", "one", file);
    // The file is loaded again with another hash while the user keeps typing.
    writeDraft("a", "one two", { text: "changed on disk", hash: "h2" });
    const draft = getDraft("a");
    expect(draft).toEqual({ text: "one two", baseHash: "h1" });
    expect(draftIsBehind(draft, "h1")).toBe(false);
    expect(draftIsBehind(draft, "h2")).toBe(true);
    // Nothing to compare with: not behind.
    expect(draftIsBehind(draft, null)).toBe(false);
    expect(draftIsBehind(undefined, "h2")).toBe(false);

    // The user keeps their text: it now counts as written against what is on disk.
    rebaseDraft("a", "h2");
    expect(draftIsBehind(getDraft("a"), "h2")).toBe(false);
    expect(getDraft("a")?.text).toBe("one two");
  });

  it("ends a draft when exactly that text was saved", () => {
    writeDraft("a", "one", file);
    draftSaved("a", "one");
    expect(getDraft("a")).toBeUndefined();
  });

  it("keeps what was typed while a save was running", () => {
    writeDraft("a", "one", file);
    // The save of "one" is on its way; the user types on.
    writeDraft("a", "one two", file);
    draftSaved("a", "one");
    expect(getDraft("a")).toEqual({ text: "one two", baseHash: null });
    // Until the saved file is loaded there is nothing to be behind of.
    expect(draftIsBehind(getDraft("a"), "h1")).toBe(false);

    // The file comes back as the save left it: that is the draft's base now.
    fileLoaded("a", { text: "one", hash: "h-after-save" });
    expect(getDraft("a")).toEqual({ text: "one two", baseHash: "h-after-save" });
    expect(draftIsBehind(getDraft("a"), "h-after-save")).toBe(false);
  });

  it("ends a draft when the file turns out to say the same", () => {
    writeDraft("a", "one", file);
    fileLoaded("a", { text: "one", hash: "h2" });
    expect(getDraft("a")).toBeUndefined();

    // A different file leaves the draft and its base alone: that is a conflict to show, not to settle.
    writeDraft("b", "mine", file);
    fileLoaded("b", { text: "theirs", hash: "h2" });
    expect(getDraft("b")).toEqual({ text: "mine", baseHash: "h1" });
  });

  it("tells subscribers about every change, and keeps the id list stable between starts and ends", () => {
    const listener = vi.fn();
    const stop = subscribeDrafts(listener);

    writeDraft("a", "one", file);
    const afterStart = draftIds();
    expect(listener).toHaveBeenCalledTimes(1);

    // More typing: the draft changes, the list of ids is the same array.
    writeDraft("a", "one two", file);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(draftIds()).toBe(afterStart);

    // The same text again changes nothing.
    writeDraft("a", "one two", file);
    expect(listener).toHaveBeenCalledTimes(2);

    discardDraft("a");
    expect(listener).toHaveBeenCalledTimes(3);
    expect(draftIds()).not.toBe(afterStart);
    // Discarding what is not there is silent.
    discardDraft("a");
    expect(listener).toHaveBeenCalledTimes(3);

    stop();
    writeDraft("a", "one", file);
    expect(listener).toHaveBeenCalledTimes(3);
  });
});
