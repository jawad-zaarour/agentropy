# Interface design

agentropy looks like a calm, modern control panel that an engineer would be at home in: one monospace typeface, soft rounded surfaces, near-black ink on off-white (or the reverse), one blue accent, and a black pill for whatever is selected or primary. This page is the reference for that look and for the rules behind it.

## Principles

1. **Say what things are.** A skill is shown with its name, what it does, where it applies and how often it is used, not with a row of codes. Labels are written in sentence case, in plain words.
2. **One name for one thing.** `user` scope is called **Global** everywhere; `project-local` is **Local**. A subagent is never an "agent" in one place and a "subagent" in another.
3. **Quiet until it matters.** A healthy item carries no status badge. Colour and badges are spent on what needs a look: a broken plugin, a missing folder, an unsaved edit.
4. **Act where you are.** Whatever can be done with an item is offered wherever the item is shown: a list row, the detail pane, a node on the map. What you add appears there, selected.
5. **Nothing changes by surprise.** The app is read-only until editing is switched on, and every change shows its plan before it is applied.

## Visual language

| | |
|---|---|
| **Typeface** | Geist Mono for everything: headings, labels, prose and code. It is bundled with the app as one variable file; nothing is fetched from the network. The base size is 13px, the smallest text is 11px. |
| **Surfaces** | Cards with a 12px radius, a hairline edge and a faint shadow on an off-white (or near-black) window. Controls have a 6–8px radius. |
| **Primary** | Near-black on light, off-white on dark: the primary button, the selected navigation entry, the chosen theme. |
| **Accent** | One blue: links, the focus ring, the selected row, project scope, meters. |
| **Meters** | Shares and progress are drawn as fine vertical ticks (`TickBar`), with the number always written beside them. |
| **Icons** | Lucide line icons at 13–18px. An icon never stands alone without a label or an accessible name. |
| **Motion** | 120–180ms transitions for colour and position; dialogs rise a few pixels as they open. With "reduce motion" set, there is none. |

## Themes

Two themes, and a third choice that follows the operating system. The choice is made in the segmented control at the bottom of the sidebar and is remembered between launches.

`src/theme/tokens.ts` is the single source of truth for colour. `applyTheme` copies the values into CSS variables, Tailwind reads them as `bg-surface`, `text-dim` and so on, and `contrast.test.ts` checks every text and background pair in both themes.

| Role | Light | Dark | Used for |
|---|---|---|---|
| `bg` | `#FAFAFA` | `#0A0A0B` | The window |
| `sidebar` | `#F3F3F2` | `#0F0F10` | The sidebar and the status bar |
| `surface` | `#FFFFFF` | `#141415` | Cards, dialogs, menus |
| `raised` | `#F0F0EF` | `#1E1E20` | Inputs, code blocks, hovered rows, the track of a segmented control |
| `fg` | `#0A0A0A` | `#EDEDED` | Text |
| `fgDim` | `#5C5C59` | `#A3A3A8` | Secondary text |
| `line` | `#E6E6E4` | `#27272A` | Hairlines and card edges (decoration) |
| `lineStrong` | `#858582` | `#77777D` | The edge of an input or checkbox |
| `primary` / `onPrimary` | `#0A0A0A` / `#FFFFFF` | `#EDEDED` / `#0A0A0B` | The primary button, the selected entry |
| `accentOnPrimary` | `#84ADFF` | `#1D4ED8` | The accent where it stands on `primary`: the stem of the logo |
| `accent` / `accentSoft` | `#1D4ED8` / `#E6EDFE` | `#84ADFF` / `#162544` | Links, focus, selection, project scope |
| `success` / `successSoft` | `#166534` / `#E1F4E7` | `#4ADE80` / `#0F2A1B` | Installed, found, active |
| `warn` / `warnSoft` | `#8A4B00` / `#FAEFD9` | `#FBBF24` / `#33260A` | Needs a look; editing is on |
| `danger` / `dangerSoft` | `#B42318` / `#FCE7E5` | `#FF8A80` / `#3A1614` | Errors and removal, always with a label |
| `violet` / `violetSoft` | `#6D28D9` / `#EFE8FE` | `#C4B5FD` / `#2A1F4D` | Plugin scope |
| `teal` / `tealSoft` | `#0F6B64` / `#DBF3F0` | `#5EEAD4` / `#0E2F2B` | Local scope |
| `series1` / `series2` / `series3` | `#2A78D6` / `#EB6834` / `#1BAF7A` | `#3987E5` / `#D95926` / `#199E70` | The marks of a chart, in this order: thinking, a tool running and writing in a session's timeline. Never text |

Scope has the same colour everywhere (badges, icon tiles, the map): Global is neutral, Project is blue, Local is teal, Plugin is violet. The scope is always written out as well.

