# agentropy

A desktop control panel for the AI coding assistants on your machine: inspect everything they keep on disk, map how projects and sessions connect, and safely create, edit, copy, deduplicate, and delete configurations.

![agentropy overview, DARK theme](docs/screenshots/overview-dark.png)

*Screenshots show built-in sample data, not a real machine.*

> **Status:** agentropy supports **Claude Code** and the **Claude desktop app**. It starts **read-only on every launch** until you switch editing on, and every destructive or multi-file change previews a dry-run plan and keeps a 30-day backup in Trash. There are no published releases yet; for now you [build from source](#build-from-source).

## What it does today

- **Finds your tools.** Detects Claude Code and the Claude desktop app, including the Windows Store build whose data folder the vendor docs do not mention.
- **Lists everything**, by kind and by scope (user, project, local, plugin):
  projects, sessions, memory & rules (`CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/*.md`, auto memory), skills, commands, subagents, hooks, MCP servers, plugins and settings files.
- **Creates, searches/installs, edits, and copies configurations** for either **all projects (Global)** or a **specific project**:
  - **Web & GitHub Search & Install (`[SEARCH & INSTALL]`):** search real community **Skills**, **Subagents**, and **Hooks** across open web registries (`skills.sh` & `aitmpl.com` Catalog v1), optionally expand to live **GitHub Repository Search** (`api.github.com` or any `owner/repo`), click `SOURCE ... [OPEN ↗]` to open the repository/folder in your browser, preview `SKILL.md` plus any companion files (`references/`, `scripts/`, `templates/`), and install the full skill directory to Global or any Project.
  - **Skills** (`~/.claude/skills/` or `<project>/.claude/skills/`): create new skills, search & install from the web/GitHub, edit `SKILL.md`, and copy skills between projects or promote them to global.
  - **Subagents** (`~/.claude/agents/` or `<project>/.claude/agents/`): create, search & install from the web/GitHub, edit, copy, and delete subagents with 30-day Trash restore.
  - **Hooks** (`~/.claude/settings.json`, `<project>/.claude/settings.json`, or `<project>/.claude/settings.local.json`): create custom lifecycle hooks (`PreToolUse`, `PostToolUse`, `Stop`, `SessionStart`, etc.), search & install community hooks from the web/GitHub, copy hooks across scopes, or remove hooks while preserving all other settings keys and backing up to Trash.
  - **MCP servers** (`~/.claude.json`, `<project>/.mcp.json`, or project-local): add, edit, and copy stdio/HTTP/SSE servers while keeping existing secret env vars and headers safely on disk without exposing them to the UI.
  - **Best-practices rules & `CLAUDE.md`**: guided creation of modular `.claude/rules/*.md` files (with `paths:` glob frontmatter and starter templates), `CLAUDE.md`, and `CLAUDE.local.md`, including a 200-line guidance indicator.
- **Markdown Preview & Editor mode.** Switch any editable Markdown item (`skill`, `memory`/rule, `agent`, `command`) between structured **Preview** (YAML frontmatter table + rendered Markdown with code copy buttons), **Editor** (with `Ctrl+S` direct save, automatic 30-day Trash backup, and `before_hash` conflict detection), and **Raw** view.
- **Duplicate Skills finder.** Detect exact duplicate skill folders across projects and same-name differing variants (with line-by-line diffs), then promote exact duplicates to Global (`~/.claude/skills/`) and move redundant project copies to Trash in one reversible plan.
- **Groups each list by project.** Sessions, memory & rules, skills, hooks and MCP servers are listed under the project they belong to, with what applies in every project first and what plugins provide last.
- **Gets projects right.** Claude Code's transcript folder names cannot be decoded back into paths (`C:\a\b-c` and `C:\a\b\c` share one folder), so agentropy reads the real path from inside each transcript and merges the three places Claude Code records projects.
- **Draws an interactive map.** Explore how this machine, its projects, inherited global/plugin items, and session tool usage connect.
- **Command Palette (`Ctrl+K`).** Jump to any view, project, or creation workflow from the keyboard.
- **Shows disk usage** per tool and folder, largest first, including data the vendors' own cleanup commands ignore.
- **Shows content safely.** JSON is re-serialised with secrets masked. Credential files are never opened.
- **Deletes safely:** sessions, project records, skills, subagents, hooks, memory/rule files, and MCP servers.

![Skills list with Markdown preview, DARK theme](docs/screenshots/skills-dark.png)

## The map

![The map: a project expanded to show its branches, DARK theme](docs/screenshots/map-dark.png)

The MAP screen is a diagram you open step by step, from left to right:

- **This machine** has branches for **EVERY PROJECT** (global `~/.claude`), **PLUGINS**, **PROJECTS**, and **NOT PLACED**.
- **A project** holds its own sessions, memory & rules, skills, commands, subagents, hooks, MCP servers and settings, plus an expandable **INHERITED (GLOBAL & PLUGINS)** branch showing everything global/plugin-provided that applies there.
- **A session** shows the skills, MCP servers, subagents and plugins it used, with a count. Each is a link (a dashed box) to the real item.
- **A link can be followed the other way.** Open a skill to see every session that used it, the plugin that provides it, and the project it lives in.
- **Search, zoom, and focus.** Use `JUMP>` to jump directly to any project, skill, or MCP server, toggle `100%` / `75%` zoom or `OPEN PROJECTS`, press `F` to focus the map around any item, and switch between `SHOW IN MAP` and `SHOW IN LIST`.

What a session used is read from marks Claude Code leaves in its transcripts. Those marks are not documented, older sessions do not have them, and they do not cover commands, hooks or memory files. Things with no file on this machine, such as a claude.ai connector or a built-in subagent, are shown dotted.

## Managing, editing, and deleting

Click `[SEARCH & INSTALL (WEB / GITHUB)]`, `[+ NEW SKILL]`, `[+ NEW AGENT]`, `[+ NEW HOOK]`, `[+ NEW MCP SERVER]`, or `[+ ADD RULE / CLAUDE.MD]` from Overview, list headers, or the `Ctrl+K` Command Palette. Right-click any row (or press `Shift+F10` / `Del`)—or use the Detail pane—to **open the file/folder in Explorer**, edit, copy to another project/global, show in map, or delete.

Seven kinds of items can be deleted safely to Trash:

- **A session.** The conversation and everything that belongs to it (subagent transcripts, saved tool output, checkpoint snapshots) are moved to agentropy's trash.
- **A project's records.** Runs `claude purge` after backing up sessions and notes into Trash.
- **A skill, subagent, or memory/rule file.** Moves the skill folder or `.md` file to Trash.
- **A hook.** Backs up `settings.json` / `settings.local.json` to Trash for 30 days and removes only that hook entry while keeping all other settings intact.
- **An MCP server.** Keeps its full definition in Trash (including secrets and the `claude mcp add-json` restore command), then removes it via `claude mcp remove`.

Safety guarantees across all edits, copies, promotions, and deletes:

- **Read-only at every start.** Click `[READ-ONLY]` in the top bar (or confirm the one-time prompt when saving/applying) to enable editing for the current session.
- **Dry-run plan preview.** Creating, copying, promoting, upserting MCPs, and deleting show a full plan of steps, files involved, and commands before execution.
- **30-day Trash & optimistic conflict checks.** Overwritten or deleted files are kept in Trash for 30 days (restore never overwrites). Direct Markdown saves verify the file's content hash (`before_hash`) so external edits are never clobbered.
- **Secret preservation.** MCP edit drafts and redacted plans never expose raw tokens or env values to the UI; unchanged secrets stay on disk and are preserved in Rust during edits and cross-project copies.
- **Refuses when unsafe.** Refuses open or recently written sessions, plugin/managed/builtin/synced items, symlinks, and `AGENTS.md`.
- **Confined to Claude Code's paths.** Only `~/.claude`, `~/.claude.json` (via `claude` CLI), `<project>/.claude`, `<project>/CLAUDE.md`, `<project>/CLAUDE.local.md`, and `<project>/.mcp.json` may be touched. Your source code is never modified.

## What it will not do

- **It changes nothing unless you switch editing on.** Scanning and viewing never write and never run a program.
- **It has zero background telemetry or WebView network access.** Scanning and viewing are 100% offline. The WebView CSP stays locked down with no HTTP, shell, or file-system plugins; only when you explicitly search or preview remote items in the Search & Install modal does the Rust core perform read-only HTTPS GET requests strictly allowlisted to `skills.sh`, `www.aitmpl.com`, `api.github.com`, and `raw.githubusercontent.com` (with no credentials sent, 8s timeout, and bounded response caps).
- **It does not read credentials.** `.credentials.json`, OAuth token caches, key files and IDE lock files are on a deny list in the core.
- **It cannot show Claude desktop chat history.** That is kept with your account, not in local files.

## Build from source

You need [Node.js](https://nodejs.org) 22+, [Rust](https://rustup.rs) (stable), and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system (on Windows: the MSVC build tools and WebView2, which Windows 11 already has).

```sh
git clone <this repository>
cd agentropy
npm install
npm run tauri dev      # run the app
npm run tauri build    # build an installer into target/release/bundle/
```

To try the UI without the desktop shell, `npm run dev` opens it in a browser with sample data.

To check what agentropy finds on your machine without any UI (counts and sizes only, never file contents):

```sh
cargo run -p agentropy-core --example scan_summary
```

## The look

agentropy uses a **WebTUI / Monospace Web** interface built on crisp `IBM Plex Mono` typography, 1px borders, sharp corners, and modern accessibility standards. See [docs/design.md](docs/design.md).

- Two themes: **DARK** (neutral WebTUI dark) and **PAPER** (Monospace Web light mode for bright rooms and screen sharing).
- Body text meets WCAG AAA and all other text/borders meet WCAG AA in every theme; an automated test checks every colour pair.
- Full keyboard navigation: `Ctrl+K` command palette, `F5` rescan, `/` filter, `↑` `↓` move, `Esc` clear, `Del` delete, `Shift+F10` row menu.
- Native browser right-click clutter (`Share`, `Save as`, `Print`) is suppressed in favour of clean row actions and text copy/paste menus.
- Kind, scope and status are always written out (`[SKILL]`, `[PROJECT]`, `[BROKEN]`); colour only reinforces them.

![agentropy overview, PAPER theme](docs/screenshots/overview-paper.png)

## How it is built

One installed app, no local server. The Rust core runs inside the app and talks to the UI over Tauri's built-in channel.

```text
src/                 React + TypeScript UI
crates/core/         all logic: model, provider interface, providers, safety. No UI code.
src-tauri/           thin desktop shell (Tauri 2)
docs/                study, storage layouts, design spec, provider guide
```

Each tool family is one **provider**: a self-contained module that detects the tool, reads its data, and describes (never performs) changes. A single executor in the core carries changes out, and it starts read-only. Providers reach the machine through a `Host`, so they are tested against fixture folders on every operating system without the real tool installed. To add a tool, see [docs/adding-a-provider.md](docs/adding-a-provider.md).

Background reading:

- [docs/study.md](docs/study.md): the product, competitive and technical study behind the project.
- [docs/storage-layouts.md](docs/storage-layouts.md): where Claude Code, Claude desktop, Gemini CLI, Antigravity and Codex keep their data, with sources.

## Roadmap

| Release | Theme | Contents |
|---|---|---|
| M0 (done) | Scaffold | Provider interface, Claude scan, terminal UI, tests, CI; deleting sessions, project records, skills, memory files and MCP servers, with a trash; the map; lists grouped by project |
| v0.2 (done for Claude) | Manage & WebTUI | WebTUI/Monospace Web DARK + PAPER themes; create/edit/copy skills, MCP servers (secret-preserving), subagents (with delete), and `.claude/rules/` / `CLAUDE.md`; Markdown Preview/Editor; Duplicate Skills finder & Global promoter; enhanced Map; `Ctrl+K` Command Palette |
| Next | Multi-tool & Live | Session reader and search, activity stats, Antigravity/Gemini & Codex providers, cross-tool skill/MCP copy, signed installers |

## Development

```sh
cargo test --workspace     # core unit tests and fixture tests; also regenerates src/lib/bindings
cargo clippy --all-targets -- -D warnings
npm run typecheck && npm run lint && npm test
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[Apache-2.0](LICENSE). agentropy is an independent project and is not affiliated with Anthropic, Google or OpenAI.
