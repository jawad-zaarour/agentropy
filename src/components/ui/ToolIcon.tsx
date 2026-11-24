import type { ComponentType } from "react";
import { MARK, markOf } from "../../lib/toolIcons";

interface ToolIconProps {
  /** The tool's id. */
  tool: string;
  size?: number | string;
  className?: string;
}

/** A tool's mark. It is decoration: the tool's name is always said beside it or in a label. */
export function ToolIcon({ tool, size = 14, className }: ToolIconProps) {
  const mark = markOf(tool);
  return (
    <svg
      viewBox={`0 0 ${MARK.size} ${MARK.size}`}
      width={size}
      height={size}
      aria-hidden="true"
      fill="currentColor"
      fillRule="evenodd"
      clipRule="evenodd"
      className={`shrink-0 ${className ?? ""}`}
    >
      <path d={mark.shape} />
    </svg>
  );
}

/** What a control that draws an icon gives it. */
export type IconType = ComponentType<{ size?: number | string; className?: string; "aria-hidden"?: boolean | "true" | "false" }>;

const made = new Map<string, IconType>();

/** A tool's mark as an icon component, for the controls that take one. */
export function toolIcon(tool: string): IconType {
  let icon = made.get(tool);
  if (!icon) {
    icon = function ToolMarkIcon({ size, className }) {
      return <ToolIcon tool={tool} size={size} className={className} />;
    };
    made.set(tool, icon);
  }
  return icon;
}
