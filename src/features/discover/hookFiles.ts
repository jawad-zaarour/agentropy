// The files a catalog hook brings along: which of them to install for the
// place the hook goes to. Pure: no React, no DOM.

import type { CatalogHookFile, Scope } from "../../lib/api";

/** True when the hook looks for the file in the home folder, whatever project it is used in. */
export function inHome(file: CatalogHookFile): boolean {
  return file.relativePath.startsWith("~/");
}

/**
 * The files to install for a hook that goes to `scope`.
 *
 * A hook can look for the same script in two places: in the project first,
 * and in the home folder when it is not there. One copy is enough, and it is
 * the one that belongs to where the hook goes: the home copy for a Global
 * hook, the project copy for a hook of one project.
 */
export function hookFilesFor(scope: Scope, files: CatalogHookFile[]): CatalogHookFile[] {
  const bySource = new Map<string, CatalogHookFile[]>();
  for (const file of files) {
    const same = bySource.get(file.downloadUrl);
    if (same) {
      same.push(file);
    } else {
      bySource.set(file.downloadUrl, [file]);
    }
  }
  return [...bySource.values()].map((places) => {
    const fitting = scope === "user" ? places.find(inHome) : places.find((file) => !inHome(file));
    return fitting ?? places[0];
  });
}

/**
 * True when the hook can only go into a project: one of its files has no
 * place but the project folder. As a Global hook it would look for that file
 * in every project.
 */
export function needsProject(files: CatalogHookFile[]): boolean {
  return hookFilesFor("user", files).some((file) => !inHome(file));
}
