import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { Kind, Level, Scope, Status } from "../../lib/api";
import { SCOPE_LABEL, STATUS_LABEL } from "../../lib/format";
import { KIND_META } from "../../lib/kinds";

export type Tone = "neutral" | "accent" | "success" | "warn" | "danger" | "violet" | "teal" | "outline";

const TONE_CLASS: Record<Tone, string> = {
  neutral: "bg-raised text-dim",
  accent: "bg-accent-soft text-accent",
  success: "bg-success-soft text-success",
  warn: "bg-warn-soft text-warn",
  danger: "bg-danger-soft text-danger",
  violet: "bg-violet-soft text-violet",
  teal: "bg-teal-soft text-teal",
  outline: "border border-line text-dim",
};

interface BadgeProps {
  children: ReactNode;
  tone?: Tone;
  icon?: LucideIcon;
  title?: string;
}

/** A small label. The text carries the meaning; the colour only reinforces it. */
export function Badge({ children, tone = "neutral", icon: Icon, title }: BadgeProps) {
  return (
    <span
      title={title}
      className={`inline-flex h-[18px] shrink-0 items-center gap-1 rounded-[5px] px-1.5 text-[11px] leading-none font-medium whitespace-nowrap ${TONE_CLASS[tone]}`}
    >
      {Icon && <Icon size={11} aria-hidden="true" />}
      {children}
    </span>
  );
}

/** Scope colours, used the same way in lists, the map and dialogs. */
export const SCOPE_TONE: Record<Scope, Tone> = {
  managed: "outline",
  user: "neutral",
  project: "accent",
  "project-local": "teal",
  plugin: "violet",
  builtin: "outline",
};

const SCOPE_HINT: Record<Scope, string> = {
  managed: "Set by your organisation",
  user: "Global: applies in every project",
  project: "Lives in one project folder, shared with the team",
  "project-local": "Applies to one project, kept on this machine only",
  plugin: "Provided by an installed plugin",
  builtin: "Built into the tool",
};

export function ScopeBadge({ scope }: { scope: Scope }) {
  return (
    <Badge tone={SCOPE_TONE[scope]} title={SCOPE_HINT[scope]}>
      {SCOPE_LABEL[scope]}
    </Badge>
  );
}

const STATUS_TONE: Record<Status, Tone> = {
  active: "success",
  disabled: "neutral",
  shadowed: "warn",
  broken: "danger",
  orphaned: "warn",
};

const STATUS_HINT: Record<Status, string> = {
  active: "In use",
  disabled: "Switched off",
  shadowed: "Another item with the same name takes precedence",
  broken: "Could not be read or is missing files",
  orphaned: "The folder it belongs to is gone",
};

/** The state of an item. Healthy items show nothing unless `showActive` is set: a list of "Active" is noise. */
export function StatusBadge({ status, showActive = false }: { status: Status; showActive?: boolean }) {
  if (status === "active" && !showActive) {
    return null;
  }
  return (
    <Badge tone={STATUS_TONE[status]} title={STATUS_HINT[status]}>
      {STATUS_LABEL[status]}
    </Badge>
  );
}

const LEVEL: Record<Level, { label: string; tone: Tone }> = {
  info: { label: "Info", tone: "accent" },
  warn: { label: "Warning", tone: "warn" },
  error: { label: "Error", tone: "danger" },
};

export function LevelBadge({ level }: { level: Level }) {
  return <Badge tone={LEVEL[level].tone}>{LEVEL[level].label}</Badge>;
}

const TILE_SIZE = {
  sm: { box: "h-6 w-6 rounded-md", icon: 13 },
  md: { box: "h-8 w-8 rounded-lg", icon: 15 },
  lg: { box: "h-10 w-10 rounded-[10px]", icon: 18 },
} as const;

interface IconTileProps {
  icon: LucideIcon;
  size?: keyof typeof TILE_SIZE;
  tone?: Tone;
}

/** An icon on a soft square, as used beside names in lists and headers. */
export function IconTile({ icon: Icon, size = "md", tone = "neutral" }: IconTileProps) {
  const dimensions = TILE_SIZE[size];
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center ${dimensions.box} ${TONE_CLASS[tone]}`}>
      <Icon size={dimensions.icon} />
    </span>
  );
}

/** The icon of a kind of item, tinted by the scope it lives in when one is given. */
export function KindTile({ kind, scope, size = "md" }: { kind: Kind; scope?: Scope; size?: keyof typeof TILE_SIZE }) {
  return <IconTile icon={KIND_META[kind].icon} size={size} tone={scope ? SCOPE_TONE[scope] : "neutral"} />;
}
