// What a copy would replace where it is going. Pure: no React, no DOM.

import type { Entity } from "../../lib/api";
import type { CreateTarget } from "../../lib/kinds";
import { findInTool, readBy, type Tool } from "../../lib/tools";
import { findCopyClash } from "./builders";

/** The name an item keeps at its destination when none is typed: its folder or file, as the core names the copy. */
export function keptName(entity: Entity): string {
  if (entity.source.pointer !== null) {
    return entity.name;
  }
  const parts = entity.source.path.split(/[\\/]/).filter(Boolean);
  const leaf = entity.kind === "skill" ? parts[parts.length - 2] : parts[parts.length - 1]?.replace(/\.[^.]+$/, "");
  return leaf ?? entity.name;
}

/**
 * The item a copy of `source` would replace at `target`, for the tool it goes
 * to. Only what that tool reads can be in the way: another tool's item of the
 * same name, in the same place, is not touched by the copy.
 *
 * Inside Claude Code the places are known by their paths (a rule in a folder,
 * `CLAUDE.local.md` beside `CLAUDE.md`). A command, and anything that goes to
 * or stays in another tool, is known by its name among what the tool reads.
 */
export function copyClash(entities: Entity[], tool: Tool | null, source: Entity, newName: string, target: CreateTarget, projectPath: string | null): Entity | null {
  if (tool === null) {
    return null;
  }
  const insideClaude = tool.id === "claude" && source.provider === "claude";
  if (!insideClaude || source.kind === "command") {
    return findInTool(entities, tool, source.kind, newName.trim() || keptName(source), target);
  }
  return findCopyClash(
    entities.filter((entity) => readBy(entity, tool)),
    source,
    newName,
    target,
    projectPath,
  );
}
