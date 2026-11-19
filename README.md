# agentropy

A desktop control panel for the AI coding assistants on your machine: see everything they keep on disk, understand how it fits together, and (soon) change it safely.

![agentropy overview, GREEN theme](docs/screenshots/overview-green.png)

*Screenshots show built-in sample data, not a real machine.*

> **Status: early (milestone M0).** agentropy supports **Claude Code** and the **Claude desktop app**. It is **read-only until you switch editing on**, and the changes it can make so far are deleting a session and deleting Claude Code's records of a project. More editing, more tools and installers are on the [roadmap](#roadmap). There are no published releases yet; for now you [build from source](#build-from-source).

## What it does today

- **Finds your tools.** Detects Claude Code and the Claude desktop app, including the Windows Store build whose data folder the vendor docs do not mention.
- **Lists everything**, by kind and by scope (user, project, local, plugin):
  projects, sessions, memory files (`CLAUDE.md`, rules, auto memory), skills, commands, subagents, hooks, MCP servers, plugins and settings files.
- **Groups each list by project.** Sessions, memory, skills, hooks and MCP servers are listed under the project they belong to, with what applies in every project first and what plugins provide last. A group can be closed, and the grouping can be switched off to sort across everything.
- **Gets projects right.** Claude Code's transcript folder names cannot be decoded back into paths (`C:\a\b-c` and `C:\a\b\c` share one folder), so agentropy reads the real path from inside each transcript and merges the three places Claude Code records projects.
- **Draws a map.** See how it all hangs together: this machine, its projects, each project's sessions, memory and skills, and what each session used. See below.
- **Shows disk usage** per tool and folder, largest first, including data the vendors' own cleanup commands ignore.
- **Shows content safely.** Markdown is shown as written. JSON is re-serialised with secrets masked. Credential files are never opened.
- **Reports what it did not understand**, instead of failing: unknown transcript record types, corrupt lines, plugins whose folder is missing.
- **Deletes safely:** sessions, a project's records, your skills and memory files, and MCP servers. See below.

![Skills list with detail, AMBER theme](docs/screenshots/skills-amber.png)

## The map

![The map: a project, one of its sessions, and what that session used](docs/screenshots/map-green.png)

The MAP screen is a diagram you open step by step, from left to right:

- **This machine** has three branches: what applies in **every project** (your user folder), your **plugins**, and your **projects**.
- **A project** holds its sessions, memory files, skills, commands, subagents, hooks, MCP servers and settings.
- **A session** shows the skills, MCP servers, subagents and plugins it used, with a count. Each is a link (a dashed box) to the real item.
- **A link can be followed the other way.** Open a skill to see every session that used it, the plugin that provides it, and the project it lives in.

Select any item and press `F` to put it at the centre. SHOW IN LIST jumps to the item on its list screen, and every list has SHOW IN MAP. The map works with the keyboard alone (arrow keys, Enter) and with a screen reader.

What a session used is read from marks Claude Code leaves in its transcripts. Those marks are not documented, older sessions do not have them, and they do not cover commands, hooks or memory files. Things with no file on this machine, such as a claude.ai connector or a built-in subagent, are shown dotted.

## Deleting

Right-click a row, press `Del`, or use the button in the detail pane. Five kinds of item can be deleted so far.

**A session.** The conversation and everything that belongs to it (subagent transcripts, saved tool output, checkpoint snapshots) are moved to agentropy's trash.

![Session delete dialog](docs/screenshots/session-delete-green.png)

**A project's records.** What Claude Code keeps about the project is removed: its sessions, notes, prompt history and its entry in the project list. Claude Code does this removal itself (agentropy runs its `claude purge`), after agentropy has put a copy of the sessions and notes in the trash.

![Project delete dialog](docs/screenshots/delete-green.png)

**A skill or a memory file.** The skill's folder, or the memory file (`CLAUDE.md`, a rule, an auto-memory note), is moved to the trash. Claude Code has no command for these; they are plain files.

**An MCP server.** Claude Code removes it with its own `claude mcp remove`. Before that, agentropy keeps the server's definition in the trash, because a definition often holds a token that exists nowhere else. Restoring asks Claude Code to add it again (`claude mcp add-json`).

![Removing an MCP server](docs/screenshots/mcp-remove-green.png)

What they have in common:

- **You see the plan first.** The dialog lists what will happen and which files are involved. Opening it changes nothing.
- **Nothing is destroyed straight away.** Copies stay in agentropy's trash for 30 days, where you can restore them (never overwriting anything) or remove them for good.
- **It refuses when unsafe.** A session that is open in Claude Code, or that was written to in the last two minutes, cannot be deleted. Neither can a project with an open session.
- **It says no, with the reason, to what is not yours to remove:** a skill or server that a plugin provides, a skill synced from your claude.ai account (it would come back), a server of the Claude desktop app, a link to a folder elsewhere, and `AGENTS.md`, which other tools read too.
- **It stays inside what belongs to Claude Code.** That is its own data folder, and inside a project only the `.claude` folder, `CLAUDE.md` and `CLAUDE.local.md`. A plan that reaches anywhere else is rejected. Your code is never touched.
- **Editing is off at every start.** Click `[READ-ONLY]` in the top bar to switch it on.

Things to know:

