import { Layers } from "lucide-react";
import { IconButton } from "../components/ui/Button";
import { Segmented, type SegmentOption } from "../components/ui/Segmented";
import { toolIcon } from "../components/ui/ToolIcon";
import type { Tool } from "../lib/tools";

/** The value of the choice that shows every tool. A tool's id is never empty. */
const ALL = "";

interface ToolSwitchProps {
  /** The installed tools. */
  tools: Tool[];
  /** The id of the chosen tool, or null for all of them. */
  value: string | null;
  onChange: (toolId: string | null) => void;
  /** One button that steps through the choices, for the narrow sidebar. */
  collapsed: boolean;
}

/**
 * Whose things the screens show: every tool's, or one tool's. It is offered
 * only when more than one tool is installed, and lists only those.
 */
export function ToolSwitch({ tools, value, onChange, collapsed }: ToolSwitchProps) {
  if (tools.length < 2) {
    return null;
  }
  const options: SegmentOption<string>[] = [
    { value: ALL, label: "All tools", icon: Layers },
    ...tools.map((tool) => ({ value: tool.id, label: tool.name, icon: toolIcon(tool.id) })),
  ];
  const chosen = options.find((option) => option.value === (value ?? ALL)) ?? options[0];

  if (collapsed) {
    const next = options[(options.indexOf(chosen) + 1) % options.length];
    return (
      <IconButton
        icon={chosen.icon ?? Layers}
        label={`Showing ${chosen.label}. Switch to ${next.label}.`}
        onClick={() => onChange(next.value === ALL ? null : next.value)}
        className="mx-auto flex"
      />
    );
  }
  return (
    <div className="space-y-1">
      <Segmented
        label="Show the things of"
        value={chosen.value}
        onChange={(next) => onChange(next === ALL ? null : next)}
        options={options}
        variant="ink"
        fill
        iconsOnly
      />
      <p aria-hidden="true" className="truncate px-0.5 text-[11px] text-dim">
        Showing <span className="font-medium text-fg">{chosen.label}</span>
      </p>
    </div>
  );
}
