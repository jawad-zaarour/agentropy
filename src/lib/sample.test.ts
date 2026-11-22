import { describe, expect, it } from "vitest";
import { sampleBody, sampleInventory, sampleListTrash, sampleRestoreTrash, sampleSaveMarkdown } from "./sample";

// The browser preview stands in for the core. Where it keeps a copy, putting
// the copy back has to do what the core does.
describe("the preview's trash and a saved file", () => {
  it("puts the earlier text back when a save is undone, and keeps the newer one", () => {
    const skill = sampleInventory().entities.find((entity) => entity.kind === "skill" && entity.scope === "user");
    if (!skill) {
      throw new Error("the sample data has no skill of the user's own");
    }
    const before = sampleBody(skill.id).text;
    const edited = `${before}\nOne more line.\n`;

    const receipt = sampleSaveMarkdown(skill.id, edited);
    expect(sampleBody(skill.id).text).toBe(edited);
    const saved = receipt.trashId;
    if (!saved) {
      throw new Error("a save keeps the earlier version in the trash");
    }

    // A plain restore never overwrites the file that is there.
    const refused = sampleRestoreTrash(saved);
    expect(refused.restored).toEqual([]);
    expect(refused.skipped).toHaveLength(1);
    expect(sampleBody(skill.id).text).toBe(edited);

    // Undo: the earlier text is back, and the edit is kept in its turn.
    const undone = sampleRestoreTrash(saved, true);
    expect(undone.skipped).toEqual([]);
    expect(sampleBody(skill.id).text).toBe(before);
    const aside = undone.replacedTrashId;
    if (!aside) {
      throw new Error("what was replaced is kept in the trash");
    }
    expect(sampleListTrash().some((entry) => entry.id === saved)).toBe(false);

    // And the undo can be undone the same way.
    sampleRestoreTrash(aside, true);
    expect(sampleBody(skill.id).text).toBe(edited);
  });
});
