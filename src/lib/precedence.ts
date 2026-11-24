// Which copy wins when the same name exists in several places.
//
// Claude Code lets a skill, a subagent or an MCP server be defined for the
// whole machine, for one project, or by a plugin. When two definitions share
// a name, one is used and the other is silently ignored, and which one
// depends on the kind of item. That is the usual answer to "why does my
// change do nothing?", and nothing on disk shows it.
//
// The order is taken from Claude Code's documentation (read 2026-11-22):
//
// - skills: managed, then personal (`~/.claude/skills`), then project. A
//   plugin's skills are called `plugin:skill`, so they never clash.
//   https://code.claude.com/docs/en/skills
// - subagents: managed, then project, then user, then plugin.
//   https://code.claude.com/docs/en/sub-agents
// - MCP servers: local, then project (`.mcp.json`), then user, then plugin.
//   The whole definition is taken from the winner; fields are not merged.
//   https://code.claude.com/docs/en/mcp
// - a skill is used instead of a command file of the same name.
//
// Hooks, memory files and rules are not here: all of them apply together.
// Pure: no React, no DOM.

import type { Entity, Kind } from "./api";

export interface Override {
  /** The item that is ignored. */
  loserId: string;
  /** The item that is used instead. */
  winnerId: string;
  /** The project in which this happens, by key. Null: wherever the ignored item would apply. */
  project: string | null;
}

/** The kinds for which one definition can hide another. */
export const PRECEDENCE_KINDS: ReadonlySet<Kind> = new Set<Kind>(["skill", "agent", "mcp-server", "command"]);

/** Something Claude Code would load: not switched off, not unreadable. */
function loads(entity: Entity): boolean {
  return entity.status !== "disabled" && entity.status !== "broken";
}

/** An MCP server of the desktop app is read by another program, so it competes with nothing here. */
function readByClaudeCode(entity: Entity): boolean {
  return !entity.source.path.endsWith("claude_desktop_config.json");
}

/**
 * The order below is Claude Code's. What another tool reads follows that
 * tool's own order, which is not claimed here: a skill of Codex never hides
 * one of Claude Code, and nothing is said about which of Codex's own wins.
 */
function forClaudeCode(entity: Entity): boolean {
  return entity.consumers.length === 0 ? entity.provider === "claude" : entity.consumers.includes("claude-code");
}

interface Named {
  managed: Entity[];
  user: Entity[];
  plugin: Entity[];
  /** By project key. */
  project: Map<string, Entity[]>;
  local: Map<string, Entity[]>;
}

function byName(entities: Entity[], kind: Kind): Map<string, Named> {
  const names = new Map<string, Named>();
  for (const entity of entities) {
    if (entity.kind !== kind || !forClaudeCode(entity) || !loads(entity) || (kind === "mcp-server" && !readByClaudeCode(entity))) {
      continue;
    }
    let named = names.get(entity.name);
    if (!named) {
      named = { managed: [], user: [], plugin: [], project: new Map(), local: new Map() };
      names.set(entity.name, named);
    }
    const inProject = (map: Map<string, Entity[]>) => {
      if (entity.project !== null) {
        map.set(entity.project, [...(map.get(entity.project) ?? []), entity]);
      }
    };
    switch (entity.scope) {
      case "managed":
      case "builtin":
        named.managed.push(entity);
        break;
      case "user":
        named.user.push(entity);
        break;
      case "plugin":
        named.plugin.push(entity);
        break;
      case "project":
        inProject(named.project);
        break;
      case "project-local":
        inProject(named.local);
        break;
    }
  }
  return names;
}

