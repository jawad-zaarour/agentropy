// The light and dark themes. This file is the single source of truth for
// colour: `applyTheme` copies the values into CSS variables, and
// `contrast.test.ts` checks every text/background pair against WCAG thresholds.

export type ThemeName = "light" | "dark";
/** What the user picked. `system` follows the operating system. */
export type ThemeMode = ThemeName | "system";

export interface ThemeTokens {
  /** The window behind everything. Never pure black in the dark theme. */
  bg: string;
  /** The navigation sidebar and the status bar. */
  sidebar: string;
  /** Cards, dialogs and menus. */
  surface: string;
  /** Inputs, code blocks, the track of a segmented control, hovered rows. */
  raised: string;
  /** Primary text. */
  fg: string;
  /** Secondary text: labels, hints, metadata. */
  fgDim: string;
  /** Hairline dividers and card edges. Decoration only, so it may be faint. */
  line: string;
  /** Edges that identify a control (inputs, checkboxes). At least 3:1. */
  lineStrong: string;
  /** The main action and the selected navigation entry. */
  primary: string;
  /** Text on `primary`. */
  onPrimary: string;
  /** The accent where it stands on `primary`: the cursor of the logo. */
  accentOnPrimary: string;
  /** Links, the focus ring, project scope. */
  accent: string;
  accentSoft: string;
  success: string;
  successSoft: string;
  warn: string;
  warnSoft: string;
  /** Errors and destructive actions. Always paired with a text label. */
  danger: string;
  dangerSoft: string;
  /** Plugin scope. */
  violet: string;
  violetSoft: string;
  /** Project-local scope. */
  teal: string;
  tealSoft: string;
  /**
   * The colours of a chart's marks, in a fixed order: the first series is
   * always `series1`. They are picked to be told apart by colour-blind
   * readers too, and are never used for text.
   */
  series1: string;
  series2: string;
  series3: string;
}

export const THEMES: Record<ThemeName, ThemeTokens> = {
  light: {
    bg: "#FAFAFA",
    sidebar: "#F3F3F2",
    surface: "#FFFFFF",
    raised: "#F0F0EF",
    fg: "#0A0A0A",
    fgDim: "#5C5C59",
    line: "#E6E6E4",
    lineStrong: "#858582",
    primary: "#0A0A0A",
    onPrimary: "#FFFFFF",
    accentOnPrimary: "#84ADFF",
    accent: "#1D4ED8",
    accentSoft: "#E6EDFE",
    success: "#166534",
    successSoft: "#E1F4E7",
    warn: "#8A4B00",
    warnSoft: "#FAEFD9",
    danger: "#B42318",
    dangerSoft: "#FCE7E5",
    violet: "#6D28D9",
    violetSoft: "#EFE8FE",
    teal: "#0F6B64",
    tealSoft: "#DBF3F0",
    series1: "#2A78D6",
    series2: "#EB6834",
    series3: "#1BAF7A",
  },
  dark: {
    bg: "#0A0A0B",
    sidebar: "#0F0F10",
    surface: "#141415",
    raised: "#1E1E20",
    fg: "#EDEDED",
    fgDim: "#A3A3A8",
    line: "#27272A",
    lineStrong: "#77777D",
    primary: "#EDEDED",
    onPrimary: "#0A0A0B",
    accentOnPrimary: "#1D4ED8",
    accent: "#84ADFF",
    accentSoft: "#162544",
    success: "#4ADE80",
    successSoft: "#0F2A1B",
    warn: "#FBBF24",
    warnSoft: "#33260A",
    danger: "#FF8A80",
    dangerSoft: "#3A1614",
    violet: "#C4B5FD",
    violetSoft: "#2A1F4D",
    teal: "#5EEAD4",
    tealSoft: "#0E2F2B",
    series1: "#3987E5",
    series2: "#D95926",
    series3: "#199E70",
  },
};

export const THEME_NAMES: ThemeName[] = ["light", "dark"];
export const THEME_MODES: ThemeMode[] = ["light", "dark", "system"];

const CSS_VARIABLES: Record<keyof ThemeTokens, string> = {
  bg: "--bg",
  sidebar: "--sidebar",
  surface: "--surface",
  raised: "--raised",
  fg: "--fg",
  fgDim: "--fg-dim",
  line: "--line",
  lineStrong: "--line-strong",
  primary: "--primary",
  onPrimary: "--on-primary",
  accentOnPrimary: "--accent-on-primary",
  accent: "--accent",
  accentSoft: "--accent-soft",
  success: "--success",
  successSoft: "--success-soft",
  warn: "--warn",
  warnSoft: "--warn-soft",
  danger: "--danger",
  dangerSoft: "--danger-soft",
  violet: "--violet",
  violetSoft: "--violet-soft",
  teal: "--teal",
  tealSoft: "--teal-soft",
  series1: "--series-1",
  series2: "--series-2",
  series3: "--series-3",
};

const THEME_KEY = "agentropy.theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";

export function isThemeMode(value: unknown): value is ThemeMode {
  return typeof value === "string" && (THEME_MODES as string[]).includes(value);
}

function systemPrefersDark(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(DARK_QUERY).matches;
}

/** The theme a mode shows right now. */
export function resolveTheme(mode: ThemeMode, prefersDark: boolean = systemPrefersDark()): ThemeName {
  if (mode === "system") {
    return prefersDark ? "dark" : "light";
  }
  return mode;
}

export function applyTheme(mode: ThemeMode): void {
  const name = resolveTheme(mode);
  const root = document.documentElement;
  const tokens = THEMES[name];
  for (const key of Object.keys(CSS_VARIABLES) as (keyof ThemeTokens)[]) {
    root.style.setProperty(CSS_VARIABLES[key], tokens[key]);
  }
  root.dataset.theme = name;
  root.style.colorScheme = name;
}

/** Call `onChange` whenever the operating system switches between light and dark. */
export function watchSystemTheme(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const query = window.matchMedia(DARK_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

export function loadTheme(): ThemeMode {
  const saved = safeGet(THEME_KEY);
  return isThemeMode(saved) ? saved : "system";
}

export function saveTheme(mode: ThemeMode): void {
  safeSet(THEME_KEY, mode);
}

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Not persisted; nothing else to do.
  }
}
