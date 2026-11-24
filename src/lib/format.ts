// Text formatting for readouts: sizes, counts, times and the words used for
// kinds, scopes and states. One concept has one name everywhere.

import type { Kind, Scope, Status } from "./api";

const UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** `1536` -> `1.5 KB`. Binary units, one decimal above bytes. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${Math.round(value)} B` : `${value.toFixed(1)} ${UNITS[unit]}`;
}

/** Thousands separators that survive a monospace layout: `12 345`. */
export function formatCount(value: number): string {
  return Math.round(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

/** `22185` -> `22.2k`, `1161856318` -> `1.2B`: for download, star and token counts. */
export function formatCompact(value: number): string {
  if (value < 1000) {
    return String(Math.round(value));
  }
  const [unit, size] = value < 999_950 ? ["k", 1000] : value < 999_950_000 ? ["M", 1_000_000] : ["B", 1_000_000_000];
  return `${(value / size).toFixed(1).replace(/\.0$/, "")}${unit}`;
}

/** `3 skills`, `1 skill`. */
export function plural(count: number, one: string, many: string = `${one}s`): string {
  return `${formatCount(count)} ${count === 1 ? one : many}`;
}

function two(value: number): string {
  return value.toString().padStart(2, "0");
}

/** Local `YYYY-MM-DD HH:MM`, or an em dash when unknown. */
export function formatTime(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) {
    return "—";
  }
  const date = new Date(ms);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * How long something took, in the two largest units that say something:
 * `0.4 s`, `4.2 s`, `38 s`, `12 min 3 s`, `1 h 10 min`, `2 d 4 h`. An em dash
 * when unknown.
 */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) {
    return "—";
  }
  if (ms < 50) {
    return ms === 0 ? "0 s" : "under 0.1 s";
  }
  if (ms < 9_950) {
    return `${(ms / 1000).toFixed(1)} s`;
  }
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) {
    return `${seconds} s`;
  }
  const pair = (big: number, bigUnit: string, small: number, smallUnit: string) =>
    small === 0 ? `${big} ${bigUnit}` : `${big} ${bigUnit} ${small} ${smallUnit}`;
  if (seconds < 3600) {
    return pair(Math.floor(seconds / 60), "min", seconds % 60, "s");
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 24 * 60) {
    return pair(Math.floor(minutes / 60), "h", minutes % 60, "min");
  }
  const hours = Math.round(minutes / 60);
  return pair(Math.floor(hours / 24), "d", hours % 24, "h");
}

/** Local time of day with seconds, `13:25:07`, or an em dash when unknown. */
export function formatClock(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) {
    return "—";
  }
  const date = new Date(ms);
  return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

/** `5 min ago`, `3 d ago`; a date once it is more than a month old. */
export function formatRelative(ms: number | null | undefined, now: number = Date.now()): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) {
    return "—";
  }
  const age = now - ms;
  if (age < MINUTE) {
    return "just now";
  }
  if (age < HOUR) {
    return `${Math.floor(age / MINUTE)} min ago`;
  }
  if (age < DAY) {
    return `${Math.floor(age / HOUR)} h ago`;
  }
  if (age < 31 * DAY) {
    return `${Math.floor(age / DAY)} d ago`;
  }
  return formatTime(ms).slice(0, 10);
}

/** The plural name of a kind: a list title, a navigation entry. */
export const KIND_LABEL: Record<Kind, string> = {
  project: "Projects",
  session: "Sessions",
  memory: "Memory & rules",
  skill: "Skills",
  command: "Commands",
  agent: "Subagents",
  hook: "Hooks",
  "mcp-server": "MCP servers",
  plugin: "Plugins",
  setting: "Settings",
};

/** One item of a kind, in running text: `Delete this skill`. */
export const KIND_ONE: Record<Kind, string> = {
  project: "project",
  session: "session",
  memory: "memory file",
  skill: "skill",
  command: "command",
  agent: "subagent",
  hook: "hook",
  "mcp-server": "MCP server",
  plugin: "plugin",
  setting: "settings file",
};

/** The short tag shown beside an item, so kind is never colour-only. */
export const KIND_TAG: Record<Kind, string> = {
  project: "Project",
  session: "Session",
  memory: "Memory",
  skill: "Skill",
  command: "Command",
  agent: "Subagent",
  hook: "Hook",
  "mcp-server": "MCP",
  plugin: "Plugin",
  setting: "Setting",
};

export const KIND_ORDER: Kind[] = [
  "project",
  "session",
  "skill",
  "agent",
  "command",
  "hook",
  "mcp-server",
  "memory",
  "plugin",
  "setting",
];

/** `user` scope is called Global everywhere: it applies in every project. */
export const SCOPE_LABEL: Record<Scope, string> = {
  managed: "Managed",
  user: "Global",
  project: "Project",
  "project-local": "Local",
  plugin: "Plugin",
  builtin: "Built-in",
};

export const STATUS_LABEL: Record<Status, string> = {
  active: "Active",
  disabled: "Disabled",
  shadowed: "Shadowed",
  broken: "Broken",
  orphaned: "Orphaned",
};

export const SURFACE_LABEL: Record<string, string> = {
  "claude-code": "Claude Code",
  "claude-desktop": "Claude desktop",
  codex: "Codex",
  antigravity: "Antigravity",
};

export function surfaceLabel(surface: string): string {
  return SURFACE_LABEL[surface] ?? surface;
}

/** Attribute names that read better in other words than their key. */
const ATTR_LABEL: Record<string, string> = {
  cwd: "Working folder",
  userMessages: "Prompts",
  assistantMessages: "Replies",
  usedSkills: "Skills used",
  usedMcpServers: "MCP servers used",
  usedAgents: "Subagents used",
  usedPlugins: "Plugins used",
  envNames: "Environment variables",
  headerNames: "Headers",
  keyCount: "Keys",
};

/** Short words that are written in capitals. */
const ACRONYMS = /\b(id|url|mcp|json|api)\b/g;

/** `transcriptBytes` -> `Transcript bytes`, `sessionId` -> `Session ID`. */
export function attrLabel(key: string): string {
  if (Object.hasOwn(ATTR_LABEL, key)) {
    return ATTR_LABEL[key];
  }
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]/g, " ")
    .toLowerCase();
  return (words.charAt(0).toUpperCase() + words.slice(1)).replace(ACRONYMS, (word) => word.toUpperCase());
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** One entry of a list attribute. A named entry with a count (what a session used) reads `name ×3`. */
function listItem(item: unknown): string {
  if (typeof item === "string") {
    return item;
  }
  if (typeof item === "object" && item !== null && typeof (item as { name?: unknown }).name === "string") {
    const { name, count } = item as { name: string; count?: unknown };
    return typeof count === "number" ? `${name} ×${formatCount(count)}` : name;
  }
  return JSON.stringify(item);
}

/** Render one tool-specific attribute as text. Byte counts become sizes. */
export function attrValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  if (typeof value === "number") {
    return /bytes$/i.test(key) ? formatBytes(value) : formatCount(value);
  }
  if (typeof value === "boolean") {
    return value ? "Yes" : "No";
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? "—" : value.map(listItem).join(", ");
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  if (typeof value === "string" && ISO_TIME.test(value)) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? value : formatTime(parsed);
  }
  return String(value);
}