## Logo

<img src="logo/icon.svg" alt="The agentropy logo on its dark tile" width="88"> <img src="logo/icon-reversed.svg" alt="The agentropy logo on its light tile" width="88">

The mark is the letter **a** of agentropy. Three loose particles close its ring and become one solid line: disorder going down, which is what the app is for. The stem is drawn as the cursor of a prompt, because an agent is something you give an instruction to.

**How it is drawn.** On a square of 96, with one line weight of 9 and round ends:

- the ring is a circle of radius 15.5 around (48.5, 50.5), open for 80 degrees on the upper left;
- three particles lie on the diagonal through that opening. The nearest sits on the ring itself; each next one is about three quarters the size and a little further away than the one before;
- the stem is as tall as the ring and stands on its right side;
- the tile has a corner radius of a quarter of its side.

**Colours.** Three in the app, and one more for the icon in the taskbar.

| Where | Tile | Letter and particles | Stem |
|---|---|---|---|
| Light theme, favicon | `#0A0A0A` | `#FFFFFF` | `#84ADFF` |
| Dark theme | `#EDEDED` | `#0A0A0A` | `#1D4ED8` |
| One colour, on any ground | none | `#0A0A0A` or `#FFFFFF` | the same |
| Window and taskbar icon | none | `#2563EB` | the same |

In the app the tile is `primary`, the letter `onPrimary` and the stem `accentOnPrimary`, so the logo follows the theme.

The window and taskbar icon has no tile. A taskbar draws an icon at 16 to 48 pixels: on a tile the letter was a few pixels wide and hard to read, so the mark alone fills the square. A taskbar can be light or dark and the icon cannot follow it, so the mark is one blue that shows on both; black would be lost on a dark taskbar and white on a light one.

**Files.**

| File | What it is for |
|---|---|
| `docs/logo/icon.svg`, `icon-reversed.svg` | The mark on its dark tile and on its light tile |
| `docs/logo/mark-dark.svg`, `mark-light.svg` | The mark alone, in one colour |
| `docs/logo/app-icon.svg` | The source of the window and installer icons: the mark alone, filling the square |
| `public/favicon.svg` | The icon of the browser preview |
| `src/app/logo.ts` | The same numbers, as the reference the test compares the files with |
| `src-tauri/icons/` | The icons made from `app-icon.svg` |

`src/app/logo.test.ts` checks that all of them hold the same drawing. To make the icons again after a change, run `npx tauri icon docs/logo/app-icon.svg`. It also writes `64x64.png` and folders for Android and iOS, which this project does not use: delete those. Then run `cargo clean -p agentropy` (with `--release` for a release build) before building: without it the window keeps the icon it was built with before.

**Using it.**

- **With the name:** the tile, a gap of a quarter of the tile, then `agentropy` in Geist Mono at weight 650, at a size of about 0.42 of the tile's side. "AI control panel" may stand under it in the secondary text colour.
- **Clear space:** keep a quarter of the tile's side free of text and other marks on every side.
- **Smallest size:** 16 pixels. Below that the particles cannot be seen.
- **On a dark ground** use the light tile or the light mark; on a light ground the dark ones. The tile never stands on a ground of its own colour.
- **Do not** stretch or turn it, recolour it, add a shadow or a glow, move the particles, or draw it again by hand: use the files.

## Layout

```text
┌──────────┬──────────────────────────────────────────────┐
│          │ Top bar: where you are · rescan · lock · New │
│ Sidebar  ├──────────────────────────────────────────────┤
│          │                                              │
│ screens  │ The screen: usually a list or a canvas       │
│ kinds    │ beside the detail of what is selected        │
│ upkeep   │                                              │
│          ├──────────────────────────────────────────────┤
│ theme    │ Status bar: last scan · keyboard hints       │
└──────────┴──────────────────────────────────────────────┘
```

- **Sidebar.** The three screens that are not lists (Overview, Map, Discover), then the kinds of item in two groups (Workspace, Configuration), then upkeep (Duplicates, Trash). It collapses to icons on request and by itself below 920px.
- **Top bar.** The name of the screen, a rescan button, the editing lock, and **New**, which offers every kind that can be created.
- **Two panes.** From 1024px the list or canvas sits beside the detail; below that they stack.
- **The address.** The screen, the project a list is narrowed to and the selected item are kept in the address (`#/list/skill?item=…`), so Back works and a screen can be linked to.

## Several tools

