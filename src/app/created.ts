// After a change is applied and the machine is scanned again: which item did
// the change make? Knowing it lets the app select it, wherever the user is.
// Pure: no React, no DOM.

import { livesAt } from "../features/create/builders";
import type { Change, Entity, Kind } from "../lib/api";
import type { CreateTarget } from "../lib/kinds";

const sameName = (entity: Entity, name: string) => entity.name.toLowerCase() === name.trim().toLowerCase();

function named(entities: Entity[], kind: Kind, name: string, target: CreateTarget): Entity | null {
  return entities.find((entity) => entity.kind === kind && sameName(entity, name) && livesAt(entity, target)) ?? null;
}

/** The last path segments of a file, with either kind of slash. */
function endsWithPath(path: string, suffix: string): boolean {
  return path.replace(/\\/g, "/").toLowerCase().endsWith(suffix.toLowerCase());
}

/**
 * The item a change created or wrote, found in a scan made after it. Null for
 * changes that create nothing (deletes, promotions), and when the scan does
 * not show the item.
 */
export function findCreated(change: Change, before: Entity[], after: Entity[]): Entity | null {
  switch (change.change) {
    case "create-skill":
      return named(after, "skill", change.slug, { scope: change.scope, project: change.project });
    case "create-agent":
      return named(after, "agent", change.slug, { scope: change.scope, project: change.project });
    case "upsert-mcp":
      return named(after, "mcp-server", change.input.name, { scope: change.input.scope, project: change.input.project });
    case "update-hook":
    case "create-hook": {
      const { input } = change;
      const target = { scope: input.scope, project: input.project };
      const known = new Set(before.map((entity) => entity.id));
      const matching = after.filter(
        (entity) =>
          entity.kind === "hook" &&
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
      const known = new Set(before.map((entity) => entity.id));
      const installs = after.filter((entity) => entity.kind === "plugin" && entity.attrs.pluginId === change.pluginId);
      return installs.find((entity) => !known.has(entity.id)) ?? installs[0] ?? null;
    }
    case "create-rule": {
      const target = { scope: change.scope, project: change.project };
      const file =
        change.target === "modular-rule"
          ? `/rules/${change.relativeName.trim().replace(/\.md$/i, "")}.md`
          : change.target === "claude-local-md"
            ? "/CLAUDE.local.md"
            : "/CLAUDE.md";
      return after.find((entity) => entity.kind === "memory" && livesAt(entity, target) && endsWithPath(entity.source.path, file)) ?? null;
    }
    case "copy-item": {
      const source = before.find((entity) => entity.id === change.entityId);
      if (!source) {
        return null;
      }
      const target = { scope: change.targetScope, project: change.targetProject };
      if (source.kind === "hook") {
        return (
          after.find(
            (entity) =>
              entity.kind === "hook" &&
              entity.id !== source.id &&
              livesAt(entity, target) &&
              entity.attrs.event === source.attrs.event &&
              entity.attrs.action === source.attrs.action,
          ) ?? null
        );
      }
      return named(after, source.kind, change.newName ?? source.name, target);
    }
    default:
      return null;
  }
}
