import { describe, expect, it } from "vitest";
import type { CatalogHookFile } from "../../lib/api";
import { hookFilesFor, inHome, needsProject } from "./hookFiles";

const file = (relativePath: string, source = relativePath): CatalogHookFile => ({
  relativePath,
  downloadUrl: `https://raw.example/${source}`,
  sizeBytes: null,
  executable: true,
});

describe("the files a hook brings along", () => {
  const inProject = file(".claude/hooks/guard.py");
  const game = [file("~/.claude/scripts/game/start.sh"), file("~/.claude/scripts/game/index.html")];

  it("tells a file in the home folder from one in the project", () => {
    expect(inHome(game[0])).toBe(true);
    expect(inHome(inProject)).toBe(false);
  });

  it("takes every file when each has one place", () => {
    expect(hookFilesFor("project", [inProject])).toEqual([inProject]);
    expect(hookFilesFor("user", game)).toEqual(game);
    // Files in the home folder serve a hook in a project just as well.
    expect(hookFilesFor("project-local", game)).toEqual(game);
  });

  it("installs one copy of a script the hook looks for in two places", () => {
    const here = file(".claude/hooks/guard.py", "guard.py");
    const atHome = file("~/.claude/hooks/guard.py", "guard.py");
    expect(hookFilesFor("project", [here, atHome])).toEqual([here]);
    expect(hookFilesFor("project-local", [atHome, here])).toEqual([here]);
    expect(hookFilesFor("user", [here, atHome])).toEqual([atHome]);
  });

  it("says when a hook can only go into a project", () => {
    expect(needsProject([inProject])).toBe(true);
    expect(needsProject([...game, inProject])).toBe(true);
    expect(needsProject(game)).toBe(false);
    expect(needsProject([])).toBe(false);
    // Looked for in the project and in the home folder: Global works with the home copy.
    expect(needsProject([file(".claude/hooks/guard.py", "guard.py"), file("~/.claude/hooks/guard.py", "guard.py")])).toBe(false);
  });
});
