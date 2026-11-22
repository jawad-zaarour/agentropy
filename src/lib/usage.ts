// What sessions used, read from the lists the scan attaches to each session.
// Pure: no React, no DOM.

import type { Entity, Kind } from "./api";

export type UseList = "usedSkills" | "usedMcpServers" | "usedAgents" | "usedPlugins";

export const USE_LIST_KEYS: UseList[] = ["usedSkills", "usedMcpServers", "usedAgents", "usedPlugins"];

/** The kinds of item whose use the transcripts record. */
export const USAGE_KINDS: ReadonlySet<Kind> = new Set<Kind>(["skill", "agent", "mcp-server", "plugin"]);

export interface UsedEntry {
  name: string;
  count: number;
  /** The id of the local item, when there is one. */
  id: string | null;
  builtIn: boolean;
}

/** One of a session's "used" lists, with anything malformed left out. */
export function usedEntries(entity: Entity, list: UseList): UsedEntry[] {
  const raw = entity.attrs[list];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.flatMap((item): UsedEntry[] => {
    if (typeof item !== "object" || item === null) {
      return [];
    }
    const record = item as Record<string, unknown>;
    if (typeof record.name !== "string") {
      return [];
    }
    return [
      {
        name: record.name,
        count: typeof record.count === "number" ? record.count : 1,
        id: typeof record.id === "string" ? record.id : null,
        builtIn: record.builtIn === true,
      },
    ];
  });
}

export interface Usage {
  /** How many sessions used the item. */
  sessions: number;
  /** How many times in total. */
  uses: number;
}

/**
 * How much each item was used, by item id. Only uses the transcripts record
 * are counted: older sessions carry no marks, so "not in this map" means
 * "no recorded use", not "never used".
 */
export function usageByEntity(entities: Entity[]): Map<string, Usage> {
  const usage = new Map<string, Usage>();
  for (const entity of entities) {
    if (entity.kind !== "session") {
      continue;
    }
    // Two names for one item (`docs` and `plugin:docs`) count as one use of it in this session.
    const inSession = new Map<string, number>();
    for (const list of USE_LIST_KEYS) {
      for (const entry of usedEntries(entity, list)) {
        if (entry.id !== null) {
          inSession.set(entry.id, (inSession.get(entry.id) ?? 0) + entry.count);
        }
      }
    }
    for (const [id, count] of inSession) {
      const known = usage.get(id);
      if (known) {
        known.sessions += 1;
        known.uses += count;
      } else {
        usage.set(id, { sessions: 1, uses: count });
      }
    }
  }
  return usage;
}
