// The app's long-lived state, one hook per concern: the scan, the trash, the
// duplicate analysis, the theme, and which screen is showing.

import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  diskFingerprint,
  type DuplicateSkillGroup,
  errorText,
  findDuplicateSkills,
  type Inventory,
  listTrash,
  scan,
  type TrashEntry,
} from "../lib/api";
import { applyTheme, loadTheme, saveTheme, type ThemeMode, watchSystemTheme } from "../theme/tokens";
import { formatHash, parseHash, sameScreen, type View } from "./routes";

export type ScanState =
  | { phase: "scanning" }
  | { phase: "done"; items: number; bytes: number; ms: number; atMs: number }
  | { phase: "error"; message: string };

/** How often the disk is checked for changes made outside the app. */
const WATCH_EVERY_MS = 4000;
/** After this many automatic rescans in a row, the app only says that something changed. */
const MAX_AUTO_RESCANS = 3;

/** True while the user is in the middle of something a refreshed list would disturb. */
function userIsBusy(): boolean {
  if (document.querySelector("dialog[open]") !== null) {
    return true;
  }
  const active = document.activeElement;
  return active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement;
}

/**
 * The inventory and how the last scan went. Scans asked for while one runs
 * share its result.
 *
 * The lists show what the last scan found, while Claude Code, an editor or a
 * `git pull` change the same files. So the disk is checked every few seconds
 * with a cheap fingerprint; when it differs from the one taken with the last
 * scan, the app scans again on its own, unless a dialog is open or the user
 * is typing, in which case `changedOnDisk` says so and the scan waits.
 */
export function useInventory(onScanned?: (inventory: Inventory) => void) {
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [scanState, setScanState] = useState<ScanState>({ phase: "scanning" });
  const [changedOnDisk, setChangedOnDisk] = useState(false);
  const inFlight = useRef<Promise<Inventory | null> | null>(null);
  /** The fingerprint of the disk as the last scan saw it. */
  const seen = useRef<string | null>(null);
  const autoRescans = useRef(0);
  const scanned = useRef(onScanned);
  useEffect(() => {
    scanned.current = onScanned;
  });

  const rescan = useCallback((): Promise<Inventory | null> => {
    if (inFlight.current) {
      return inFlight.current;
    }
    setScanState({ phase: "scanning" });
    const running = scan()
      .then(async (result) => {
        setInventory(result);
        setScanState({
          phase: "done",
          items: result.entities.length,
          bytes: result.disk.reduce((sum, entry) => sum + entry.bytes, 0),
          ms: result.durationMs,
          atMs: Date.now(),
        });
        // Taken right after the scan: it names the project folders the scan found.
        seen.current = await diskFingerprint().catch(() => null);
        setChangedOnDisk(false);
        scanned.current?.(result);
        return result;
      })
      .catch((error: unknown) => {
        setScanState({ phase: "error", message: errorText(error) });
        return null;
      })
      .finally(() => {
        inFlight.current = null;
      });
    inFlight.current = running;
    return running;
  }, []);

  useEffect(() => {
    let stopped = false;
    async function check() {
      if (stopped || document.visibilityState !== "visible" || inFlight.current !== null || seen.current === null) {
        return;
      }
      const now = await diskFingerprint().catch(() => null);
      if (stopped || now === null || inFlight.current !== null || seen.current === null) {
        return;
      }
      if (now === seen.current) {
        autoRescans.current = 0;
        setChangedOnDisk(false);
        return;
      }
      setChangedOnDisk(true);
      // A fingerprint that never settles must not turn into a scan every few seconds.
      if (!userIsBusy() && autoRescans.current < MAX_AUTO_RESCANS) {
        autoRescans.current += 1;
        void rescan();
      }
    }
    const timer = window.setInterval(() => void check(), WATCH_EVERY_MS);
    const onReturn = () => void check();
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [rescan]);

  return { inventory, scanState, rescan, changedOnDisk };
}

/** What is in the trash. A failed refresh keeps the last list: the trash is a convenience, not a gate. */
export function useTrash() {
  const [entries, setEntries] = useState<TrashEntry[]>([]);
  const refresh = useCallback(async () => {
    try {
      setEntries(await listTrash());
    } catch {
      // Keep what was listed before.
    }
  }, []);
  return { entries, refresh };
}

/** Skills that exist more than once. Recomputed after every scan. */
export function useDuplicates() {
  const [groups, setGroups] = useState<DuplicateSkillGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setGroups(await findDuplicateSkills());
    } catch {
      // The analysis only feeds one screen and a badge; keep the last result.
    } finally {
      setLoading(false);
    }
  }, []);
  return { groups, loading, refresh };
}

