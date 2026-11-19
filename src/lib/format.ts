// Text formatting for readouts. Everything is fixed-width friendly.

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

/** Split a count into dim leading zeros and bright digits, instrument-style. */
export function padCount(value: number, width: number): { zeros: string; digits: string } {
  const digits = Math.round(value).toString();
  return { zeros: "0".repeat(Math.max(0, width - digits.length)), digits };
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

export const KIND_LABEL: Record<Kind, string> = {
  project: "PROJECTS",
  session: "SESSIONS",
  memory: "MEMORY",
  skill: "SKILLS",
  command: "COMMANDS",
  agent: "AGENTS",
  hook: "HOOKS",
  "mcp-server": "MCP SERVERS",
  plugin: "PLUGINS",
  setting: "SETTINGS",
};

/** The short tag shown beside every item, so kind is never colour-only. */
export const KIND_TAG: Record<Kind, string> = {
  project: "PROJECT",
  session: "SESSION",
  memory: "MEMORY",
  skill: "SKILL",
  command: "COMMAND",
  agent: "AGENT",
  hook: "HOOK",
  "mcp-server": "MCP",
  plugin: "PLUGIN",
  setting: "SETTING",
};

export const KIND_ORDER: Kind[] = [
  "project",
  "session",
  "memory",
  "skill",
  "command",
  "agent",
  "hook",
  "mcp-server",
  "plugin",
  "setting",
];

export const SCOPE_LABEL: Record<Scope, string> = {
  managed: "MANAGED",
  user: "USER",
  project: "PROJECT",
  "project-local": "LOCAL",
  plugin: "PLUGIN",
  builtin: "BUILTIN",
};

export const STATUS_LABEL: Record<Status, string> = {
  active: "OK",
  disabled: "OFF",
  shadowed: "SHADOWED",
  broken: "BROKEN",
  orphaned: "ORPHANED",
};

export const SURFACE_LABEL: Record<string, string> = {
  "claude-code": "CLAUDE CODE",
  "claude-desktop": "CLAUDE DESKTOP",
};

export function surfaceLabel(surface: string): string {
  return SURFACE_LABEL[surface] ?? surface.toUpperCase();
}

/** `transcriptBytes` -> `TRANSCRIPT BYTES`. */
export function attrLabel(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]/g, " ")
    .toUpperCase();
}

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
    return value ? "YES" : "NO";
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? "—" : value.map(listItem).join("  ");
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}
