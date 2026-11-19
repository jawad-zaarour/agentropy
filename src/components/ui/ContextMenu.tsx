import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  /** Shown beside the label: a shortcut, or why the item is unavailable. */
  hint?: string;
  /** Unavailable items stay focusable so their hint can be read. */
  unavailable?: boolean;
  tone?: "plain" | "danger";
}

interface ContextMenuProps {
  label: string;
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
}

/**
 * A small menu opened at a point: by right-click, the Menu key or Shift+F10.
 * Arrow keys move, Enter chooses, Escape or a click elsewhere closes.
 */
export function ContextMenu({ label, x, y, items, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) {
      return;
    }
    const box = menu.getBoundingClientRect();
    setPosition({
      left: Math.max(4, Math.min(x, window.innerWidth - box.width - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - box.height - 4)),
    });
    menu.querySelector<HTMLButtonElement>("button")?.focus();
  }, [x, y]);

  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node)) {
        onClose();
      }
    }
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (index: number) => buttons[(index + buttons.length) % buttons.length]?.focus();
    switch (event.key) {
      case "Escape":
      case "Tab":
        event.preventDefault();
        event.stopPropagation();
        onClose();
        break;
      case "ArrowDown":
        event.preventDefault();
        focus(current + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        focus(current - 1);
        break;
      case "Home":
        event.preventDefault();
        focus(0);
        break;
      case "End":
        event.preventDefault();
        focus(buttons.length - 1);
        break;
      default:
        break;
    }
  }

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
      style={position}
      className="fixed z-50 min-w-64 border border-line bg-bg py-1 text-sm"
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          aria-disabled={item.unavailable || undefined}
          onClick={() => {
            if (!item.unavailable) {
              onClose();
              item.onSelect();
            }
          }}
          className={`flex w-full items-baseline justify-between gap-6 px-3 py-1 text-left focus-visible:-outline-offset-2 ${
            item.unavailable
              ? "cursor-not-allowed text-dim"
              : item.tone === "danger"
                ? "text-danger hover:bg-raised"
                : "hover:bg-raised"
          }`}
        >
          <span className="font-semibold whitespace-nowrap">{item.label}</span>
          {item.hint && <span className="text-xs text-dim">{item.hint}</span>}
        </button>
      ))}
    </div>
  );
}
