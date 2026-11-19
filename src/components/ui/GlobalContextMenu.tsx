import { useCallback, useEffect, useState } from "react";
import { ContextMenu, type MenuItem } from "./ContextMenu";

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

function isEditableInput(target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement {
  return (
    (target instanceof HTMLInputElement && !target.readOnly && !target.disabled) ||
    (target instanceof HTMLTextAreaElement && !target.readOnly && !target.disabled)
  );
}

/**
 * Replaces the native browser/WebView2 context menu ("Share", "Save as", "Print")
 * across the entire window. Components that supply their own context menu (such as
 * table rows) call `event.preventDefault()`, which this listener respects.
 * For text selections or editable inputs, it shows a minimal COPY/CUT/PASTE menu.
 */
export function GlobalContextMenu() {
  const [menu, setMenu] = useState<MenuState | null>(null);

  const close = useCallback(() => setMenu(null), []);

  useEffect(() => {
    function onContextMenu(event: MouseEvent) {
      // Respect custom component context menus (e.g. EntityTable rows).
      if (event.defaultPrevented) {
        return;
      }
      event.preventDefault();

      const target = event.target;
      if (isEditableInput(target)) {
        const start = target.selectionStart ?? 0;
        const end = target.selectionEnd ?? 0;
        const selectedText = target.value.slice(start, end);
        const items: MenuItem[] = [];

        if (selectedText.length > 0) {
          items.push({
            label: "COPY",
            hint: "^C",
            onSelect: () => {
              void navigator.clipboard?.writeText(selectedText);
            },
          });
          items.push({
            label: "CUT",
            hint: "^X",
            onSelect: () => {
              void navigator.clipboard?.writeText(selectedText);
              const next = target.value.slice(0, start) + target.value.slice(end);
              const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), "value")?.set;
              setter?.call(target, next);
              target.dispatchEvent(new Event("input", { bubbles: true }));
              target.setSelectionRange(start, start);
            },
          });
        }
        items.push({
          label: "PASTE",
          hint: "^V",
          onSelect: () => {
            void navigator.clipboard?.readText().then((clip) => {
              const next = target.value.slice(0, start) + clip + target.value.slice(end);
              const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), "value")?.set;
              setter?.call(target, next);
              target.dispatchEvent(new Event("input", { bubbles: true }));
              const caret = start + clip.length;
              target.setSelectionRange(caret, caret);
            });
          },
        });
        items.push({
          label: "SELECT ALL",
          hint: "^A",
          onSelect: () => {
            target.focus();
            target.select();
          },
        });
        setMenu({ x: event.clientX, y: event.clientY, items });
        return;
      }

      const selection = window.getSelection()?.toString() ?? "";
      if (selection.trim().length > 0) {
        setMenu({
          x: event.clientX,
          y: event.clientY,
          items: [
            {
              label: "COPY",
              hint: "^C",
              onSelect: () => {
                void navigator.clipboard?.writeText(selection);
              },
            },
          ],
        });
        return;
      }

      setMenu(null);
    }

    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, []);

  if (!menu) {
    return null;
  }

  return <ContextMenu label="Text actions" x={menu.x} y={menu.y} items={menu.items} onClose={close} />;
}
