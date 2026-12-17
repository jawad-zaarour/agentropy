# agentropy: a desktop control panel for local AI coding assistants

Product, competitive and technical study behind agentropy. Researched 2026-11-19.

## Context

The goal is an open-source desktop app that fully manages the AI coding assistants on a machine: see, create, edit and delete projects, skills, sessions, memory, hooks, MCP servers, plugins, agents, commands and settings. It starts with Claude Code and the Claude desktop app, then Gemini/Antigravity, then Codex and others.

Decisions made at the start:

- **One installed app, one package.** No browser UI talking to a separately launched backend.
- **Stack:** Tauri 2, Rust core, React + TypeScript UI.
- **Scope:** a project of its own, a full management control panel (not a contribution to someone else's tool).
- **Name:** `agentropy`.
- **Look:** an "early-computing engineering terminal" theme (1970s–80s CRT console), built to modern accessibility standards. See section 4.1.
- **After approval:** save this study into the repo as docs, then scaffold the app with the provider interface and a read-only Claude Code provider.

The research changed two things: the order of work (what to build first so the project stands out), and the Gemini plan (Google replaced Gemini CLI with Antigravity CLI in June 2026).

Evidence tags used below: **[D]** official docs, **[O]** observed read-only on one Windows 11 machine ("this machine" or "here" below), **[3P]** third-party report.

---

## 1. Findings: where each tool stores its data

### 1.1 Claude Code (CLI)

Root is `~/.claude/` plus the sibling file `~/.claude.json` (Windows: `%USERPROFILE%\.claude\`). `CLAUDE_CONFIG_DIR` relocates both. Paths are the same on all three OSes except the managed tier.

| Data | Location | Format | Notes |
|---|---|---|---|
| Settings: user / project / local | `~/.claude/settings.json`, `<proj>/.claude/settings.json`, `<proj>/.claude/settings.local.json` | strict JSON | Precedence: managed > CLI flag > local > project > user; list keys merge [D] |
| Settings: managed | Win `C:\Program Files\ClaudeCode\managed-settings.json` (+ `HKLM\SOFTWARE\Policies\ClaudeCode`), macOS `/Library/Application Support/ClaudeCode/`, Linux `/etc/claude-code/` | JSON / registry / plist | Read-only for us [D] |
| Global state | `~/.claude.json` | JSON, ~95 keys | Account info, user and local MCP servers, per-project state. Claude Code rewrites it while running [D][O] |
| Memory | `~/.claude/CLAUDE.md`, `<proj>/CLAUDE.md` or `<proj>/.claude/CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/*.md`, `~/.claude/rules/*.md` | Markdown, `@path` imports (max 4 hops) | `AGENTS.md` is the fallback when no CLAUDE.md exists [D] |
| Auto memory | `~/.claude/projects/<encoded>/memory/MEMORY.md` + topic files | Markdown | Shared across worktrees of one repo [D][O] |
| Skills | `~/.claude/skills/<name>/SKILL.md`, `<proj>/.claude/skills/`, plugin `skills/`, synced `~/.claude/skills/synced/` | Markdown + YAML frontmatter | 27 personal skills here [D][O] |
| Commands, agents, output styles | `commands/*.md`, `agents/*.md`, `output-styles/*.md` under `~/.claude/` and `<proj>/.claude/` | Markdown + frontmatter | Commands are the legacy form of skills [D] |
| Hooks | `hooks` key in any settings file; plugin `hooks/hooks.json`; skill and agent frontmatter | JSON | 33 event names; entries merge across levels [D] |
| MCP servers | user: `~/.claude.json` → `mcpServers`; local: `~/.claude.json` → `projects["<path>"].mcpServers`; project: `<proj>/.mcp.json`; plugin; managed | JSON | Collision order: managed > local > project > user > plugin [D] |
| Plugins | `~/.claude/plugins/installed_plugins.json`, `known_marketplaces.json`, `cache/<mkt>/<plugin>/<ver>/`; enabled state in the `enabledPlugins` settings key | JSON + dirs | Official read API: `claude plugin list --json` [D][O] |
| Sessions | `~/.claude/projects/<encoded-cwd>/<session-id>.jsonl`, plus `<session-id>/subagents/`, `tool-results/` | JSONL, ~45 record kinds | **Format is officially internal and changes between versions** [D] |
| Prompt history | `~/.claude/history.jsonl` | JSONL | `display, timestamp, project, sessionId` [O] |
| Checkpoints | `~/.claude/file-history/<session>/` | file snapshots | 41 MB here [O] |
| Live sessions | `~/.claude/sessions/<pid>.json` | JSON | Purpose documented, format not. Official API: `claude agents --json --all` [D][O] |
| Credentials | `~/.claude/.credentials.json` (Windows, Linux); Keychain (macOS) | JSON | Never read or copy |

Facts that shape the design:

- **Project folder encoding is lossy.** `C:\a\b-c` and `C:\a\b\c` both encode to `C--a-b-c`. Recover the real path from the `cwd` field inside the transcript, never by decoding the directory name. [O]
- **Three sources list projects, and they disagree.** `~/.claude.json` has 27 project entries (keys mix `C:/…` and `C:\…`; three pairs are the same folder once normalised); `projects/` holds 8 directories; `history.jsonl` has its own `project` field (backslashes). The provider must merge and normalise all three. [O]
- **`~/.claude.json` is rewritten constantly while Claude Code runs** (it changed 16 seconds before the check, with five backups rotated in about 15 minutes). The docs do not say what happens to outside edits, so assume a running session can overwrite them. [O]
- **Changes take effect at different times.** Settings, skills and agents are watched and reload live; plugin changes need `/reload-plugins`; output styles are read only at startup. [D]
- **Sessions are auto-deleted.** `cleanupPeriodDays` defaults to 30. Auto memory, `history.jsonl` and `stats-cache.json` are not swept. [D]
- **Scale on this machine:** `~/.claude` is about 600 MB: 456 MB of transcripts, 87 MB of plugins, 41 MB of checkpoints. [O]
- **Some data has an official, stable read command**, which is safer than parsing files: `claude plugin list --json`, `claude agents --json`, `claude auth status`. There is no documented `claude mcp list --json`. [D]

### 1.2 Claude desktop app

| Data | Location | Notes |
|---|---|---|
| Config | Docs: Win `%APPDATA%\Claude\claude_desktop_config.json`, macOS `~/Library/Application Support/Claude/`. **This machine (MSIX build): `%LOCALAPPDATA%\Claude-Data\claude_pzs8sxrjxfjjc\`**, which no Anthropic doc names. Linux path is undocumented. | Detection must probe several candidates [D][O] |
| MCP servers | `mcpServers` key in `claude_desktop_config.json` | Absent on this machine; the file only holds `coworkUserFilesPath` and `preferences` [O] |
| Code-tab sessions | Metadata in `claude-code-sessions/<id>/<id>/local_<uuid>.json`; transcripts in `~/.claude/projects/` with `entrypoint: "claude-desktop"` | The Claude Code reader already covers the transcripts [D][O] |
| Chat conversations | Tied to your account and synced across devices. No local history store was found here, only Chromium caches; no official page states outright that nothing is kept locally. | Treated as not manageable locally; the UI will say so [D][O] |
| Desktop vs CLI MCP | The desktop Code tab loads `claude_desktop_config.json` servers; the standalone CLI does not. `claude mcp add-from-claude-desktop` copies them, on macOS and WSL only. | A cross-tool "copy server" action has real use on Windows [D] |
| Extensions (`.mcpb`) | Install directory is undocumented | Could not determine |
| Disk usage | 10.9 GB here, of which 9.65 GB is `vm_bundles\` (Cowork VM images) | Worth surfacing in stats [O] |
| Secrets | `config.json` holds OAuth token-cache keys | Never read or copy [O] |

### 1.3 Gemini CLI and Google Antigravity

**Important change.** Google announced on 2026-05-19 that Gemini CLI is moving into Antigravity. On 2026-06-18 Gemini CLI stopped serving consumer accounts (free, AI Pro, Ultra); it still works with paid API keys and enterprise licences. Its replacement is Antigravity CLI (`agy`). [D: Google Developers Blog]

Antigravity now has three surfaces, and all of them live inside the same `~/.gemini` folder Gemini CLI uses. So "Gemini" is one provider family with four surfaces, not two separate tools.

| Data | Location | Format | Notes |
|---|---|---|---|
| Shared customisations | `~/.gemini/config/`: `skills/`, `rules/*.md`, `agents/`, `plugins/<p>/plugin.json`, `hooks.json`, `mcp_config.json`, `config.json`, `projects/<uuid>.json` | Markdown / JSON | Used by App, CLI and IDE [D][O] |
| Per-surface data | App `~/.gemini/antigravity`, CLI `~/.gemini/antigravity-cli`, IDE `~/.gemini/antigravity-ide` | mixed | Docs give no per-OS variants [D] |
| CLI settings | `~/.gemini/antigravity-cli/settings.json` | JSON | App and IDE settings are UI-only in the docs [D] |
| Rules / memory | Global `~/.gemini/GEMINI.md`, `~/.gemini/AGENTS.md`, `~/.gemini/config/rules/*.md`; workspace `AGENTS.md` / `GEMINI.md`, `.agents/rules/*.md` | Markdown, optional `trigger:` frontmatter | `~/.gemini/GEMINI.md` is also read by Gemini CLI [D] |
| Skills | `.agents/skills/<name>/SKILL.md`, `~/.gemini/config/skills/`; the CLI also reads `~/.gemini/antigravity-cli/skills/` and `~/.gemini/skills/` | Markdown + frontmatter | **The three surfaces read different paths** [D] |
| MCP | `~/.gemini/config/mcp_config.json`, `.agents/mcp_config.json` | JSON, `mcpServers`, uses `serverUrl` | 15 servers here [D][O] |
| Hooks | `~/.gemini/config/hooks.json`, `.agents/hooks.json` | JSON, 6 events | Event names differ from Gemini CLI and Claude [D] |
| Conversations | `<surface>/conversations/<uuid>.pb` (older) or `<uuid>.db` (newer); CLI index `antigravity-cli/conversation_summaries.db`; readable transcripts at `brain/<id>/.system_generated/logs/transcript*.jsonl` | see below | Almost entirely undocumented [O] |
| Legacy Gemini CLI | `~/.gemini/settings.json`, `commands/**/*.toml`, `agents/*.md`, `extensions/<name>/gemini-extension.json`, `projects.json` (path → slug), `tmp/<slug>/chats/session-*.jsonl` (older: `.json`) | JSON / TOML / JSONL | Session JSONL must be replayed (`$set`, `$rewindTo`, `$patch` records) [D][3P] |

What can be read from Antigravity conversations:

- **Old `.pb` files: not readable.** They look encrypted (no structure, no published schema or key). Show them as "metadata only". [O]
- **Newer `.db` files: partly.** They are SQLite, but the message bodies are protobuf with no published schema. [O]
- **The CLI's summary index: yes.** Plain SQLite with titles, workspace, status and a full-text index. Best source for listing and search. [O]
- **JSONL transcripts: yes**, for conversations from mid-2026 on. Use these for content. [O, half-confirmed by docs]
- **Never write to any of these.** Open live databases read-only.

On this machine: Gemini CLI 0.59.0 (21 legacy sessions), Antigravity App 2.11.0, IDE 2.5.5, and `agy` with 53 conversations (about 159 MB; the CLI folder is about 323 MB). [O]

### 1.4 OpenAI Codex (architecture check)

| Data | Location | Format |
|---|---|---|
| Home | `~/.codex` (`CODEX_HOME`) | |
| Config | `config.toml` (user), `.codex/config.toml` (project), system dir; MCP in `[mcp_servers.<id>]`, plugins in `[plugins]` | **TOML** |
| Memory | `AGENTS.md` / `AGENTS.override.md`, global and root → cwd | Markdown |
| Skills | `.agents/skills`, `~/.agents/skills`, bundled `~/.codex/skills/.system/` | SKILL.md |
| Hooks | `hooks.json` or `[hooks]`, 14 events | JSON / TOML |
| Subagents | `agents/*.toml` | TOML |
| Sessions | `sessions/YYYY/MM/DD/rollout-<time>-<uuid>.jsonl` with `cwd` inside; SQLite index `state_5.sqlite` | JSONL + SQLite |
| Official API | `codex app-server` (JSON-RPC): `thread/list`, `skills/list`, `hooks/list`, `config/read` | Best official API of the three [D] |

**Verdict: the provider architecture scales to a third tool**, provided it has three properties:

1. **Capability flags per item kind**, because each tool supports a different subset (and some data is unreadable).
2. **No assumption about file format**: JSON, TOML, Markdown, SQLite and protobuf all appear.
3. **Shared files with several readers.** `~/.agents/skills/` is read by Gemini CLI, Codex and Cursor; `AGENTS.md` by Codex, Antigravity and Cursor; `~/.gemini/GEMINI.md` by Gemini CLI and Antigravity. An item must be able to list several tools that consume it.

Cursor is feasible later (`~/.cursor/mcp.json`, `.cursor/rules/*.mdc`, JSONL transcripts under `~/.cursor/projects/`). **ChatGPT desktop is not feasible**: history is in the cloud and there are no local config files to manage.

### 1.5 Not possible or unclear

- Claude desktop chat history: account-side; no local store found.
- Antigravity old `.pb` conversations: unreadable offline.
- ChatGPT desktop: nothing local to manage.
- Running instances: only `claude agents --json` is official. Everything else (pid files, lock files, process scans) is a heuristic and will be labelled so.
- Undocumented: Claude desktop's extension install folder and Linux data folder; Antigravity conversation storage and retention; any JSON listing command for Gemini CLI.
- Claude Code transcripts are an internal format; the parser can break on any release.
- Antigravity's layout is the least stable of all: `agy` went from 1.0.0 to 1.5.12 in about six months with repeated storage changes, so that provider will need the most upkeep.

---

## 2. Competitive landscape and positioning

Star counts are from the GitHub API on 2026-11-19.

| Project | Stars | Stack | What it does | Gaps |
|---|---|---|---|---|
| [cc-switch](https://github.com/farion1231/cc-switch) | 155.7k | Tauri 2, Rust, React | Providers, MCP, skills, prompt files, sessions, usage, for 12 tools incl. Claude desktop. Very active. | Hooks and plugins are only preserved, not managed. No subagents, commands, "why does this apply" view, graph or audit. Has overwritten user settings ([#1198](https://github.com/farion1231/cc-switch/issues/1198), [#3631](https://github.com/farion1231/cc-switch/issues/3631)). |
| [HarnessKit](https://github.com/RealZST/HarnessKit) | 500 | Rust + TS | Skills, MCP, plugins, hooks, memory, rules, subagents for 17 agents; 20-rule audit. | No graph. Antigravity only partly. Scope bug [#189](https://github.com/RealZST/HarnessKit/issues/189). |
| [Cross-Code Organizer](https://github.com/mcpware/cross-code-organizer) | 395 | Node, web dashboard via `npx` | Inventory, "Show Effective" (shadowed / conflict), token cost, duplicate cleanup with undo. | Claude-centred. No Antigravity, Gemini or Claude desktop. Optional metrics. Not an installed app. |
| [claude-code-tool-manager](https://github.com/tylergraydev/claude-code-tool-manager) | 382 | Tauri 2, Svelte | MCP, commands, skills, subagents, hooks, session explorer. | Slowing since May 2026. No Antigravity or graph. |
| [Loadout](https://github.com/migsilva89/loadout) | 104 | Swift, **macOS only** | "See and manage what your coding assistants load": per-project view, real usage from logs, trash and backups, for Claude Code, Codex, Antigravity. | The closest concept, but no Windows or Linux, no graph, no settings. |
| [claude-config-manager](https://github.com/dustinlacewell/claude-config-manager) | 97 | Tauri | Edits every Claude Code config file; **has a dependency graph** and broken-reference detection. | Claude Code only. No release since April 2026. |
| [opcode](https://github.com/winfunc/opcode) (was Claudia) | 22.5k | Tauri | Claude Code GUI. | Stagnant: last release Aug 2025, no Windows binaries. |
| [agentsview](https://github.com/kenn-io/agentsview) | 6.5k | Go, Svelte, Tauri | Session viewer and search for 50+ agents. | Viewer only. |
| [claude-code-history-viewer](https://github.com/jhlee0409/claude-code-history-viewer) | 2.3k | Tauri 2 | Sessions for 31 assistants, delete, analytics. | Sessions-focused. |
| [vercel-labs/skills](https://github.com/vercel-labs/skills) | 40k | CLI | Install skills into ~79 agents. | Skills only, CLI only. |
| [ccusage](https://github.com/ccusage/ccusage) | 19.5k | CLI | Cost and usage. | Usage only. |

**Is the idea already covered? Partly.** Every single piece exists somewhere, and the union of four or five tools covers roughly 85% of your list. No single installed app does full management across tools and also shows how the pieces relate.

- **Crowded (do not lead with these):** session viewers and search, usage and cost trackers, provider/API-key switching, skill installers.
- **Thin or missing:** managing hooks, plugins, subagents and commands across tools; showing what applies in a project and where each value came from; a relationship graph (only claude-config-manager has one, Claude-only and stale; other attempts have 0–18 stars, so demand is unproven); disk usage per tool and project; Antigravity configuration; safety.
- **The gap is real but narrow, and it is closing.** HarnessKit, Cross-Code Organizer and Loadout each hold part of it, and Anthropic keeps adding its own inspection commands. Depth on Claude alone is being commoditised; cross-tool coverage is the durable angle.
- **Vendors cover part of it per session:** Claude Code has `/context`, `/doctor`, `/skills`, `/hooks` (view only), `/mcp`, `/plugin`, `/memory`, `claude purge`. None of them work across projects or across tools.

**Positioning:** *agentropy is the full control panel for the AI coding tools on your machine: see everything, understand how it fits together, change it safely.*

| Pillar | What it means | Who lacks it |
|---|---|---|
| Complete | Every item kind (including hooks, plugins, subagents, commands) for every supported tool | cc-switch |
| Understandable | A map of how things relate, and a "why" view: what applies in this project and where it came from | cc-switch, HarnessKit; CCO is Claude-only |
| Safe | Read-only until you turn editing on; every change previewed, backed up and undoable; no network at all | All of them write directly; CCO has optional metrics |

agentropy will not do provider or API-key switching. That is cc-switch's ground.

**Honest expectation.** Matching cc-switch's scale by features is not realistic. A sharp launch (graph screenshot, safety story, listing on [awesome-claude-code](https://github.com/hesreallyhim/awesome-claude-code)) could plausibly reach hundreds to a few thousand stars; that is my estimate, not a measured figure. The certain return is the skill set (Rust, Tauri, parsers, safe file operations) and a serious portfolio project.

---

## 3. Product: users, MVP, roadmap, risks

**Target user:** a developer who uses two or more AI coding tools, or one tool across many projects, and has lost track of what is installed where.

**Top pain points**

1. **"I don't know what is installed where."** This machine alone has 27 Claude skills, about 39 Gemini/Antigravity skills in two folders, 15 MCP servers in Antigravity and 5 in Codex.
2. **"Why does this setting apply, or not?"** Claude Code has five settings levels; its own tools only explain the current session ([docs](https://code.claude.com/docs/en/debug-your-config)).
3. **"It is eating my disk."** 10.9 GB for Claude desktop here; the Cowork VM issue has 281 reactions ([#22543](https://github.com/anthropics/claude-code/issues/22543)).
4. **"My sessions vanish, and I can't clean up safely."** 30-day auto-delete ([#59248](https://github.com/anthropics/claude-code/issues/59248), 48 reactions).
5. **"I'm afraid a manager will break my config."** See the cc-switch issues above.

**Roadmap**

| Release | Theme | Contents |
|---|---|---|
| M0 (this session) | Scaffold | Repo, CI, provider interface, read-only Claude Code scan, minimal UI |
| **v0.1 (MVP)** | **See** | Read-only inventory for Claude Code: projects, memory, skills, agents, commands, hooks, MCP, plugins, settings. Session browser with search. Disk usage and activity stats. Live refresh. Claude desktop detection and disk. Antigravity/Gemini config read-only (skills, rules, MCP, hooks, plugins) to prove the multi-tool design. Installers for 3 OSes. |
| v0.2 | Manage | The safe-write engine, then create / edit / delete for memory, skills, agents, commands; skill templates; MCP, hooks and settings editing; plugin enable/disable; session delete, clear and archive with trash and undo. |
| v0.3 | Understand (public launch) | Relationship graph, the "why" view, health checks (orphaned, duplicate, broken, shadowed, plain-text secrets), disk cleanup planner. |
| v0.4 | More tools | Antigravity sessions and write support; Codex provider. |
| v0.5 | Live and cross-tool | Running instances; copy a skill or MCP server from one tool to another. |
| v1.0 | Trust | Signed builds, winget and Homebrew, provider authoring guide, Cursor. |

The MVP is read-only on purpose: a manager must read everything correctly before it may change anything, and it is already useful on day one (inventory, search, disk).

**What will make it stand out**

- A distinctive terminal look that none of the competitors have; it makes every screenshot recognisable.
- The graph as the README's first screenshot.
- The "why" view, across tools.
- A visible safety promise: a read-only badge, a diff before every change, an undo list.
- The disk view finds gigabytes in the first minute.
- A small installer and a one-line install.
- "Add a tool in one folder" contributor guide, with a support table generated from the code.

**Risks**

| Risk | Mitigation |
|---|---|
| Vendors change file formats | Tolerant parsers that skip unknown records; a scan never fails as a whole; test fixtures per tool version; prefer official commands; a diagnostics page showing what was not understood |
| Data loss on delete | Move to trash, never delete directly; undo; typed confirmation for permanent removal; credential files are never touched |
| Overwriting user config | Edit in place keeping unknown keys and formatting; refuse if the file changed since it was read; backup; atomic write |
| Editing while a tool runs | Detect live sessions; warn or block for files the tool rewrites (such as `~/.claude.json`); tool databases are never written |
| Privacy | No network code; no telemetry; search index is local, optional and purgeable; secrets masked; credential files on a deny list |
| Unsigned installers | Windows shows "Windows protected your PC" (and Smart App Control on Windows 11 blocks unsigned apps outright); macOS needs "Open Anyway" in System Settings. See open question 7 |
| Scope | One tool done deeply before the next |

---

## 4. Tech stack

| Option | Install | Typical size | Dev effort | Learning value | Contributor-friendly | Graph / charts | One installed app? |
|---|---|---|---|---|---|---|---|
| Local web app (FastAPI or Node + browser) | `pipx` / `npx`, needs a runtime | small | lowest | low | high | full web | **No**: this is the UI + backend split you ruled out |
| **Tauri 2 (Rust + React)** | native installers, Homebrew, Scoop | ~3–18 MB | high | **highest** | medium | full web | **Yes** |
| Electron (TypeScript) | native installers | ~85–300 MB | medium | low | highest | full web | Yes |
| Wails (Go + React) | native installers | not verified | medium | medium | lower | full web | Yes; v3 became stable on 2026-10-26, so it is very new |
| Python GUI or TUI | `pipx` or bundled | not verified | low | low | medium | weak; a TUI cannot draw the graph well | Partly |
| Plugin inside one tool | trivial | tiny | low | low | — | none | No: tied to one tool |

Sizes are third-party figures, not controlled benchmarks; the scaffold's verification step records agentropy's real installer size.

**Chosen: Tauri 2** (current: 2.12.7; a 3.0 alpha exists and is not for us yet). The Rust core runs inside the app and talks to the UI over Tauri's built-in channel, so there is no local server.

Known Tauri costs: on Linux, WebKitGTK can show a blank window with NVIDIA drivers on Wayland (there is a documented workaround); unsigned Windows builds can trigger antivirus false positives.

- **Core (Rust):** `serde` / `serde_json`; `toml_edit` (TOML edits that keep comments); a format-preserving JSON editor; a YAML frontmatter parser; `rusqlite` (reads Antigravity and Codex databases read-only, and holds our own cache with full-text search); `notify` (file watching); `sysinfo` (processes); `tempfile` (atomic writes); `trash`.
- **Shared types:** `tauri-specta` or `ts-rs` to generate TypeScript types from the Rust ones.
- **UI:** React, TypeScript, Vite, Tailwind with our own terminal theme tokens, Radix primitives for accessible behaviour (no stock component look), TanStack Query / Router / Virtual, React Flow with ELK layout (graph), CodeMirror 6 (editor and diff), Recharts (stats), all restyled to the theme.
- **Fonts:** IBM Plex Mono and IBM Plex Sans, bundled inside the app (open licence). Nothing is fetched from the network.
- **Tests:** `cargo test` against fixture folders with snapshot tests; Vitest for the UI.
- **Package manager:** npm (already installed).

Exact crate choices are confirmed at scaffold time against current versions.

**Licence: Apache-2.0.** Permissive, includes a patent grant, and is OSI-approved (needed for free OSS code signing). A "non-commercial" licence clause would make the project not open source, so keep it non-commercial by practice, not by licence.

### 4.1 UI design: early-computing engineering terminal

> **Superseded.** This section records the look the project started with. The interface has since been redesigned; [design.md](design.md) describes the current one.

The app should feel like an engineering console from the DEC VT100 / IBM 5151 era, while behaving like a modern accessible app. Your brief was written for a physics-simulation app, so the physics-specific parts are mapped to their agentropy equivalents below.

**Visual style**

| Element | Rule |
|---|---|
| Background | Near-black `#0B0F0C`, never pure `#000` |
| Primary text | Phosphor green `#33FF66` (about 14:1 contrast on the background) |
| Accent / highlight | Amber `#FFB000` (about 10:1) |
| Third colour | Cyan, for a second data series and links |
| Errors and destructive actions | A reserved phosphor red, always with a text label. This is my addition: delete and error states need a colour the theme otherwise lacks. |
| Type | Monospace everywhere (IBM Plex Mono, then JetBrains Mono, then `ui-monospace`). IBM Plex Sans only for long explanatory prose. |
| Shapes | 1px borders, square corners, no gradients, no soft shadows |
| Panels | Box-drawing characters (`┌ ─ ┐ │ └ ┘`) for panel titles and dividers, marked decorative so screen readers skip them; real borders and real headings underneath |
| CRT effects | Faint scanline overlay and a soft glow on headings only, low intensity |

**Terminal touches**

- **Prompt header** that mirrors where you are: `> AGENTROPY.SCAN --tool=claude-code --kind=skills`, with a blinking block cursor.
- **Status line:** `[OK] SCAN COMPLETE  27 SKILLS  8 PROJECTS  600 MB`, with `[WARN]` and `[ERR]` variants.
- **Instrument readouts:** counts and disk sizes in fixed-width, aligned numerals.
- **Navigation as a terminal menu:** a `>` marker on the selected entry, and a key-hint bar at the bottom (`F5 RESCAN   / SEARCH   ^K COMMAND`).

**How the simulation rules map to agentropy**

| In your brief | In agentropy |
|---|---|
| Plots look like oscilloscope / plotter screens | The relationship graph and the stats charts: thin grid lines, glowing traces, monospace axis labels |
| Vector colours stay distinct, with a legend, never colour alone | In the graph, colour encodes scope (user = green, project = cyan, plugin = amber) with a legend; every node also carries a text tag (`[SKILL]`, `[MCP]`, `[HOOK]`) and a distinct shape |
| Equations recoloured but never blurred | Code, Markdown, JSON, diffs and transcripts are themed but sit outside the scanline and glow layers, so they stay perfectly sharp |

**Accessibility and UX**

- Text contrast meets WCAG AA everywhere and AAA for body text, in all three themes. An automated test checks every text/background token pair.
- `prefers-reduced-motion` turns off cursor blinking and glow pulsing. Content areas never flicker, for anyone. A settings switch also turns CRT effects off.
- Full keyboard operation with a visible focus indicator on every control.
- Semantic HTML: real headings, labels, buttons and tables.
- Status is never colour-only: the `[OK]` / `[WARN]` / `[ERR]` text carries it.
- The layout adapts from tablet-width windows upward; the sidebar collapses when narrow.
- **Theme switch:** GREEN (default), AMBER, and PAPER, a light mode for bright rooms and screen sharing. The choice is remembered.

Inspiration to look at, not copy: terminalcss.xyz, WebTUI, Amber Console, AnderShell 3000, the IBM Plex site.

---

## 5. Architecture and provider interface

```mermaid
flowchart TB
  subgraph APP["agentropy: one installed app (Tauri 2)"]
    UI["React UI in the system webview<br/>Inventory, Sessions, Map, Stats, Editor, Trash"]
    IPC["Typed commands and events (no HTTP server)"]
    subgraph CORE["Rust core library (no UI code)"]
      REG["Provider registry"]
      INV["Inventory and graph builder<br/>merges items by file path"]
      IDX[("Local cache: SQLite + full-text search<br/>rebuildable, never the source of truth")]
      SAFE["Change executor<br/>plan, diff, backup, atomic write, journal, undo"]
      WATCH["File watcher (debounced)"]
      PROC["Process probe"]
    end
    subgraph PROV["Providers: one folder per tool family"]
      P1["claude<br/>Claude Code + Claude desktop"]
      P2["gemini<br/>Antigravity App, CLI, IDE + Gemini CLI"]
      P3["codex"]
      P4["cursor (later)"]
    end
  end
  DISK[("Your files: ~/.claude, ~/.gemini, ~/.codex, ~/.agents, project folders")]
  UI <--> IPC
  IPC <--> REG
  REG --> P1 & P2 & P3 & P4
  P1 & P2 & P3 & P4 -->|read| DISK
  P1 & P2 & P3 & P4 -->|"change plan, no writes"| SAFE
  SAFE -->|the only writer| DISK
  DISK --> WATCH
  WATCH --> INV
  REG --> INV
  INV --> IDX
  PROC --> INV
```

**The provider interface**

```rust
/// One tool family = one provider. Providers never write to disk:
/// they describe a change, and the core's executor applies it.
pub trait Provider: Send + Sync {
    /// Id, display name, and the surfaces it covers (e.g. Antigravity App / CLI / IDE).
    fn info(&self) -> ProviderInfo;
    /// Which surfaces are installed, their versions and root folders.
    fn detect(&self, host: &Host) -> Detection;
    /// Per item kind: read / create / edit / delete = Yes | No(reason) | Experimental.
    fn capabilities(&self) -> Capabilities;
    /// Items, relations and diagnostics. Returns partial results instead of failing.
    fn scan(&self, host: &Host, req: &ScanRequest) -> Scan;
    /// Heavy content on demand: a file's text, one page of a transcript.
    fn read(&self, host: &Host, id: &EntityId, page: Page) -> Result<Body>;
    /// Turn a requested change into a list of file operations. Dry run by design.
    fn plan(&self, host: &Host, change: &Change) -> Result<ChangePlan>;
    /// Paths to watch and which item kinds each one invalidates.
    fn watch(&self, host: &Host) -> Vec<WatchPath>;
    /// Live sessions, if the tool exposes any signal.
    fn running(&self, host: &Host) -> Vec<RunningInstance> { Vec::new() }
    /// Scaffolds: "new skill", "new agent", "new command".
    fn templates(&self) -> Vec<Template> { Vec::new() }
}

pub enum Kind { Project, Session, Memory, Skill, Command, Agent, Hook, McpServer, Plugin, Setting }
pub enum Scope { Managed, User, Project, ProjectLocal, Plugin, Builtin }

pub struct Entity {
    pub id: EntityId,
    pub kind: Kind,
    pub scope: Scope,
    pub name: String,
    pub source: Source,              // file path + optional key or line range inside it
    pub project: Option<ProjectKey>, // normalised absolute path
    pub consumers: Vec<SurfaceId>,   // every tool that reads this item
    pub status: Status,              // Active | Disabled | Shadowed | Broken | Orphaned
    pub size_bytes: u64,
    pub modified: Option<Timestamp>,
    pub sensitive: bool,
    pub attrs: serde_json::Value,    // tool-specific extras, shown generically
}
pub struct Edge { pub from: EntityId, pub to: EntityId, pub rel: Relation } // Contains, Provides, Uses, Imports, Overrides
```

- **`Host`** wraps the home folder, environment variables, file reads, the process list and command execution. Tests swap in a fixture folder, so every provider is testable on any OS without the real tool installed.
- **Shared files** (`~/.agents/skills`, `AGENTS.md`, `~/.gemini/GEMINI.md`) are reported by several providers; the core merges them by path and unions `consumers`.
- **Projects** are matched across tools by normalised absolute path (case-insensitive on Windows, one slash style).

**Safe writes** (built in v0.2; the M0 executor refuses all writes)

1. Every change is a `ChangePlan`: a list of file operations. The UI shows it as a diff before anything happens. That is the dry run.
2. Before writing, the executor checks the file still matches what was read. If not, it stops and asks to reload.
3. The original is copied to a backup folder with a journal entry; undo replays the journal.
4. Writes are atomic (temp file in the same folder, then rename) and keep unknown keys, formatting, line endings and comments.
5. Deletes move to an app trash, restorable for 30 days. Permanent removal needs a typed confirmation.
6. If the tool is running on that project, or the file is one the tool rewrites, the user is warned or blocked. `~/.claude.json` is the strict case: it is written only when no `claude` process is alive, or the change goes through the vendor's own command (`claude mcp add-json`, `claude plugin enable`).
7. After a change, the UI says when it takes effect: immediately, after `/reload-plugins`, or after a restart.
8. Credential files are on a deny list: never shown, copied, indexed or backed up. Secret-looking values in MCP config are masked.
9. The app starts in read-only mode; editing is switched on in settings.

**File watching:** `notify` with a 300–500 ms debounce. Global roots (`~/.claude`, `~/.gemini`, `~/.codex`, `~/.agents`) are watched recursively; inside projects only the tool folders (`.claude/`, `.agents/`, `.gemini/`, `.codex/`) are watched, never the whole source tree. A change maps to a provider and item kinds, triggers a targeted rescan, and emits an event to the UI. A transcript's last line may be half-written and is parsed defensively.

**Packaging and CI**

- **CI on every pull request** (GitHub Actions; Windows, macOS, Ubuntu): `cargo fmt --check`, `cargo clippy`, `cargo test`, then `npm run lint`, `typecheck`, `test`, `build`. Path logic differs per OS, so the three-OS matrix matters.
- **Release on a `v*` tag:** `tauri-action` builds the NSIS `.exe` (per-user, no admin), `.dmg`, `.AppImage`, `.deb` and `.rpm`, and attaches them to a draft GitHub Release.
- **Channels, in order:** GitHub Releases first; then a Homebrew cask and a Scoop bucket (comparable Tauri apps such as skills-manager ship both); later AUR and winget. I found no Tauri app to confirm the winget workflow, so treat winget as planned, not proven.
- **Reference release workflows to copy from:** [skills-manager](https://github.com/xingkongliang/skills-manager/blob/HEAD/.github/workflows/release.yml), [HarnessKit](https://github.com/RealZST/HarnessKit/blob/HEAD/.github/workflows/release.yml).
- **Updates:** see open question 6.

---

## 6. Repository structure

```
agentropy/
├─ README.md  LICENSE  CONTRIBUTING.md  SECURITY.md  CHANGELOG.md
├─ package.json  vite.config.ts  tsconfig.json  index.html
├─ Cargo.toml                         workspace: crates/core + src-tauri
├─ src/                               React UI
│  ├─ app/                            shell, routes, layout
│  ├─ features/                       inventory, sessions, map, stats, editor, trash, settings
│  ├─ components/ui/                  shared UI pieces (panel, prompt header, status line, readout)
│  ├─ theme/                          tokens.css, green / amber / paper themes, crt.css, bundled fonts
│  └─ lib/bindings.ts                 TypeScript types generated from Rust
├─ crates/core/                       all logic; no Tauri imports
│  ├─ src/
│  │  ├─ model.rs                     Entity, Edge, Scope, Kind, Capabilities
│  │  ├─ provider.rs                  the Provider trait
│  │  ├─ host.rs                      home dir, env, files, processes (swappable in tests)
│  │  ├─ inventory.rs  graph.rs       merge, de-duplicate, build relations
│  │  ├─ safety/                      plan, executor, backup, trash, journal
│  │  ├─ index/                       SQLite cache and search
│  │  ├─ watch.rs  procs.rs
│  │  └─ providers/
│  │     ├─ claude/                   layout.rs, scan.rs, sessions.rs, plan.rs
│  │     ├─ gemini/                   Antigravity surfaces + Gemini CLI
│  │     └─ codex/
│  └─ tests/fixtures/<provider>/<case>/   fake home folders used by tests
├─ src-tauri/                         thin app shell
│  ├─ src/main.rs  lib.rs  commands.rs
│  ├─ capabilities/default.json       what the UI is allowed to call
│  └─ tauri.conf.json  icons/
├─ docs/                              study.md, storage-layouts.md, design.md, adding-a-provider.md
└─ .github/workflows/                 ci.yml, release.yml
```

It is one repository, one app and one installer. Inside, the Rust code is two crates: the core library and the app shell. That lets providers be tested without building the window, and the compiler enforces that core logic has no UI code.

---

## 7. Install experience (README)

```text
Windows   scoop bucket add agentropy https://github.com/<you>/scoop-agentropy
          scoop install agentropy
macOS     brew install --cask <you>/tap/agentropy
Linux     curl -fsSL https://raw.githubusercontent.com/<you>/agentropy/main/install.sh | sh
```

Or download the installer for your system from the Releases page. Then open agentropy from the Start menu or Applications. The first run only reads; nothing on your machine is changed.

Until the Scoop bucket and Homebrew tap exist (after the first release), the README shows the Releases download as the single install step. `winget install` replaces the two Scoop lines once that channel is proven.

---

## 8. Name

Checked on GitHub, npm, PyPI and crates.io on 2026-11-19. Domains and trademarks were not checked.

| Name | Result |
|---|---|
| **agentropy** (chosen) | Free on npm, PyPI and crates.io. Four tiny GitHub repos (2 stars at most). An empty GitHub organisation holds the handle, which does not affect a repo under your account. |
| ectropic | Free everywhere, zero GitHub repos. Fallback. |
| agentidy | Free everywhere, zero GitHub repos. Fallback. |
| entropy | Taken: [EwenQuim/entropy](https://github.com/EwenQuim/entropy), 737 stars. |
| orrery, agentdeck, agent-atlas, agentarium, switchyard, toolshed, hangar | Taken, several by direct competitors. |

---

## 9. Open questions for you

None of these block the scaffold; each has a default I will use unless you say otherwise.

1. **Licence.** Default: Apache-2.0. Alternatives: MIT (simpler) or GPL-3.0 (forks must stay open).
2. **GitHub.** Which account, and public from day one or after v0.1? Default: local git only; I will not create or push a remote until you ask.
3. **Legacy Gemini CLI.** Consumer access ended in June 2026. Default: read-only support for its old sessions and extensions, with the effort going into Antigravity.
4. **Search index.** Searching sessions needs a local database containing conversation text. Default: on, with a switch to turn it off and a purge button.
5. **Deletes.** Default: the app's own trash with undo. Alternative: the OS recycle bin.
6. **Updates.** A "check for updates" call to GitHub Releases would be the app's only network request. Default: off, with a manual button.
7. **Code signing.** Default: ship unsigned at first with clear install notes, and apply to SignPath Foundation. The options:
   - Windows, free: SignPath Foundation (OSS only, approval at their discretion), or the Microsoft Store (free for individuals; Store installs show no SmartScreen warning).
   - Windows, paid: Azure Artifact Signing at $9.99 a month, but individuals qualify only in the US and Canada.
   - macOS: Apple Developer Program, $99 a year; there is no waiver for individuals.
8. **Languages.** Default: English only, with the UI text structured for later translation.
9. **Vendor commands.** Use official read commands where they exist (`claude plugin list --json`, `claude agents --json`, `codex app-server`)? They are more stable than parsing files, but the app would launch the vendor tool. Default: yes for reads, once tested for side effects.

---

## Sources

**Claude Code and desktop:** [Settings](https://code.claude.com/docs/en/settings) · [.claude directory](https://code.claude.com/docs/en/claude-directory) · [Sessions](https://code.claude.com/docs/en/sessions) · [Memory](https://code.claude.com/docs/en/memory) · [Skills](https://code.claude.com/docs/en/skills) · [Sub-agents](https://code.claude.com/docs/en/sub-agents) · [Hooks](https://code.claude.com/docs/en/hooks) · [MCP](https://code.claude.com/docs/en/mcp) · [Plugin CLI](https://code.claude.com/docs/en/plugins/cli-reference) · [Agent view](https://code.claude.com/docs/en/agent-view) · [Debug your config](https://code.claude.com/docs/en/debug-your-config) · [Desktop](https://code.claude.com/docs/en/desktop) · [Desktop data storage](https://claude.com/docs/third-party/claude-desktop/data-storage)

**Gemini CLI and Antigravity:** [Gemini CLI → Antigravity CLI announcement](https://developers.googleblog.com/en/an-important-update-transitioning-gemini-cli-to-antigravity-cli/) · [Gemini CLI configuration](https://geminicli.com/docs/reference/configuration/) · [Gemini CLI sessions](https://geminicli.com/docs/cli/session-management/) · [Antigravity skills](https://antigravity.google/docs/skills) · [rules](https://antigravity.google/docs/rules) · [MCP](https://antigravity.google/docs/mcp) · [hooks](https://antigravity.google/docs/hooks) · [plugins](https://antigravity.google/docs/plugins) · [Gemini CLI migration](https://antigravity.google/docs/cli/gcli-migration) · [customization discovery](https://antigravity.google/docs/customization-discovery/)

**Codex:** [Config reference](https://learn.chatgpt.com/docs/config-file/config-reference) · [AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md) · [App server](https://learn.chatgpt.com/docs/app-server) · [Hooks](https://learn.chatgpt.com/docs/hooks) · [Skills](https://learn.chatgpt.com/docs/build-skills)

**Stack and signing:** [Tauri on crates.io](https://crates.io/api/v1/crates/tauri) · [Tauri Windows installer docs](https://v2.tauri.app/distribute/windows-installer/) · [Tauri Linux graphics issues](https://v2.tauri.app/develop/debug/linux-graphics/) · [Tauri vs Electron sizes](https://hackernoon.com/six-months-with-tauri-the-benefits-and-the-bill) · [Wails v3.0.0 release](https://github.com/wailsapp/wails/releases/tag/v3.0.0) · [SignPath Foundation terms](https://signpath.org/terms) · [Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) · [Microsoft Store free registration](https://blogs.windows.com/windowsdeveloper/2025/09/10/free-developer-registration-for-individual-developers-on-microsoft-store/) · [SmartScreen reputation](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) · [Apple fee waivers](https://developer.apple.com/help/account/membership/fee-waivers)
