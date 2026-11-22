// Text that was typed into the editor and not saved yet.
//
// A draft belongs to the item, not to the editor on screen: it is still there
// after a look at the preview, after another row was selected, after a visit
// to another screen and after a rescan. It ends in exactly two ways: it is
// saved, or the user discards it on purpose.

import { useSyncExternalStore } from "react";

export interface Draft {
  /** What the user typed. */
  text: string;
  /**
   * The content hash of the file the draft was started from. When the file
   * on disk no longer has this hash, it changed behind the draft. `null`
   * while a save of an earlier state of this draft is settling: the draft
   * then follows the next version of the file that is loaded.
   */
  baseHash: string | null;
}

const drafts = new Map<string, Draft>();
const listeners = new Set<() => void>();
/** The ids as one array that stays the same object until a draft starts or ends. */
let ids: readonly string[] = [];

function changed(idsChanged: boolean) {
  if (idsChanged) {
    ids = [...drafts.keys()];
  }
  for (const listener of listeners) {
    listener();
  }
}

export function getDraft(id: string): Draft | undefined {
  return drafts.get(id);
}

/** The ids of every item with unsaved text, in the order the drafts were started. */
export function draftIds(): readonly string[] {
  return ids;
}

export function hasDrafts(): boolean {
  return drafts.size > 0;
}

/**
 * Record what the editor holds. Text that equals the file is not a draft:
 * typing a change and typing it back leaves nothing unsaved. A draft keeps
 * the hash it was started from, however much is typed after that.
 */
export function writeDraft(id: string, text: string, saved: { text: string; hash: string | null }): void {
  const existing = drafts.get(id);
  if (text === saved.text) {
    if (existing) {
      drafts.delete(id);
      changed(true);
    }
    return;
  }
  if (existing?.text === text) {
    return;
  }
  drafts.set(id, { text, baseHash: existing ? existing.baseHash : saved.hash });
  changed(!existing);
}

/** Throw a draft away: Revert, or "use the version on disk". */
export function discardDraft(id: string): void {
  if (drafts.delete(id)) {
    changed(true);
  }
}

/**
 * The file changed on disk and the user chose to keep their text: from now on
 * the draft counts as written against the version that is on disk.
 */
export function rebaseDraft(id: string, hash: string | null): void {
  const existing = drafts.get(id);
  if (existing && existing.baseHash !== hash) {
    drafts.set(id, { ...existing, baseHash: hash });
    changed(false);
  }
}

/**
 * `savedText` was written to the file. If that is all the editor holds, the
 * draft is over. If more was typed while the save was running, what was typed
 * stays a draft, to be compared with the file as the save left it.
 */
export function draftSaved(id: string, savedText: string): void {
  const existing = drafts.get(id);
  if (!existing) {
    return;
  }
  if (existing.text === savedText) {
    drafts.delete(id);
    changed(true);
  } else if (existing.baseHash !== null) {
    drafts.set(id, { ...existing, baseHash: null });
    changed(false);
  }
}

/**
 * The file was loaded (again). A draft that says what the file says is over;
 * a draft that was waiting for a save to settle takes this version as its base.
 */
export function fileLoaded(id: string, file: { text: string; hash: string | null }): void {
  const existing = drafts.get(id);
  if (!existing) {
    return;
  }
  if (existing.text === file.text) {
    drafts.delete(id);
    changed(true);
  } else if (existing.baseHash === null && file.hash !== null) {
    drafts.set(id, { ...existing, baseHash: file.hash });
    changed(false);
  }
}

/** True when the file on disk is no longer the one the draft was started from. */
export function draftIsBehind(draft: Draft | undefined, fileHash: string | null | undefined): boolean {
  return draft !== undefined && draft.baseHash !== null && fileHash !== null && fileHash !== undefined && draft.baseHash !== fileHash;
}

export function subscribeDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Forget every draft. For tests. */
export function clearDrafts(): void {
  if (drafts.size > 0) {
    drafts.clear();
    changed(true);
  }
}

/** The draft of one item, or `undefined` when it has none. Re-renders when it changes. */
export function useDraft(id: string | null | undefined): Draft | undefined {
  return useSyncExternalStore(subscribeDrafts, () => (id ? drafts.get(id) : undefined));
}

/** The ids of every item with unsaved text. Re-renders when a draft starts or ends, not on each keystroke. */
export function useDraftIds(): readonly string[] {
  return useSyncExternalStore(subscribeDrafts, draftIds);
}

/** True when this item has unsaved text. Re-renders only when that changes. */
export function useHasDraft(id: string | null | undefined): boolean {
  return useSyncExternalStore(subscribeDrafts, () => (id ? drafts.has(id) : false));
}

// Closing or reloading the window would drop every draft: ask first. The
// browser shows its own wording; setting `returnValue` is what makes it ask.
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (event) => {
    if (drafts.size > 0) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
}
