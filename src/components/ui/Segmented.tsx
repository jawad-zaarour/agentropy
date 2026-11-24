import { type KeyboardEvent, useRef } from "react";
import type { IconType } from "./ToolIcon";

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  icon?: IconType;
  disabled?: boolean;
  /** Tooltip, for example why an option is unavailable. */
  title?: string;
}

interface SegmentedProps<T extends string> {
  /** Names the group for assistive technology. */
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: SegmentOption<T>[];
  size?: "sm" | "md";
  /** `ink` fills the chosen option with the primary colour; `track` lifts it off a grey track. */
  variant?: "track" | "ink";
  /** Stretch to the container, giving every option the same width. */
  fill?: boolean;
  /** Show the icons alone. Each option's label is still its name, and its tooltip. */
  iconsOnly?: boolean;
  className?: string;
}

/**
 * One choice out of a few, shown side by side. It is a radio group: one tab
 * stop, arrow keys move the choice.
 */
export function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
  size = "md",
  variant = "track",
  fill = false,
  iconsOnly = false,
  className = "",
}: SegmentedProps<T>) {
  const ref = useRef<HTMLDivElement>(null);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) {
      return;
    }
    event.preventDefault();
    const enabled = options.filter((option) => !option.disabled);
    const current = enabled.findIndex((option) => option.value === value);
    const next = enabled[(current + step + enabled.length) % enabled.length];
    if (next) {
      onChange(next.value);
      ref.current?.querySelector<HTMLButtonElement>(`[data-value="${next.value}"]`)?.focus();
    }
  }

  const height = size === "sm" ? "h-6 gap-1 text-[11px]" : "h-7 gap-1.5 text-xs";
  const padding = fill ? "min-w-0 flex-1 px-1" : size === "sm" ? "px-2" : "px-2.5";
  const chosen = variant === "ink" ? "bg-primary text-on-primary shadow-primary" : "bg-surface text-fg shadow-card";

  return (
    <div
      ref={ref}
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={`${fill ? "flex w-full" : "inline-flex"} shrink-0 items-center gap-0.5 rounded-lg bg-raised p-0.5 ${className}`}
    >
      {options.map((option) => {
        const active = option.value === value;
        const Icon = option.icon;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            data-value={option.value}
            tabIndex={active ? 0 : -1}
            disabled={option.disabled}
            title={option.title ?? (iconsOnly ? option.label : undefined)}
            aria-label={iconsOnly ? option.label : undefined}
            onClick={() => onChange(option.value)}
            className={`inline-flex items-center justify-center rounded-md font-medium whitespace-nowrap transition-colors duration-150 disabled:opacity-45 ${height} ${padding} ${
              active ? chosen : "text-dim hover:text-fg"
            }`}
          >
            {Icon && <Icon size={iconsOnly ? 14 : size === "sm" ? 12 : 13} aria-hidden="true" />}
            {!(iconsOnly && Icon) && <span className="truncate">{option.label}</span>}
          </button>
        );
      })}
    </div>
  );
}
