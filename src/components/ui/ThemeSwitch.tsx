import { THEME_NAMES, type ThemeName } from "../../theme/tokens";

interface ThemeSwitchProps {
  theme: ThemeName;
  onTheme: (theme: ThemeName) => void;
  crt: boolean;
  onCrt: (enabled: boolean) => void;
}

// Native inputs do the work (arrow keys, screen readers); they are visually
// replaced by terminal-style markers, and the label shows the focus ring.
const OPTION =
  "cursor-pointer whitespace-nowrap px-1 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-accent";

/** GREEN / AMBER / PAPER, plus a switch for the CRT effects. */
export function ThemeSwitch({ theme, onTheme, crt, onCrt }: ThemeSwitchProps) {
  const crtAvailable = theme !== "paper";
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      <fieldset>
        <legend className="sr-only">Colour theme</legend>
        <span aria-hidden="true" className="text-dim">
          THEME{" "}
        </span>
        {THEME_NAMES.map((name) => (
          <label key={name} className={`${OPTION} ${theme === name ? "font-semibold" : "text-dim"}`}>
            <input
              type="radio"
              name="theme"
              value={name}
              checked={theme === name}
              onChange={() => onTheme(name)}
              className="sr-only"
            />
            <span aria-hidden="true">{theme === name ? "(•) " : "( ) "}</span>
            {name.toUpperCase()}
          </label>
        ))}
      </fieldset>
      <label
        className={`${OPTION} ${crtAvailable ? "" : "cursor-not-allowed text-dim"}`}
        title={crtAvailable ? "Scanlines and glow on the frame. Content is never affected." : "PAPER has no CRT effects."}
      >
        <input
          type="checkbox"
          checked={crt && crtAvailable}
          disabled={!crtAvailable}
          onChange={(event) => onCrt(event.target.checked)}
          className="sr-only"
        />
        <span aria-hidden="true">{crt && crtAvailable ? "[x] " : "[ ] "}</span>
        CRT<span className="sr-only"> effects</span>
      </label>
    </div>
  );
}
