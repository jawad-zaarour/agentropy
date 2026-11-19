import type { ReactNode } from "react";
import type { Level, Scope, Status } from "../../lib/api";
import { SCOPE_LABEL, STATUS_LABEL } from "../../lib/format";

export type Tone = "fg" | "dim" | "accent" | "cyan" | "danger";

const TONE_CLASS: Record<Tone, string> = {
  fg: "text-fg",
  dim: "text-dim",
  accent: "text-accent",
  cyan: "text-cyan",
  danger: "text-danger",
};

/** `[LABEL]`. The text carries the meaning; colour only reinforces it. */
export function Tag({ children, tone = "dim" }: { children: ReactNode; tone?: Tone }) {
  return <span className={`whitespace-nowrap ${TONE_CLASS[tone]}`}>[{children}]</span>;
}

// Scope colours follow the legend in docs/design.md:
// user = primary, project = cyan, plugin = accent.
const SCOPE_TONE: Record<Scope, Tone> = {
  managed: "dim",
  user: "fg",
  project: "cyan",
  "project-local": "cyan",
  plugin: "accent",
  builtin: "dim",
};

const STATUS_TONE: Record<Status, Tone> = {
  active: "fg",
  disabled: "dim",
  shadowed: "accent",
  broken: "danger",
  orphaned: "accent",
};

export function ScopeTag({ scope }: { scope: Scope }) {
  return <Tag tone={SCOPE_TONE[scope]}>{SCOPE_LABEL[scope]}</Tag>;
}

export function StatusTag({ status }: { status: Status }) {
  return <Tag tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Tag>;
}

const LEVEL: Record<Level, { label: string; tone: Tone }> = {
  info: { label: "INFO", tone: "cyan" },
  warn: { label: "WARN", tone: "accent" },
  error: { label: "ERR", tone: "danger" },
};

export function LevelTag({ level }: { level: Level }) {
  return <Tag tone={LEVEL[level].tone}>{LEVEL[level].label}</Tag>;
}
