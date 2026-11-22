import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

interface CardProps {
  /** Shown in the header and read as the region's name. */
  title?: string;
  /** The region's name when there is no visible title. */
  label?: string;
  icon?: LucideIcon;
  /** A quieter line under the title. */
  description?: ReactNode;
  /** Controls at the right of the header. */
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Make the scrolling body a tab stop, for content that is read rather than operated. */
  scrollFocus?: boolean;
}

/**
 * A bordered surface with an optional header. The structure is a real
 * `<section>` with an `<h2>`, so screen readers get a clean outline.
 */
export function Card({ title, label, icon: Icon, description, aside, children, className = "", scrollFocus = false }: CardProps) {
  const name = title ?? label;
  return (
    <section
      aria-label={name}
      className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-card ${className}`}
    >
      {title && (
        <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {Icon && <Icon size={15} aria-hidden="true" className="shrink-0 text-dim" />}
            <div className="min-w-0">
              <h2 className="truncate text-[13px] font-semibold">{title}</h2>
              {description && <p className="truncate text-xs text-dim">{description}</p>}
            </div>
          </div>
          {aside && <div className="flex shrink-0 flex-wrap items-center gap-2">{aside}</div>}
        </header>
      )}
      <div
        className="flex min-h-0 flex-1 flex-col overflow-auto focus-visible:-outline-offset-2"
        tabIndex={scrollFocus ? 0 : undefined}
        role={scrollFocus ? "group" : undefined}
        aria-label={scrollFocus && name ? `${name} content` : undefined}
      >
        {children}
      </div>
    </section>
  );
}

/** A small uppercase label that opens a block inside a card or a dialog. */
export function Eyebrow({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <h3 className={`text-[11px] font-medium tracking-wider text-dim uppercase ${className}`}>{children}</h3>;
}

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}

/** What a screen shows when there is nothing to list, with the next step when there is one. */
export function EmptyState({ icon: Icon, title, children, action }: EmptyStateProps) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center">
      <span aria-hidden="true" className="grid h-11 w-11 place-items-center rounded-xl bg-raised text-dim">
        <Icon size={20} />
      </span>
      <div className="max-w-md space-y-1">
        <p className="text-sm font-semibold">{title}</p>
        {children && <div className="text-[13px] text-dim">{children}</div>}
      </div>
      {action}
    </div>
  );
}

interface TickBarProps {
  /** The filled share, from 0 to 1. */
  value: number;
  /** A CSS colour for the filled ticks. Defaults to the accent. */
  colour?: string;
  className?: string;
}

/**
 * A meter drawn as fine vertical ticks. Decorative: the number it stands for
 * is always written beside it.
 */
export function TickBar({ value, colour, className = "" }: TickBarProps) {
  const share = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  const style = { "--value": share, ...(colour ? { "--tick": colour } : {}) } as React.CSSProperties;
  return <span aria-hidden="true" className={`tickbar block ${className}`} style={style} />;
}

/** A key name, as in `Ctrl` `K`. */
export function Kbd({ children, onPrimary = false }: { children: ReactNode; onPrimary?: boolean }) {
  return (
    <kbd
      className={`inline-grid h-[18px] min-w-[18px] place-items-center rounded-[5px] px-1 font-mono text-[11px] leading-none ${
        onPrimary ? "bg-on-primary/15 text-on-primary" : "border border-line bg-surface text-dim"
      }`}
    >
      {children}
    </kbd>
  );
}
