import { describe, expect, it } from "vitest";
import { type PaletteAction, searchActions } from "./CommandPalette";

function action(group: string, label: string, more: Partial<PaletteAction> = {}): PaletteAction {
  return { id: `${group}:${label}`, group, label, run: () => undefined, ...more };
}

const actions: PaletteAction[] = [
  action("Go to", "Overview"),
  action("Go to", "Skills"),
  action("Actions", "Rescan local files"),
  action("Skills", "review-notes", { searchOnly: true, detail: "Global · Notes for a review" }),
  action("Skills", "code-review", { searchOnly: true, detail: "billing-api · Reviews a diff" }),
  action("Skills", "release-notes", { searchOnly: true, detail: "Global" }),
  action("Sessions", "Fix the login bug", { searchOnly: true, detail: "billing-api" }),
];

const labels = (query: string, limit?: number) => searchActions(actions, query, limit).shown.map((item) => item.label);

describe("what the palette lists", () => {
  it("lists only what is meant for browsing until something is typed", () => {
    expect(labels("")).toEqual(["Overview", "Skills", "Rescan local files"]);
    expect(labels("   ")).toEqual(["Overview", "Skills", "Rescan local files"]);
  });

  it("finds an item by its name", () => {
    expect(labels("code-review")).toEqual(["code-review"]);
    expect(labels("login")).toEqual(["Fix the login bug"]);
  });

  it("matches every word, in any order, in the name, the group or the detail", () => {
    expect(labels("billing review")).toEqual(["code-review"]);
    expect(labels("sessions billing")).toEqual(["Fix the login bug"]);
  });

  it("keeps the groups in order and puts names that start with the query first", () => {
    // "review" is inside code-review and starts review-notes; the screen "Skills" does not match.
    expect(labels("review")).toEqual(["review-notes", "code-review"]);
    // The screen comes before the items: its group is listed first.
    expect(labels("skills")).toEqual(["Skills", "review-notes", "code-review", "release-notes"]);
  });

  it("stops at the limit and says how many matched", () => {
    const result = searchActions(actions, "skills", 2);
    expect(result.shown).toHaveLength(2);
    expect(result.total).toBe(4);
  });

  it("finds nothing for what is not there", () => {
    expect(searchActions(actions, "no-such-thing")).toEqual({ shown: [], total: 0 });
  });
});
