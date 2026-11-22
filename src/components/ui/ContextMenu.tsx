import type { LucideIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  icon?: LucideIcon;
  /** Shown beside the label: a shortcut, or why the item is unavailable. */
  hint?: string;
  /** Unavailable items stay focusable so their hint can be read. */
  unavailable?: boolean;
  tone?: "plain" | "danger";
  /** Draws a divider above this item. */
  separated?: boolean;
}

interface ContextMenuProps {
  label: string;
  x: number;
  y: number;
  /** Line the menu's right edge up with `x` instead of its left edge. */
  alignEnd?: boolean;
  items: MenuItem[];
  onClose: () => void;
}

/** A modal dialog makes the rest of the page inert, so a menu opened from inside one has to live inside it. */
function menuHost(): HTMLElement {
  const dialogs = document.querySelectorAll<HTMLDialogElement>("dialog[open]");
  return dialogs.length > 0 ? dialogs[dialogs.length - 1] : document.body;
}

/**
 * A small menu opened at a point: by right-click, the Menu key, Shift+F10 or
 * a button. Arrow keys move, Enter chooses, Escape or a click elsewhere closes.
 */
export function ContextMenu({ label, x, y, alignEnd = false, items, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) {
      return;
    }
    const box = menu.getBoundingClientRect();
    const wanted = alignEnd ? x - box.width : x;
    setPosition({
      left: Math.max(4, Math.min(wanted, window.innerWidth - box.width - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - box.height - 4)),
    });
    menu.querySelector<HTMLButtonElement>("button")?.focus();
  }, [x, y, alignEnd]);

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

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
      // Measured off-screen first, then placed: no flash at the wrong spot.
      style={position ?? { left: 0, top: 0, visibility: "hidden" }}
      className="fixed z-50 min-w-56 rounded-lg border border-line bg-surface p-1 text-[13px] shadow-pop"
    >
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <div key={item.label} role="none">
            {item.separated && <div role="separator" className="mx-1 my-1 border-t border-line" />}
            <button
              type="button"
              role="menuitem"
              aria-disabled={item.unavailable || undefined}
              onClick={() => {
                if (!item.unavailable) {
                  onClose();
                  item.onSelect();
                }
              }}
              className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left focus-visible:-outline-offset-2 ${
                item.unavailable
                  ? "cursor-not-allowed text-dim"
                  : item.tone === "danger"
                    ? "text-danger hover:bg-danger-soft focus:bg-danger-soft"
                    : "hover:bg-raised focus:bg-raised"
              }`}
            >
              {Icon && <Icon size={14} aria-hidden="true" className="shrink-0 opacity-80" />}
              <span className="min-w-0 flex-1 whitespace-nowrap">{item.label}</span>
              {item.hint && <span className="shrink-0 pl-4 text-[11px] text-dim">{item.hint}</span>}
            </button>
          </div>
        );
      })}
    </div>,
    menuHost(),
  );
}

interface OpenMenu {
  label: string;
  x: number;
  y: number;
  alignEnd: boolean;
  items: MenuItem[];
}

export interface MenuController {
  /** Open at a point, as for a right-click. */
  openAt: (x: number, y: number, label: string, items: MenuItem[]) => void;
  /** Open under an element, as for a button with a menu. */
  openBelow: (anchor: HTMLElement, label: string, items: MenuItem[], align?: "start" | "end") => void;
  close: () => void;
  isOpen: boolean;
  /** Render this somewhere in the component that owns the menu. */
  element: ReactNode;
}

/** One menu at a time for a component: holds what is open and puts the focus back afterwards. */
export function useMenu(): MenuController {
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  /** Gets the focus back when the menu closes. */
  const opener = useRef<HTMLElement | null>(null);

  const close = useCallback(() => {
    if (opener.current?.isConnected) {
      opener.current.focus({ preventScroll: true });
    }
    opener.current = null;
    setMenu(null);
  }, []);

  const openAt = useCallback((x: number, y: number, label: string, items: MenuItem[]) => {
    if (items.length === 0) {
      return;
    }
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement ? active : null;
    setMenu({ label, x, y, alignEnd: false, items });
  }, []);

  const openBelow = useCallback((anchor: HTMLElement, label: string, items: MenuItem[], align: "start" | "end" = "start") => {
    if (items.length === 0) {
      return;
    }
    const box = anchor.getBoundingClientRect();
    opener.current = anchor;
    setMenu({ label, x: align === "end" ? box.right : box.left, y: box.bottom + 4, alignEnd: align === "end", items });
  }, []);

  return {
    openAt,
    openBelow,
    close,
    isOpen: menu !== null,
    element: menu ? (
      <ContextMenu label={menu.label} x={menu.x} y={menu.y} alignEnd={menu.alignEnd} items={menu.items} onClose={close} />
    ) : null,
  };
}
