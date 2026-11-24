import {
  Compass,
  CopyCheck,
  LayoutDashboard,
  type LucideIcon,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Sun,
  Trash2,
  Waypoints,
} from "lucide-react";
import { IconButton } from "../components/ui/Button";
import { Kbd } from "../components/ui/Card";
import { Segmented, type SegmentOption } from "../components/ui/Segmented";
import type { Inventory, Kind } from "../lib/api";
import { formatCount, KIND_LABEL } from "../lib/format";
import { KIND_META } from "../lib/kinds";
import { modKey } from "../lib/platform";
import type { Tool } from "../lib/tools";
import type { ThemeMode } from "../theme/tokens";
import { HOME, listOf, type View } from "./routes";
import { LOGO } from "./logo";
import { ToolSwitch } from "./ToolSwitch";

interface SidebarProps {
  /** What the screens show: every tool's things, or those of the chosen one. */
  inventory: Inventory | null;
  /** The installed tools, and the one the screens are narrowed to. */
  tools: Tool[];
  tool: Tool | null;
  onTool: (toolId: string | null) => void;
  trashCount: number;
  duplicateCount: number;
  view: View;
  onView: (view: View) => void;
  onOpenPalette: () => void;
  theme: ThemeMode;
  onTheme: (mode: ThemeMode) => void;
  /** Icons only. */
  collapsed: boolean;
  /** Absent when the window is too narrow for the full sidebar. */
  onToggleCollapsed?: () => void;
}

const WORKSPACE_KINDS: Kind[] = ["project", "session"];
const CONFIG_KINDS: Kind[] = ["skill", "agent", "command", "hook", "mcp-server", "memory", "plugin", "setting"];

const THEME_OPTIONS: SegmentOption<ThemeMode>[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor, title: "Follow the operating system" },
];

function countOf(inventory: Inventory | null, kind: Kind): number {
  return inventory?.counts.find((entry) => entry.kind === kind)?.count ?? 0;
}

/** The app's mark: the letter a, its ring closed by three particles, beside a stem drawn as a cursor. */
export function Logo({ size = 32 }: { size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="grid shrink-0 place-items-center rounded-[9px] bg-primary text-on-primary shadow-primary"
      style={{ width: size, height: size }}
    >
      <svg viewBox={`0 0 ${LOGO.size} ${LOGO.size}`} width={size} height={size} fill="none" strokeWidth={LOGO.weight} strokeLinecap="round">
        <path d={LOGO.bowl} stroke="currentColor" />
        {LOGO.particles.map(([x, y, radius]) => (
          <circle key={radius} cx={x} cy={y} r={radius} fill="currentColor" />
        ))}
        {/* The cursor: the accent that stands out on the tile, which is dark in the light theme and light in the dark one. */}
        <path d={LOGO.stem} className="stroke-accent-on-primary" />
      </svg>
    </span>
  );
}

interface NavItemProps {
  icon: LucideIcon;
  label: string;
  selected: boolean;
  collapsed: boolean;
  count?: number;
  /** Draws the count as something to look at, not just a total. */
  attention?: boolean;
  onClick: () => void;
}

function NavItem({ icon: Icon, label, selected, collapsed, count, attention = false, onClick }: NavItemProps) {
  const hasCount = count !== undefined && count > 0;
  const spoken = hasCount ? `${label}, ${formatCount(count)}` : label;
  const chip = selected
    ? "bg-on-primary/15 text-on-primary"
    : attention
      ? "bg-warn-soft text-warn"
      : "bg-fg/[0.06] text-dim";
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={selected ? "page" : undefined}
      aria-label={collapsed ? spoken : undefined}
      title={collapsed ? spoken : undefined}
      className={`flex h-8 items-center gap-2.5 rounded-lg text-[13px] transition-colors duration-150 focus-visible:outline-offset-1 ${
        collapsed ? "mx-auto w-9 justify-center" : "w-full px-2.5 text-left"
      } ${selected ? "bg-primary font-medium text-on-primary shadow-primary" : "text-dim hover:bg-fg/[0.06] hover:text-fg"}`}
    >
      <Icon size={15} aria-hidden="true" className="shrink-0" />
      {!collapsed && (
        <>
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {hasCount && (
            <span className={`shrink-0 rounded-[5px] px-1.5 text-[11px] leading-[18px] ${chip}`}>{formatCount(count)}</span>
          )}
        </>
      )}
    </button>
  );
}

function Heading({ children, collapsed }: { children: string; collapsed: boolean }) {
  if (collapsed) {
    return <div role="separator" className="mx-3 my-2 border-t border-line" />;
  }
  return <h2 className="px-2.5 pt-4 pb-1 text-[11px] font-medium tracking-wider text-dim uppercase">{children}</h2>;
}