- A deleted session cannot be resumed or rewound until you restore it. The prompts you typed in it stay in Claude Code's prompt recall.
- A project's list entry, prompt history and project-only MCP servers are not kept in the trash.
- Claude Code stores transcripts under a folder name that two different projects can share (`C:a-c` and `C:ac`), and its purge removes the whole folder. agentropy names the other project and asks you to type a confirmation.
- A project's own skills and `CLAUDE.md` live in the project folder. If the project is in git, deleting one shows up there as a change. The dialog says so.
- A removed MCP server stays connected in Claude Code sessions that are already open, until they are restarted.
- An MCP server set up only for a project whose folder is gone cannot be removed on its own: Claude Code only removes it from inside that folder. Deleting the project's records removes it.
- The kept copy of an MCP server includes its secrets. It stays in agentropy's data folder on this machine and is removed after 30 days.
- Deleting a project's records or an MCP server needs the `claude` command-line tool. The other deletes do not.
- Commands, subagents, hooks, plugins and settings cannot be deleted yet.

## What it will not do

- **It changes nothing unless you switch editing on**, and then only after you confirm each action. Scanning and viewing never write and never run a program.
- **It does not edit Claude Code's files.** It moves files into its trash (a session, a skill, a memory file), and it asks Claude Code to remove a project's records or an MCP server. It never rewrites a file.
- **It does not talk to the network.** The app has no HTTP, shell or file-system plugins; the UI can call a fixed set of commands and passes ids, never paths. Fonts are bundled.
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

On Windows, version 0.1.0 builds to a 2.7 MB setup `.exe` and a 3.7 MB `.msi`. Both are unsigned, so Windows will warn before running them.

To try the UI without the desktop shell, `npm run dev` opens it in a browser with sample data.

To check what agentropy finds on your machine without any UI (counts and sizes only, never file contents):

```sh
cargo run -p agentropy-core --example scan_summary
```

### Planned install commands

These will work once the first release is published. They do not work yet.

```text
Windows   scoop bucket add agentropy https://github.com/<owner>/scoop-agentropy
          scoop install agentropy
macOS     brew install --cask <owner>/tap/agentropy
Linux     curl -fsSL https://raw.githubusercontent.com/<owner>/agentropy/main/install.sh | sh
```

## The look

agentropy is styled as an engineering terminal from the early days of computing, built to current accessibility standards. See [docs/design.md](docs/design.md).

- Three themes: **GREEN** phosphor, **AMBER**, and **PAPER** (a light mode for bright rooms and screen sharing).
- Body text meets WCAG AAA and all other text AA, in every theme; a test checks each colour pair.
- Everything works from the keyboard, with a visible focus ring on every control: `F5` rescan, `/` filter, `↑` `↓` move, `Esc` clear, `Del` delete, `Shift+F10` row menu.
- Scanlines and glow are confined to the frame and can be switched off. Content is never blurred, and nothing blinks if your system asks for reduced motion.
- Kind, scope and status are always written out (`[SKILL]`, `[PROJECT]`, `[BROKEN]`); colour only reinforces them.

![Overview, PAPER theme](docs/screenshots/overview-paper.png)

## How it is built

One installed app, no local server. The Rust core runs inside the app and talks to the UI over Tauri's built-in channel.

```text
src/                 React + TypeScript UI
crates/core/         all logic: model, provider interface, providers, safety. No UI code.
src-tauri/           thin desktop shell (Tauri 2)
docs/                study, storage layouts, design brief, provider guide
```

Each tool family is one **provider**: a self-contained module that detects the tool, reads its data, and describes (never performs) changes. A single executor in the core carries changes out, and it starts read-only. Providers reach the machine through a `Host`, so they are tested against fixture folders on every operating system without the real tool installed. To add a tool, see [docs/adding-a-provider.md](docs/adding-a-provider.md).

Background reading:

- [docs/study.md](docs/study.md): the product, competitive and technical study behind the project.
- [docs/storage-layouts.md](docs/storage-layouts.md): where Claude Code, Claude desktop, Gemini CLI, Antigravity and Codex keep their data, with sources.

## Roadmap

| Release | Theme | Contents |
|---|---|---|
| M0 (done) | Scaffold | Provider interface, Claude scan, terminal UI, tests, CI; deleting sessions, project records, skills, memory files and MCP servers, with a trash; the map; lists grouped by project |
| v0.1 | See | Session reader and search, activity stats, live refresh, Antigravity/Gemini configuration (read-only), installers |
| v0.2 | Manage | Create and edit, and delete for the remaining kinds (commands, subagents, hooks, plugins), with preview, backup and undo |
| v0.3 | Understand | More on the map (memory imports, overrides), "why does this apply here" view, health checks, disk cleanup planner |
| v0.4 | More tools | Antigravity sessions, Codex |
| v0.5 | Live and cross-tool | Running instances, copy a skill or MCP server between tools |
| v1.0 | Trust | Signed builds, package managers, Cursor |

## Development

```sh
cargo test                 # core unit tests and fixture tests; also regenerates src/lib/bindings
cargo clippy --all-targets -- -D warnings
npm run typecheck && npm run lint && npm test
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[Apache-2.0](LICENSE). agentropy is an independent project and is not affiliated with Anthropic, Google or OpenAI.
