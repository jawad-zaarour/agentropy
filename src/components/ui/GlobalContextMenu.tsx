import { ClipboardPaste, Copy, Scissors, TextSelect } from "lucide-react";
import { useEffect } from "react";
import { type MenuItem, useMenu } from "./ContextMenu";

type TextControl = HTMLInputElement | HTMLTextAreaElement;

function isEditableInput(target: EventTarget | null): target is TextControl {
  return (
    (target instanceof HTMLInputElement && !target.readOnly && !target.disabled) ||
    (target instanceof HTMLTextAreaElement && !target.readOnly && !target.disabled)
  );
}

/** Set a controlled input's value the way typing does, so React sees the change. */
function replaceValue(target: TextControl, next: string, caret: number) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), "value")?.set;
  setter?.call(target, next);
  target.dispatchEvent(new Event("input", { bubbles: true }));
  target.setSelectionRange(caret, caret);
}

function inputItems(target: TextControl): MenuItem[] {
  const start = target.selectionStart ?? 0;
  const end = target.selectionEnd ?? 0;
  const selected = target.value.slice(start, end);
  const items: MenuItem[] = [];
  if (selected.length > 0) {
    items.push({
      label: "Copy",
      icon: Copy,
      hint: "Ctrl+C",
      onSelect: () => void navigator.clipboard?.writeText(selected),
    });
    items.push({
      label: "Cut",
      icon: Scissors,
      hint: "Ctrl+X",
      onSelect: () => {
        void navigator.clipboard?.writeText(selected);
        replaceValue(target, target.value.slice(0, start) + target.value.slice(end), start);
      },
    });
  }
  items.push({
    label: "Paste",
    icon: ClipboardPaste,
    hint: "Ctrl+V",
    onSelect: () => {
      void navigator.clipboard?.readText().then((clip) => {
        replaceValue(target, target.value.slice(0, start) + clip + target.value.slice(end), start + clip.length);
      });
    },
  });
  items.push({
    label: "Select all",
    icon: TextSelect,
    hint: "Ctrl+A",
    onSelect: () => {
      target.focus();
      target.select();
    },
  });
  return items;
}

/**
 * Replaces the webview's own context menu ("Share", "Save as", "Print")
 * across the whole window. Components that supply their own menu (table rows,
 * map nodes) call `event.preventDefault()`, which this listener respects.
 * Text selections and editable inputs get a small copy and paste menu.
 */
export function GlobalContextMenu() {
  const menu = useMenu();
  const { openAt, close } = menu;

  useEffect(() => {
    function onContextMenu(event: MouseEvent) {
      if (event.defaultPrevented) {
        return;
      }
      event.preventDefault();

      const target = event.target;
      if (isEditableInput(target)) {
        openAt(event.clientX, event.clientY, "Text actions", inputItems(target));
        return;
      }

      const selection = window.getSelection()?.toString() ?? "";
      if (selection.trim().length > 0) {
        openAt(event.clientX, event.clientY, "Text actions", [
          { label: "Copy", icon: Copy, hint: "Ctrl+C", onSelect: () => void navigator.clipboard?.writeText(selection) },
        ]);
        return;
      }
      close();
    }

    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, [openAt, close]);

  return menu.element;
}