/** Every case of one definition being ignored in favour of another of the same name. */
export function findOverrides(entities: Entity[]): Override[] {
  const found: Override[] = [];
  const lose = (losers: Entity[], winner: Entity | undefined, project: string | null) => {
    if (!winner) {
      return;
    }
    for (const loser of losers) {
      if (loser.id !== winner.id) {
        found.push({ loserId: loser.id, winnerId: winner.id, project });
      }
    }
  };
  const projectsOf = (named: Named) => new Set([...named.project.keys(), ...named.local.keys()]);

  // Skills: managed, then personal, then project. Plugin skills are namespaced.
  for (const named of byName(entities, "skill").values()) {
    const everywhere = named.managed[0] ?? named.user[0];
    if (named.managed[0]) {
      lose(named.user, named.managed[0], null);
    }
    for (const [project, own] of named.project) {
      lose(own, everywhere, project);
    }
  }

  // Subagents: managed, then project, then user, then plugin.
  for (const named of byName(entities, "agent").values()) {
    const managed = named.managed[0];
    lose([...named.user, ...named.plugin], managed, null);
    for (const [project, own] of named.project) {
      lose(own, managed, project);
      if (!managed) {
        lose([...named.user, ...named.plugin], own[0], project);
      }
    }
    if (!managed) {
      lose(named.plugin, named.user[0], null);
    }
  }

  // MCP servers: local, then project, then user, then plugin.
  for (const named of byName(entities, "mcp-server").values()) {
    for (const project of projectsOf(named)) {
      const local = named.local.get(project)?.[0];
      const shared = named.project.get(project) ?? [];
      lose(shared, local, project);
      lose([...named.user, ...named.plugin], local ?? shared[0], project);
    }
    lose(named.plugin, named.user[0], null);
  }

  // A skill is used instead of a command file of the same name.
  const skills = byName(entities, "skill");
  for (const [name, named] of byName(entities, "command")) {
    const skill = skills.get(name);
    if (!skill) {
      continue;
    }
    const everywhere = skill.managed[0] ?? skill.user[0];
    lose(named.user, everywhere, null);
    for (const [project, own] of named.project) {
      lose(own, everywhere ?? skill.project.get(project)?.[0], project);
    }
    if (!everywhere) {
      for (const [project, own] of skill.project) {
        lose(named.user, own[0], project);
      }
    }
  }
  return found;
}

export interface Overrides {
  all: Override[];
  /** What each ignored item loses to, and where. */
  byLoser: Map<string, Override[]>;
  /** What each winning item is used instead of. */
  byWinner: Map<string, Override[]>;
  /**
   * Items that are ignored wherever they would apply: a project's own item
   * that loses in its project, or anything that loses everywhere.
   */
  never: Set<string>;
}

export function indexOverrides(entities: Entity[]): Overrides {
  const all = findOverrides(entities);
  const byLoser = new Map<string, Override[]>();
  const byWinner = new Map<string, Override[]>();
  for (const override of all) {
    byLoser.set(override.loserId, [...(byLoser.get(override.loserId) ?? []), override]);
    byWinner.set(override.winnerId, [...(byWinner.get(override.winnerId) ?? []), override]);
  }
  const scopes = new Map(entities.map((entity) => [entity.id, entity]));
  const never = new Set<string>();
  for (const [loserId, overrides] of byLoser) {
    const loser = scopes.get(loserId);
    const ownProject = loser?.project ?? null;
    if (overrides.some((override) => override.project === null || (ownProject !== null && override.project === ownProject))) {
      never.add(loserId);
    }
  }
  return { all, byLoser, byWinner, never };
}

export interface OverrideNote {
  text: string;
  /** The other item of the pair, to open from the note. */
  otherId: string;
}

const PLACE: Record<Entity["scope"], string> = {
  managed: "the one set by your organisation",
  builtin: "the built-in one",
  user: "the Global one",
  project: "the project's own",
  "project-local": "the project's local one",
  plugin: "the one a plugin provides",
};

/** Sentences for an item's detail pane: where it is ignored and why, and what it replaces. */
export function overrideNotes(entity: Entity, overrides: Overrides, entities: Entity[], projectName: (key: string) => string): OverrideNote[] {
  const byId = new Map(entities.map((other) => [other.id, other]));
  const notes: OverrideNote[] = [];
  for (const override of overrides.byLoser.get(entity.id) ?? []) {
    const winner = byId.get(override.winnerId);
    if (!winner) {
      continue;
    }
    const where = override.project === null || override.project === entity.project ? "" : ` in ${projectName(override.project)}`;
    notes.push({
      text: `Not used${where}: ${PLACE[winner.scope]} of the same name comes first (${winner.kind === entity.kind ? "" : `the skill `}${winner.name}).`,
      otherId: winner.id,
    });
  }
  for (const override of overrides.byWinner.get(entity.id) ?? []) {
    const loser = byId.get(override.loserId);
    if (!loser) {
      continue;
    }
    const where = override.project === null || override.project === entity.project ? "" : ` in ${projectName(override.project)}`;
    notes.push({
      text: `Used${where} instead of ${PLACE[loser.scope]} of the same name${loser.kind === entity.kind ? "" : ` (the command /${loser.name})`}.`,
      otherId: loser.id,
    });
  }
  return notes;
}
