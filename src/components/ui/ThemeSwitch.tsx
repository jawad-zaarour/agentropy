import { THEME_NAMES, type ThemeName } from "../../theme/tokens";

interface ThemeSwitchProps {
  theme: ThemeName;
  onTheme: (theme: ThemeName) => void;
}

const OPTION =
  "cursor-pointer whitespace-nowrap px-1.5 py-0.5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-accent";

/** DARK (WebTUI) / PAPER (Monospace Web) theme switcher. */
export function ThemeSwitch({ theme, onTheme }: ThemeSwitchProps) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-2 text-xs">
      <fieldset className="flex items-center gap-x-1">
        <legend className="sr-only">Colour theme</legend>
        <span aria-hidden="true" className="text-dim">
          THEME
        </span>
        {THEME_NAMES.map((name) => {
          const active = theme === name;
          return (
            <label
              key={name}
              className={`${OPTION} border ${active ? "border-fg bg-fg font-semibold text-bg" : "border-line text-dim hover:bg-raised hover:text-fg"}`}
            >
              <input
                type="radio"
                name="theme"
                value={name}
                checked={active}
                onChange={() => onTheme(name)}
                className="sr-only"
              />
              {name.toUpperCase()}
            </label>
          );
        })}
      </fieldset>
    </div>
  );
}
