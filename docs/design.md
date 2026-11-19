# UI design: early-computing engineering terminal

agentropy's interface follows one theme: an engineering console from the early days of computing, built to modern UI, UX and accessibility standards.

This document has two parts:

1. **The brief**, as given by the project owner. It was originally written for a physics-simulation teaching app, so it speaks of students, simulations, vectors and equations.
2. **The agentropy mapping**, which says how each rule applies to this app.

Where the two parts differ, part 2 is what gets built. The rules in part 1 that are not specific to physics apply unchanged.

---

## Part 1: The brief

**Theme: "Early-computing engineering terminal".** The UI should make users feel they are working at an engineering console from the early days of computing (1970s–80s CRT terminals like the DEC VT100 or IBM 5151), while following modern UI/UX and accessibility best practices.

### Visual style

- **Colours.** Dark near-black background (for example `#0B0F0C`, not pure `#000`), with phosphor green (`#33FF66`) as the primary text colour and amber (`#FFB000`) as the accent and highlight colour.
- **Typography.** Monospace everywhere, for headings, labels, readouts and code: "IBM Plex Mono", "JetBrains Mono", with a `ui-monospace` fallback. Use IBM Plex Sans only if long explanatory paragraphs need extra readability.
- **Shapes.** Sharp 1px borders, square corners, no gradients or soft shadows. Use box-drawing characters (`┌ ─ ┐ │ └ ┘`) for panels and dividers.
- **Terminal touches.** A command-prompt header (for example `> NEWTON_II.SIM --mode=projectile`), a blinking block cursor, status lines like `[OK] SIMULATION READY`, and numeric readouts formatted like instrument displays.
- **CRT effects, subtle only.** A faint scanline overlay and soft text glow on headings. Keep them low-intensity so equations, graphs and vectors stay perfectly sharp and readable.
- **Plots.** Simulations and plots should look like oscilloscope or plotter screens: thin grid lines, glowing traces, axis labels in monospace.
- **Colour coding.** Vector colour coding must remain distinct within the theme: forces = amber, velocity = cyan, acceleration = phosphor green, with a legend. Never rely on colour alone; also label each arrow (F, v, a).

### UX and accessibility

- **Contrast.** Text contrast must meet WCAG AA at minimum; aim for AAA on body text.
- **Motion.** Respect `prefers-reduced-motion`: disable flicker, glow pulsing and cursor blinking for users who request it. No flicker effects at all on content areas.
- **Keyboard.** Full keyboard navigation with visible focus indicators; sliders and buttons operable by keyboard.
- **Semantics.** Semantic HTML (headings, labels, buttons) so screen readers work.
- **Layout.** Responsive layout for laptop and tablet; clear section navigation styled like a terminal menu.
- **Rendered equations.** Equations (MathJax / KaTeX) must be recoloured to match the theme but stay crisp, never blurred by CRT effects.
- **Themes.** Include a toggle to switch between GREEN and AMBER phosphor themes, plus a "PAPER" light mode for projectors in bright classrooms.

### Inspiration

Look, don't copy:

- terminalcss.xyz
- WebTUI
- Amber Console
- AnderShell 3000
- The IBM Plex typeface site

---

## Part 2: The agentropy mapping

### What carries over unchanged

The colours, typography, shapes, CRT-effect limits, contrast targets, reduced-motion rules, keyboard operation, semantic HTML, the terminal-menu navigation and the three-theme switch all apply as written.

### What is translated

| In the brief | In agentropy |
|---|---|
| Students at a console | A developer inspecting and managing their AI coding tools |
| `> NEWTON_II.SIM --mode=projectile` | A prompt header that mirrors the current view: `> AGENTROPY.SCAN --tool=claude-code --kind=skills` |
| `[OK] SIMULATION READY` | A status line for the last scan: `[OK] SCAN COMPLETE  27 SKILLS  8 PROJECTS  600 MB` |
| Instrument-style numeric readouts | Counts and disk sizes |
| Simulations and plots as oscilloscope screens | The relationship graph and the stats charts |
| Vector colours (forces, velocity, acceleration) with a legend and labels | Scope colours in the graph, with a legend, a text tag and a shape on every node |
| Rendered equations stay crisp | Code, Markdown, JSON, diffs and transcripts stay crisp |
| PAPER mode for classroom projectors | PAPER mode for bright rooms and screen sharing |
| Sliders operable by keyboard | Every control operable by keyboard (the app has few sliders, many tables and menus) |

### Colour roles

