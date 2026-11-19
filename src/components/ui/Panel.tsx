import type { ReactNode } from "react";

// Long enough to fill any panel width; the overflow is clipped.
const RULE = "─".repeat(300);

interface PanelProps {
  title: string;
  children: ReactNode;
  className?: string;
  /** Extra controls shown at the right of the title bar. */
  aside?: ReactNode;
  /** Make the scrolling body a tab stop, for content that is read rather than operated. */
  scrollFocus?: boolean;
}

/**
 * A bordered region with a title drawn into its top edge, terminal style.
 * The box-drawing characters are decoration only: the real structure is a
 * `<section>` with an `<h2>`, so screen readers get a clean outline.
 */
export function Panel({ title, children, className = "", aside, scrollFocus = false }: PanelProps) {
  return (
    <section aria-label={title} className={`flex min-h-0 min-w-0 flex-col border border-line bg-bg ${className}`}>
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-2 py-0.5 text-dim">
        <span aria-hidden="true">┌─</span>
        <h2 className="shrink-0 text-xs font-semibold uppercase tracking-widest text-fg">{title}</h2>
        <span aria-hidden="true" className="min-w-0 flex-1 overflow-hidden whitespace-nowrap">
          {RULE}
        </span>
        {aside}
        <span aria-hidden="true">─┐</span>
      </header>
      <div
        className="flex min-h-0 flex-1 flex-col overflow-auto focus-visible:-outline-offset-2"
        tabIndex={scrollFocus ? 0 : undefined}
        role={scrollFocus ? "group" : undefined}
        aria-label={scrollFocus ? `${title} content` : undefined}
      >
        {children}
      </div>
    </section>
  );
}
