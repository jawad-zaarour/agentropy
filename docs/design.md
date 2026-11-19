# UI design: WebTUI / Monospace Web console

agentropy's interface follows a clean **WebTUI / Monospace Web** design system: crisp monospace typography, 1px solid borders, sharp square corners, inverse-video selections, and modern UI/UX & accessibility standards.

---

## Visual style

- **Themes.** Two high-contrast themes: **DARK** (neutral WebTUI dark `#111315` background, `#191D21` raised surface, `#E6EDF3` primary ink) and **PAPER** (Monospace Web off-white `#F4F1E8` background, `#141A16` dark ink) for bright rooms and screen sharing. Green/Amber phosphor tints and CRT scanline/glow effects are deliberately omitted so code, Markdown, and tables stay razor-sharp.
- **Typography.** Monospace everywhere for headings, labels, readouts, Markdown previews, and code: `"IBM Plex Mono"`, `"JetBrains Mono"`, with `ui-monospace` fallback. `"IBM Plex Sans"` is used sparingly for explanatory notes.
- **Shapes.** Sharp 1px borders, 0px corners, no gradients or soft drop shadows. Box-drawing characters (`┌ ─ ┐ │ └ ┘`) frame panel titles and are hidden from screen readers (`aria-hidden="true"`).
- **Terminal touches.** A command-prompt breadcrumb header (`> AGENTROPY.SCAN --tool=claude --view=overview`) with block cursor, `[OK]` / `[WARN]` / `[ERR]` status lines, instrument-style tabular numeric readouts, and a `^K` Command Palette.

## Colour roles

| Role | DARK theme | PAPER theme | Purpose |
|---|---|---|---|
| Background (`--bg`) | `#111315` | `#F4F1E8` | Base canvas (never pure `#000` in dark mode) |
| Raised (`--bg-raised`) | `#191D21` | `#EBE7DB` | Selected rows, code blocks, input fields |
| Primary text (`--fg`) | `#E6EDF3` | `#141A16` | Body text, headings, global scope (WCAG AAA) |
| Secondary text (`--fg-dim`) | `#9DA7B3` | `#3D4D42` | Metadata, hints, inactive labels (WCAG AA) |
| Accent (`--accent`) | `#F0B429` | `#8A4B00` | Warnings, focus ring, plugin scope |
| Third colour (`--cyan`) | `#56D4DD` | `#005F73` | Project scope, links |
| Danger (`--danger`) | `#FF7B72` | `#A4161A` | Errors and destructive actions (always paired with text labels) |
| Border (`--border`) | `#65707C` | `#6B7870` | 1px dividers and panel frames (>= 3:1 contrast) |

## Terminal components

| Component | Behaviour |
|---|---|
| Prompt header | Shows the current view as a command line, ending in a block cursor, plus `^K COMMANDS`, `[READ-ONLY]`/`[EDITING ON]`, and `DARK`/`PAPER` theme toggle |
| Status line | Reports the last scan with `[OK]`, `[WARN]` or `[ERR]` and keyboard hints |
| Readout | A count or size in fixed-width, right-aligned numerals |
| Panel | A bordered region with box-drawing title decoration hidden from assistive technology |
| Terminal menu | Sidebar navigation (`OVERVIEW`, `MAP`, `DUPLICATES`, `INVENTORY`, `TRASH`) with `>` marker and inverse video on the selected item |
| Command Palette | `Ctrl+K` modal to jump to views, projects, or creation workflows (`+ NEW SKILL`, `+ NEW MCP`, `+ NEW AGENT`, `+ ADD RULE`) |
| Context menu | Suppresses native browser menus (`Share`, `Save as`, `Print`); shows row actions on inventory tables and `COPY`/`CUT`/`PASTE` on inputs/selections |

## The map

The MAP screen answers "how do the pieces on this machine hang together": which projects exist, what each project owns, what global/plugin items it inherits, and what each session used.

- **Open on demand.** Only the branches you open are drawn. Long groups show the first twelve items and a `[+N MORE]` node.
- **Inherited scope per project.** Each project includes an expandable `INHERITED (GLOBAL & PLUGINS)` branch listing global and plugin items active in that project.
- **Cross-links become nodes.** "This session used that skill" is a dashed node under the session. Opening it follows the link the other way.
- **Search, zoom & focus.** `JUMP>` locates and expands the path to any item, `100%` / `75%` scales the canvas, `OPEN PROJECTS` expands project nodes, and `F` focuses the map around any item.

**Shapes and colour.** Colour encodes scope (`--fg` = Global/User, `--cyan` = Project, `--accent` = Plugin), always paired with text tags. Node outlines indicate role:

| Node | Outline |
|---|---|
| This machine, or the focused item | Double line |
| A branch (`EVERY PROJECT`, `PLUGINS`, `PROJECTS`) | Solid, thick left edge |
| A group label | Underline only |
| An item, in the place where it lives | Solid |
| A link to an item that lives elsewhere | Dashed, with an arrow |
| Something a session used that is not on this machine | Dotted, dim |

**Keyboard and assistive technology.** The diagram is an ARIA tree with one tab stop (`Arrow` keys navigate, `Enter` expands/collapses, `F` focuses).

## Accessibility rules

1. **Contrast.** Every text and background pairing meets WCAG AA (4.5:1); body text meets AAA (7:1); borders and focus rings meet 3:1. This holds in both `DARK` and `PAPER` themes.
2. **Automated contrast test.** `src/theme/contrast.test.ts` checks every token pair in every theme and fails the build if any pair falls below target.
3. **Reduced motion.** When `prefers-reduced-motion` is set, cursor blink and animations are disabled.
4. **Keyboard.** Every control is reachable and operable by keyboard, with a clearly visible focus indicator.
5. **Semantics.** Real headings, labels, buttons, lists and tables. Decorative characters are hidden from assistive technology.
6. **Status and state are never colour-only.** Text prefixes, markers, tags and shapes carry the meaning.
7. **Layout.** The window adapts from tablet width upward; the sidebar collapses into a `<select>` when narrow.

### Themes

| Theme | Use | Default |
|---|---|---|
| DARK | WebTUI neutral dark surface with crisp high-contrast off-white ink | Yes |
| PAPER | Monospace Web dark ink on off-white, for bright rooms and screen sharing | |

The choice is remembered between launches.

### Fonts

IBM Plex Mono is the interface font, with JetBrains Mono and `ui-monospace` as fallbacks. IBM Plex Sans is used only for long explanatory prose. Both Plex families are bundled inside the app under their open licence; nothing is fetched from the network.

### Verification

- The contrast test passes for DARK and PAPER.
- A keyboard-only pass reaches and operates every control, and the focus ring is visible throughout.
- With reduced motion requested, the cursor blink is confirmed off.