| Role | GREEN theme | Notes |
|---|---|---|
| Background | `#0B0F0C` | Near-black, never pure `#000` |
| Primary text | `#33FF66` | About 14:1 contrast on the background |
| Accent, highlight, warnings | `#FFB000` | About 10:1 |
| Third colour | Cyan | A second data series, links, project scope in the graph |
| Errors and destructive actions | A reserved phosphor red | An addition to the brief. The green and amber palette has no colour for danger, and delete and error states need one. It never appears without a text label |

- **AMBER theme:** amber becomes the primary text colour and green the accent.
- **PAPER theme:** dark ink on an off-white background, with darkened green and amber accents so they keep their contrast on a light surface.
- Exact values for AMBER, PAPER, cyan, red and any dimmed text colours are whatever passes the contrast test below. Only the three values in the brief are fixed.

### Terminal components

| Component | Behaviour |
|---|---|
| Prompt header | Shows the current tool, item kind and scope as a command line, ending in a block cursor. It is a readable breadcrumb, not decoration |
| Status line | Reports the last scan or action with a text prefix: `[OK]`, `[WARN]` or `[ERR]`. The prefix carries the meaning; colour only reinforces it |
| Readout | A count or size in fixed-width, right-aligned numerals, so columns of numbers line up |
| Panel | A bordered region with a title. Real 1px CSS borders and a real heading give the structure; box-drawing characters decorate the title and dividers and are hidden from screen readers |
| Terminal menu | The sidebar navigation (tool, then item kind). The selected entry carries a `>` marker as well as a colour change |
| Key-hint bar | A bottom row listing the main shortcuts, for example `F5 RESCAN   / SEARCH   ^K COMMAND` |
| Read-only badge | `[READ-ONLY]`, always visible while editing is switched off |

### Graph and charts

- **Look.** Oscilloscope or plotter screens: thin grid lines, glowing traces, monospace axis labels.
- **Colour encodes scope:** user = phosphor green, project = cyan, plugin = amber.
- **Never colour alone.** Every node also carries a text tag for its kind (`[SKILL]`, `[MCP]`, `[HOOK]`, and so on) and a distinct shape. Edges are labelled with their relation.
- **Legend.** Always present.
- **Sharpness.** Node labels and chart values sit outside the CRT layers, like other content.

### CRT effects and their limits

- **Scanlines:** one faint overlay across the chrome of the app. It ignores pointer events.
- **Glow:** a soft text glow on headings only.
- **Excluded areas:** code, Markdown, JSON, diffs, transcripts, table cells, graph labels and chart values are themed in the same colours but sit outside both layers, so they stay perfectly sharp.
- **No flicker on content areas, for anyone.**
- **Off switch:** a setting turns CRT effects off entirely.

### Accessibility rules

1. **Contrast.** Every text and background pairing meets WCAG AA (4.5:1); body text meets AAA (7:1). This holds in all three themes.
2. **Automated contrast test.** A test computes the contrast ratio for every text/background token pair in every theme and fails the build if any pair falls below its target. New tokens must be added to the test.
3. **Reduced motion.** When `prefers-reduced-motion` is set, the cursor stops blinking and glow pulsing is removed.
4. **Keyboard.** Every control is reachable and operable by keyboard, with a clearly visible focus indicator.
5. **Semantics.** Real headings, labels, buttons, lists and tables. Decorative characters (box-drawing, prompt symbols, cursor) are hidden from assistive technology.
6. **Status and state are never colour-only.** Text prefixes, markers, tags and shapes carry the meaning.
7. **Layout.** The window adapts from tablet width upward; the sidebar collapses when narrow.

### Themes

| Theme | Use | Default |
|---|---|---|
| GREEN | Phosphor green on near-black | Yes |
| AMBER | Amber on near-black | |
| PAPER | Dark ink on off-white, for bright rooms and screen sharing | |

The choice is remembered between launches.

### Fonts

IBM Plex Mono is the interface font, with JetBrains Mono and `ui-monospace` as fallbacks. IBM Plex Sans is used only for long explanatory prose. Both Plex families are bundled inside the app under their open licence; nothing is fetched from the network.

### Verification

- The contrast test passes for GREEN, AMBER and PAPER.
- A screenshot is taken in each theme.
- A keyboard-only pass reaches and operates every control, and the focus ring is visible throughout.
- With reduced motion requested, the cursor blink and glow animations are confirmed off.
- Code and detail panes are confirmed free of the scanline and glow layers.
