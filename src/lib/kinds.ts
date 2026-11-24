// What the interface knows about each kind of item: its icon, what it is in
// one sentence, and what can be done with it. Screens read this table instead
// of repeating `if (kind === ...)` chains.

import {
  Bot,
  Brain,
  FolderGit2,
  type LucideIcon,
  MessagesSquare,
  Puzzle,
  Server,
  Settings2,
  Sparkles,
  SquareSlash,
  Webhook,
} from "lucide-react";
import type { CatalogKind, Entity, Kind, Scope } from "./api";

/** Where a new item goes: Global, or one project. */
export interface CreateTarget {
  scope: Scope;
  /** The project key, or null for Global. */
  project: string | null;
}

export const GLOBAL_TARGET: CreateTarget = { scope: "user", project: null };

/** The kinds the app can create. */
export type CreateKind = "skill" | "agent" | "hook" | "mcp-server" | "memory";

export interface KindMeta {
  icon: LucideIcon;
  /** What this kind of item is, in one plain sentence. */
  help: string;
  /** The label of the button that creates one, when the app can. */
  create: string | null;
  /** The community catalog section that offers this kind, if any. */
  catalog: CatalogKind | null;
  /** Can be copied to another project or to Global. */
  copyable: boolean;
  /** How removing one is worded, when the app can remove it. */
  remove: { action: string; explain: string } | null;
}

export const KIND_META: Record<Kind, KindMeta> = {
  project: {
    icon: FolderGit2,
    help: "A project is a folder where you have used one of your AI tools. It has its own sessions and can add its own memory, skills and MCP servers.",
    create: null,
    catalog: null,
    copyable: false,
    remove: {
      action: "Delete records…",
      explain: "Removes what the tools keep about this project: their sessions and records of it. Your project folder is not touched.",
    },
  },
  session: {
    icon: MessagesSquare,
    help: "A session is one saved conversation. Open it in the map to see which skills, MCP servers and subagents it used.",
    create: null,
    catalog: null,
    copyable: false,
    remove: {
      action: "Delete session…",
      explain: "Moves this conversation to the trash. You can restore it for 30 days.",
    },
  },
  memory: {
    icon: Brain,
    help: "Memory files are instructions a tool reads when a session starts: CLAUDE.md, AGENTS.md, GEMINI.md, rules, and the notes a tool keeps by itself.",
    create: "New rule",
    catalog: null,
    copyable: true,
    remove: {
      action: "Delete file…",
      explain: "Moves this file to the trash. You can restore it for 30 days.",
    },
  },
  skill: {
    icon: Sparkles,
    help: "A skill is a folder of instructions that a tool loads when a task calls for it. Every tool reads the same form.",
    create: "New skill",
    catalog: "skill",
    copyable: true,
    remove: {
      action: "Delete skill…",
      explain: "Moves this skill to the trash. You can restore it for 30 days.",
    },
  },
  command: {
    icon: SquareSlash,
    help: "A command is a saved prompt you run by typing /name.",
    create: null,
    catalog: null,
    copyable: true,
    remove: {
      action: "Delete command…",
      explain: "Moves this command's file to the trash. You can restore it for 30 days.",
    },
  },
  agent: {
    icon: Bot,
    help: "A subagent is a helper with its own instructions that a tool can hand work to.",
    create: "New subagent",
    catalog: "agent",
    copyable: true,
    remove: {
      action: "Delete subagent…",
      explain: "Moves this subagent file to the trash. You can restore it for 30 days.",
    },
  },
  hook: {
    icon: Webhook,
    help: "A hook runs a command of yours at a set moment, for example before a tool is used.",
    create: "New hook",
    catalog: "hook",
    copyable: true,
    remove: {
      action: "Remove hook…",
      explain: "Removes this hook from its settings file. The previous file is kept in the trash for 30 days.",
    },
  },
  "mcp-server": {
    icon: Server,
    help: "An MCP server gives a tool extra abilities, such as a database, a browser or an issue tracker.",
    create: "Add MCP server",
    catalog: null,
    copyable: true,
    remove: {
      action: "Remove server…",
      explain: "Removes this server from the tool's settings. What was there is kept in the trash for 30 days.",
    },
  },
  plugin: {
    icon: Puzzle,
    help: "A plugin is a package that can provide skills, commands, subagents, hooks and MCP servers.",
    create: null,
    catalog: "plugin",
    copyable: false,
    remove: {
      action: "Uninstall plugin…",
      explain: "Asks Claude Code to uninstall this plugin. What the plugin saved for itself is kept, and it can be installed again from the catalog.",
    },
  },
  setting: {
    icon: Settings2,
    help: "Settings files control permissions, hooks, the model and other behaviour.",
    create: null,
    catalog: null,
    copyable: false,
    remove: null,
  },
};

/** The kinds that can be created, in the order they are offered. */
export const CREATE_KINDS: CreateKind[] = ["skill", "agent", "hook", "mcp-server", "memory"];

/** The kinds the community catalog offers. */
export const CATALOG_KINDS: CatalogKind[] = ["skill", "agent", "hook", "plugin"];

export function isCreateKind(kind: Kind): kind is CreateKind {
  return (CREATE_KINDS as Kind[]).includes(kind);
}

/** An MCP server the app can edit: not provided by a plugin, and not the desktop app's own file. */
export function isEditableMcp(entity: Entity): boolean {
  return (
    entity.kind === "mcp-server" &&
    entity.scope !== "plugin" &&
    entity.scope !== "managed" &&
    entity.scope !== "builtin" &&
    !entity.source.path.endsWith("claude_desktop_config.json")
  );
}