- **One switch, at the top of the sidebar.** It chooses whose things every screen shows: all tools, or one. It is there only when more than one tool is installed, lists only the installed ones, and keeps its choice between visits. The chosen tool is named beside the screen's title.
- **Each tool's own mark, in one colour.** A tool is shown by the mark people know it by (`src/lib/toolIcons.ts`, kept as files in `docs/logo/tools`): Claude's spark, Codex's cloud with a prompt, Antigravity's arch. Each is one filled shape in the colour of the text, so it follows the theme and the chosen state of a control, and the tools are told apart by shape, not by colour. A mark is decoration: the tool's name is in its label and its tooltip. The marks are trademarks of Anthropic, OpenAI and Google, used only to name the tools.
- **Rows say who reads them** when every tool is shown: the marks of the tools that read an item follow its name. With one tool chosen they are left out, since they would all say the same.
- **Dialogs ask which tool** only when there is a choice, with the tool the screens are narrowed to as the first answer, and then show only what that tool has: its hook events, its places, its fields.
- **Words follow the tool.** A sentence names the tool it is about ("Codex reads this to decide…"), and where it holds for every tool it names none.

## Components

They live in `src/components/ui/`.

| Component | Notes |
|---|---|
| `Button`, `IconButton` | Four variants: primary, secondary, ghost, danger. An icon button always has a label, shown as a tooltip. |
| `Badge`, `ScopeBadge`, `StatusBadge`, `KindTile` | Small labels and icon tiles. A status badge is not drawn for a healthy item unless asked. |
| `Card`, `EmptyState`, `TickBar`, `Kbd` | A card is a real `<section>` with a heading. An empty state says what would be here and offers the next step. |
| `Segmented` | One choice of a few, as a radio group: one tab stop, arrow keys move the choice. Used for tabs, filters and the theme. |
| `Field`, `Input`, `Select`, `Textarea`, `Checkbox` | A visible label for every control, with its hint and its error in a fixed place. |
| `Dialog` | The native `<dialog>`: focus is trapped, Escape closes, and focus returns to where it was. Buttons are pinned in a footer. |
| `ContextMenu`, `useMenu` | One menu component for right-click menus and for buttons that open a menu. Inside a dialog it is placed inside the dialog, so it stays usable. |
| `CommandPalette` | `Ctrl+K`. Every word typed must match; results are grouped. |
| `Toast` | The report of the last action, with its follow-up steps. Success goes away by itself; warnings and errors stay. |

Shared behaviour is kept in one place: what can be done with an item is decided by `entityActions` (rows, the detail pane and the map all read it), what a kind of item is and whether it can be created or removed is in the `KIND_META` table, and what any screen can ask the app to do goes through the `Workbench` context.

## The screens

- **Overview.** A summary of the machine, the "needs attention" list, a tile per kind with its split by scope, the most used items, recent projects, the tools found, and storage as a segmented bar with a table.
- **Projects.** Cards, most recently used first. The side panel lists what the project holds, with a way to open or add to each kind.
- **Lists.** A virtualised table (only the rows on screen exist), grouped by project. Rows have two lines: the name, then what tells the item apart. Columns that say nothing are left out: no Scope column when every item has the same scope, no Project column under project headings.
- **Map.** A tree drawn left to right. A box's outline says what it is: solid for an item where it lives, dashed with an arrow for a link, dotted for something that is not on this machine. Global, a project and their groups carry a **+** that adds something there.
- **Discover.** The catalog on the left, the selected entry in full on the right, the install controls pinned under the preview.
- **Duplicates** and **Trash.** One card per group or entry, with the action on the card.

## Accessibility

1. **Contrast.** Body text meets WCAG AAA (7:1) and every other text meets AA (4.5:1) on every background, including coloured text on its own tint. The edges of inputs and the focus ring meet 3:1. `contrast.test.ts` fails the build otherwise.
2. **Keyboard.** Every control is reachable and usable from the keyboard. Lists and the map are single tab stops with arrow-key movement. The focus ring is a 2px accent outline and is never removed.
3. **Names and structure.** Real headings, labels, buttons, lists and tables. Dialogs and regions are named. Icon-only buttons have accessible names.
4. **Never colour alone.** Scope, state and kind are written out; the tick bars are decoration beside a number.
5. **Reduced motion.** Transitions and animations are switched off when the system asks for it.
6. **Announcements.** Scan state, counts that change while filtering, and the report of each action are announced politely; errors are announced at once.

## Performance

- The first paint loads the shell and the overview. The map, the catalog, the dialogs and the Markdown renderer are separate chunks, fetched the first time they are shown.
- Lists are virtualised, and filtering uses a deferred value, so typing stays instant with thousands of sessions.
- Map boxes are memoised: moving the selection redraws two boxes, not the whole diagram.
- One variable font file replaces a file per weight.

## Changing the look

Change a colour in `src/theme/tokens.ts` (and the matching first-paint default in `theme.css`), then run `npm test`: the contrast test tells you whether the pair is still readable. Element defaults live in the `base` layer and shared classes in the `components` layer of `theme.css`, so a utility class on an element always wins.
