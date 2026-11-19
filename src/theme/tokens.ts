// The three themes. This file is the single source of truth for colour:
// `applyTheme` copies the values into CSS variables, and `contrast.test.ts`
// checks every text/background pair against WCAG thresholds.

export type ThemeName = "green" | "amber" | "paper";

export interface ThemeTokens {
  /** Screen background. Near-black, never pure #000. */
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
  // Phosphor green on a dark CRT.
  green: {
    bg: "#0B0F0C",
    bgRaised: "#101612",
    fg: "#33FF66",
    fgDim: "#25B84A",
    accent: "#FFB000",
    cyan: "#5CE1FF",
    danger: "#FF7A6E",
    border: "#1F7A3A",
  },
  // Amber monochrome monitor; green becomes the accent.
  amber: {
    bg: "#100C05",
    bgRaised: "#17110A",
    fg: "#FFB000",
    fgDim: "#D99A00",
    accent: "#33FF66",
    cyan: "#5CE1FF",
    danger: "#FF7A6E",
    border: "#8A6200",
  },
  // Ink on paper, for bright rooms and screen sharing. No CRT effects.
  paper: {
    bg: "#F4F1E8",
    bgRaised: "#EBE7DB",
    fg: "#14261A",
    fgDim: "#3D5244",
    accent: "#8A4B00",
    cyan: "#005F73",
    danger: "#A4161A",
    border: "#6B7F70",
  },
};

export const THEME_NAMES: ThemeName[] = ["green", "amber", "paper"];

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
const CRT_KEY = "agentropy.crt";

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

export function applyCrt(enabled: boolean): void {
  document.documentElement.dataset.crt = enabled ? "on" : "off";
}

export function loadTheme(): ThemeName {
  const saved = safeGet(THEME_KEY);
  return isThemeName(saved) ? saved : "green";
}

export function saveTheme(name: ThemeName): void {
  safeSet(THEME_KEY, name);
}

export function loadCrt(): boolean {
  return safeGet(CRT_KEY) !== "off";
}

export function saveCrt(enabled: boolean): void {
  safeSet(CRT_KEY, enabled ? "on" : "off");
}

// Storage can be unavailable (private mode, locked-down webviews); the theme
// then simply does not persist.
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
