// The two WebTUI / Monospace Web themes. This file is the single source of
// truth for colour: `applyTheme` copies the values into CSS variables, and
// `contrast.test.ts` checks every text/background pair against WCAG thresholds.

export type ThemeName = "dark" | "paper";

export interface ThemeTokens {
  /** Screen background. Near-black, never pure #000 in dark mode. */
  bg: string;
  /** Background of selected rows and raised strips. */
  bgRaised: string;
  /** Primary text. */
  fg: string;
  /** Secondary text: labels, hints, inactive entries. */
  fgDim: string;
  /** Highlights, warnings, the focus ring. */
  accent: string;
  /** Third colour: project scope, links, a second data series. */
  cyan: string;
  /** Reserved for errors and destructive actions. Always paired with a text label. */
  danger: string;
  /** 1px panel borders and dividers. */
  border: string;
}

export const THEMES: Record<ThemeName, ThemeTokens> = {
  // WebTUI neutral dark: crisp monospace contrast without phosphor tint or CRT scanlines.
  dark: {
    bg: "#111315",
    bgRaised: "#191D21",
    fg: "#E6EDF3",
    fgDim: "#9DA7B3",
    accent: "#F0B429",
    cyan: "#56D4DD",
    danger: "#FF7B72",
    border: "#65707C",
  },
  // Monospace Web paper: dark ink on off-white, for bright rooms and screen sharing.
  paper: {
    bg: "#F4F1E8",
    bgRaised: "#EBE7DB",
    fg: "#141A16",
    fgDim: "#3D4D42",
    accent: "#8A4B00",
    cyan: "#005F73",
    danger: "#A4161A",
    border: "#6B7870",
  },
};

export const THEME_NAMES: ThemeName[] = ["dark", "paper"];

const CSS_VARIABLES: Record<keyof ThemeTokens, string> = {
  bg: "--bg",
  bgRaised: "--bg-raised",
  fg: "--fg",
  fgDim: "--fg-dim",
  accent: "--accent",
  cyan: "--cyan",
  danger: "--danger",
  border: "--border",
};

const THEME_KEY = "agentropy.theme";

export function isThemeName(value: unknown): value is ThemeName {
  return typeof value === "string" && (THEME_NAMES as string[]).includes(value);
}

export function applyTheme(name: ThemeName): void {
  const root = document.documentElement;
  const tokens = THEMES[name];
  for (const key of Object.keys(CSS_VARIABLES) as (keyof ThemeTokens)[]) {
    root.style.setProperty(CSS_VARIABLES[key], tokens[key]);
  }
  root.dataset.theme = name;
  root.style.colorScheme = name === "paper" ? "light" : "dark";
}

export function loadTheme(): ThemeName {
  const saved = safeGet(THEME_KEY);
  return isThemeName(saved) ? saved : "dark";
}

export function saveTheme(name: ThemeName): void {
  safeSet(THEME_KEY, name);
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