/** The chosen theme mode, applied to the page and kept between launches. */
export function useThemeMode(): [ThemeMode, (mode: ThemeMode) => void] {
  const [mode, setMode] = useState<ThemeMode>(loadTheme);

  useEffect(() => {
    applyTheme(mode);
    saveTheme(mode);
    // In system mode, follow the operating system when it changes.
    return mode === "system" ? watchSystemTheme(() => applyTheme("system")) : undefined;
  }, [mode]);

  return [mode, setMode];
}

/** `history.pushState` announces nothing, so navigation announces itself. */
const NAVIGATED = "agentropy:navigated";

function subscribeToAddress(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  window.addEventListener("popstate", onChange);
  window.addEventListener(NAVIGATED, onChange);
  return () => {
    window.removeEventListener("hashchange", onChange);
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(NAVIGATED, onChange);
  };
}

/**
 * The screen that is showing. The address is the single source of truth:
 * moving to another screen adds a step to the history (so Back works), and a
 * change within a screen, such as selecting a row, replaces the current step.
 */
export function useRoute(): [View, (view: View) => void] {
  const hash = useSyncExternalStore(subscribeToAddress, () => window.location.hash);
  const view = useMemo(() => parseHash(hash), [hash]);

  const navigate = useCallback((next: View) => {
    const target = formatHash(next);
    if (target === window.location.hash) {
      return;
    }
    const method = sameScreen(parseHash(window.location.hash), next) ? "replaceState" : "pushState";
    window.history[method](null, "", target);
    window.dispatchEvent(new Event(NAVIGATED));
  }, []);

  return [view, navigate];
}

/** True while the window is narrower than `width` pixels. */
export function useNarrow(width: number): boolean {
  const query = `(max-width: ${width - 1}px)`;
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
  );
}

/**
 * Whether an element is at least `width` pixels wide. Only the answer is
 * kept, so dragging the window edge re-renders when it changes, not per pixel.
 */
export function useWiderThan<T extends HTMLElement>(width: number): [RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [wider, setWider] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    setWider(element.getBoundingClientRect().width >= width);
    const observer = new ResizeObserver(([entry]) => setWider(entry.contentRect.width >= width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [width]);
  return [ref, wider];
}

const STORED_PREFIX = "agentropy.";

/** A short text kept in local storage, such as the tool the lists are narrowed to. */
export function useStoredText(key: string, initial: string): [string, (value: string) => void] {
  const [value, setValue] = useState<string>(() => {
    try {
      return window.localStorage.getItem(STORED_PREFIX + key) ?? initial;
    } catch {
      return initial;
    }
  });
  const store = useCallback(
    (next: string) => {
      setValue(next);
      try {
        window.localStorage.setItem(STORED_PREFIX + key, next);
      } catch {
        // Not persisted; nothing else to do.
      }
    },
    [key],
  );
  return [value, store];
}

/** A small preference kept in local storage, such as a collapsed sidebar. */
export function useStoredFlag(key: string, initial: boolean): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem(STORED_PREFIX + key);
      return saved === null ? initial : saved === "on";
    } catch {
      return initial;
    }
  });
  const store = useCallback(
    (next: boolean) => {
      setValue(next);
      try {
        window.localStorage.setItem(STORED_PREFIX + key, next ? "on" : "off");
      } catch {
        // Not persisted; nothing else to do.
      }
    },
    [key],
  );
  return [value, store];
}