/** Section navigation: the screens on top, then the kinds of item by what you do with them. */
export function Sidebar({
  inventory,
  tools,
  tool,
  onTool,
  trashCount,
  duplicateCount,
  view,
  onView,
  onOpenPalette,
  theme,
  onTheme,
  collapsed,
  onToggleCollapsed,
}: SidebarProps) {
  const kindItem = (kind: Kind) => (
    <li key={kind}>
      <NavItem
        icon={KIND_META[kind].icon}
        label={KIND_LABEL[kind]}
        count={countOf(inventory, kind)}
        collapsed={collapsed}
        selected={view.type === "kind" && view.kind === kind}
        onClick={() => onView(listOf(kind))}
      />
    </li>
  );

  const nextTheme = THEME_OPTIONS[(THEME_OPTIONS.findIndex((option) => option.value === theme) + 1) % THEME_OPTIONS.length];
  const currentTheme = THEME_OPTIONS.find((option) => option.value === theme) ?? THEME_OPTIONS[2];

  return (
    <aside className={`flex shrink-0 flex-col border-r border-line bg-sidebar ${collapsed ? "w-14" : "w-60"}`}>
      <div className={`flex shrink-0 items-center gap-2.5 pt-3 pb-2 ${collapsed ? "flex-col px-0" : "px-3"}`}>
        <Logo />
        {!collapsed && (
          <div className="min-w-0 flex-1 leading-tight">
            <p className="truncate text-sm font-semibold">agentropy</p>
            <p className="truncate text-[11px] text-dim">AI control panel</p>
          </div>
        )}
        {onToggleCollapsed && (
          <IconButton
            icon={collapsed ? PanelLeftOpen : PanelLeftClose}
            label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            size="sm"
            onClick={onToggleCollapsed}
          />
        )}
      </div>

      <div className={`shrink-0 pb-1 ${collapsed ? "px-0" : "px-3"}`}>
        {collapsed ? (
          <IconButton icon={Search} label={`Search (${modKey()}+K)`} onClick={onOpenPalette} className="mx-auto flex" />
        ) : (
          <button
            type="button"
            onClick={onOpenPalette}
            className="flex h-8 w-full items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-[13px] text-dim shadow-card transition-colors duration-150 hover:text-fg"
          >
            <Search size={14} aria-hidden="true" className="shrink-0" />
            <span className="min-w-0 flex-1 truncate text-left">Search…</span>
            <span aria-hidden="true" className="flex shrink-0 gap-0.5">
              <Kbd>{modKey()}</Kbd>
              <Kbd>K</Kbd>
            </span>
          </button>
        )}
      </div>

      {tools.length > 1 && (
        <div className={`shrink-0 pt-1.5 pb-1 ${collapsed ? "px-0" : "px-3"}`}>
          <ToolSwitch tools={tools} value={tool?.id ?? null} onChange={onTool} collapsed={collapsed} />
        </div>
      )}

      <nav aria-label="Sections" className={`min-h-0 flex-1 overflow-y-auto pb-3 ${collapsed ? "px-0" : "px-3"}`}>
        <ul className="space-y-0.5 pt-2">
          <li>
            <NavItem icon={LayoutDashboard} label="Overview" collapsed={collapsed} selected={view.type === "overview"} onClick={() => onView(HOME)} />
          </li>
          <li>
            <NavItem
              icon={Waypoints}
              label="Map"
              collapsed={collapsed}
              selected={view.type === "map"}
              onClick={() => onView({ type: "map", focus: null })}
            />
          </li>
          <li>
            <NavItem
              icon={Compass}
              label="Discover"
              collapsed={collapsed}
              selected={view.type === "discover"}
              onClick={() => onView({ type: "discover", kind: "skill" })}
            />
          </li>
        </ul>

        <Heading collapsed={collapsed}>Workspace</Heading>
        <ul className="space-y-0.5">{WORKSPACE_KINDS.map(kindItem)}</ul>

        <Heading collapsed={collapsed}>Configuration</Heading>
        <ul className="space-y-0.5">{CONFIG_KINDS.map(kindItem)}</ul>

        <Heading collapsed={collapsed}>Maintenance</Heading>
        <ul className="space-y-0.5">
          <li>
            <NavItem
              icon={CopyCheck}
              label="Duplicates"
              count={duplicateCount}
              attention
              collapsed={collapsed}
              selected={view.type === "duplicates"}
              onClick={() => onView({ type: "duplicates" })}
            />
          </li>
          <li>
            <NavItem
              icon={Trash2}
              label="Trash"
              count={trashCount}
              collapsed={collapsed}
              selected={view.type === "trash"}
              onClick={() => onView({ type: "trash" })}
            />
          </li>
        </ul>
      </nav>

      <div className={`shrink-0 border-t border-line py-2.5 ${collapsed ? "px-0" : "px-3"}`}>
        {collapsed ? (
          <IconButton
            icon={currentTheme.icon ?? Monitor}
            label={`Theme: ${currentTheme.label}. Switch to ${nextTheme.label}.`}
            onClick={() => onTheme(nextTheme.value)}
            className="mx-auto flex"
          />
        ) : (
          <Segmented label="Colour theme" value={theme} onChange={onTheme} options={THEME_OPTIONS} variant="ink" size="sm" fill />
        )}
      </div>
    </aside>
  );
}
