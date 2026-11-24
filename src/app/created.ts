// After a change is applied and the machine is scanned again: which item did
// the change make? Knowing it lets the app select it, wherever the user is.
// Pure: no React, no DOM.

import { livesAt } from "../features/create/builders";
import type { Change, Entity, Kind } from "../lib/api";
import type { CreateTarget } from "../lib/kinds";
import { memoryFileOf, readBy, type Tool } from "../lib/tools";

const sameName = (entity: Entity, name: string) => entity.name.toLowerCase() === name.trim().toLowerCase();

/**
 * Of the items that could be the one a change made: the one the change's
 * tool reads, and among those the one that was not there before. Two tools
 * can each have an item of one name in the same place.
 */
function pick(candidates: Entity[], tool: Tool | null, before: Set<string>): Entity | null {
  const theirs = tool ? candidates.filter((entity) => readBy(entity, tool)) : candidates;
  return theirs.find((entity) => !before.has(entity.id)) ?? theirs[0] ?? null;
}

function named(entities: Entity[], kind: Kind, name: string, target: CreateTarget): Entity[] {
  return entities.filter((entity) => entity.kind === kind && sameName(entity, name) && livesAt(entity, target));
}

/** The last path segments of a file, with either kind of slash. */
function endsWithPath(path: string, suffix: string): boolean {
  return path.replace(/\\/g, "/").toLowerCase().endsWith(suffix.toLowerCase());
}

/** The tool a change says it is for, or null when it names none. */
export function toolNamedBy(change: Change): string | null {
  switch (change.change) {
    case "create-skill":
    case "create-agent":
    case "create-rule":
      return change.provider ?? null;
    case "create-hook":
    case "upsert-mcp":
      return change.input.provider ?? null;
    case "copy-item":
      return change.targetProvider ?? null;
    default:
      return null;
  }
}

/**
 * The item a change created or wrote, found in a scan made after it. Null for
 * changes that create nothing (deletes, promotions), and when the scan does
 * not show the item.
 */
export function findCreated(change: Change, before: Entity[], after: Entity[], tools: Tool[] = []): Entity | null {
  const known = new Set(before.map((entity) => entity.id));
  /** The tool a change names. A change that names none is Claude Code's, when the tools are known at all. */
  const toolOf = (id: string | null | undefined) => tools.find((tool) => tool.id === (id ?? "claude")) ?? null;
  switch (change.change) {
    case "create-skill":
      return pick(named(after, "skill", change.slug, { scope: change.scope, project: change.project }), toolOf(change.provider), known);
    case "create-agent":
      return pick(named(after, "agent", change.slug, { scope: change.scope, project: change.project }), toolOf(change.provider), known);
    case "upsert-mcp": {
      const edited = after.find((entity) => entity.id === change.input.sourceEntityId);
      const tool = edited ? (tools.find((item) => item.id === edited.provider) ?? null) : toolOf(change.input.provider);
      return pick(named(after, "mcp-server", change.input.name, { scope: change.input.scope, project: change.input.project }), tool, known);
    }
    case "update-hook":
    case "create-hook": {
      const { input } = change;
      const target = { scope: input.scope, project: input.project };
      const tool = change.change === "create-hook" ? toolOf(input.provider) : null;
      const matching = after.filter(
        (entity) =>
          entity.kind === "hook" &&
          (tool === null || readBy(entity, tool)) &&
          livesAt(entity, target) &&
          entity.attrs.event === input.event &&
          (entity.attrs.matcher ?? "") === input.matcher,
      );
      // A hook edited in place keeps its position, and with it its id.
      const same = change.change === "update-hook" ? matching.find((entity) => entity.id === change.entityId) : undefined;
      // Several hooks can share an event and a matcher: prefer the one that was not there before.
      return same ?? matching.find((entity) => !known.has(entity.id)) ?? matching[matching.length - 1] ?? null;
    }
    case "install-plugin": {
      // One plugin can be installed in several places: the new install is the one that was not there before.
      const installs = after.filter((entity) => entity.kind === "plugin" && entity.attrs.pluginId === change.pluginId);
      return installs.find((entity) => !known.has(entity.id)) ?? installs[0] ?? null;
    }
    case "create-rule": {
      const target = { scope: change.scope, project: change.project };
      const tool = toolOf(change.provider);
      // Each tool has its own name for its memory file.
      const file =
        change.target === "modular-rule"
          ? `/rules/${change.relativeName.trim().replace(/\.md$/i, "")}.md`
          : change.target === "claude-local-md"
            ? "/CLAUDE.local.md"
            : `/${memoryFileOf(tool?.id ?? "claude", change.scope)}`;
      return pick(
        after.filter((entity) => entity.kind === "memory" && livesAt(entity, target) && endsWithPath(entity.source.path, file)),
        tool,
        known,
      );
    }
    case "copy-item": {
      const source = before.find((entity) => entity.id === change.entityId);
      if (!source) {
        return null;
      }
      const target = { scope: change.targetScope, project: change.targetProject };
      const tool = tools.find((item) => item.id === (change.targetProvider ?? source.provider)) ?? null;
      if (source.kind === "hook") {
        // The moment can have another name in another tool: the command is what stays the same.
        return pick(
          after.filter(
            (entity) => entity.kind === "hook" && entity.id !== source.id && livesAt(entity, target) && entity.attrs.action === source.attrs.action,
          ),
          tool,
          known,
        );
      }
      if (source.kind === "memory" && source.attrs.rule !== true) {
        // A memory file takes the name the tool it goes to has for it.
        const file = `/${memoryFileOf(tool?.id ?? source.provider, change.targetScope)}`;
        return pick(
          after.filter((entity) => entity.kind === "memory" && livesAt(entity, target) && endsWithPath(entity.source.path, file)),
          tool,
          known,
        );
      }
      return pick(named(after, source.kind, change.newName ?? source.name, target), tool, known);
    }
    default:
      return null;
  }
}
