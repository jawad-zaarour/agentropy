# agentropy

**A desktop control panel for the AI coding assistants on your machine.** See everything Claude Code, Codex and Antigravity keep on disk, understand how it fits together, copy it from one tool to another, and add, edit, tidy and remove it safely.

![A short tour: the overview, the map opened to one project's skills, a skill deleted after its plan is shown, and the delete undone](docs/demo.gif)

*The recording and the screenshots show built-in sample data, not a real machine.*

[![CI](https://github.com/jawad-zaarour/agentropy/actions/workflows/ci.yml/badge.svg)](https://github.com/jawad-zaarour/agentropy/actions/workflows/ci.yml)

[Apache-2.0](LICENSE) · Windows, macOS and Linux · works offline · read-only until you say otherwise

**[Download](https://github.com/jawad-zaarour/agentropy/releases/latest)** · [Install](#install) · [Quick tour](#a-quick-tour) · [Guide](docs/guide.md) · [Safety](#how-it-keeps-you-safe) · [Questions](#questions) · [Contributing](CONTRIBUTING.md)

## Why

Claude Code spreads its configuration over many places: `~/.claude`, `~/.claude.json`, a `.claude` folder in every project, plugins, and a transcript folder per project. After a few months it is hard to answer simple questions:

- Which skills, subagents, hooks and MCP servers do I have, and which projects see them?
- Which of them are actually used?
- Why is this skill in four projects, and are the copies still the same?
- What is taking 10 GB?
- How do I remove a project's records without breaking something?

agentropy reads all of it, shows it in one window, and lets you change it with a preview of every change and a 30-day trash.

> **Status.** agentropy supports **Claude Code** and the **Claude desktop app**, **Codex** and **Antigravity**. It shows the ones that are installed. This is an early version: please [report](CONTRIBUTING.md#reporting-a-format-problem) what it gets wrong.

## What you can do with it

| | |
|---|---|
| **See everything** | Projects, sessions, skills, subagents, commands, hooks, MCP servers, memory and rules (`CLAUDE.md`, `.claude/rules`), plugins and settings files, each with its scope: Global, Project, Local or Plugin. |
| **Understand it** | An overview of what needs attention, what is used most, when you worked on what, and where the disk space goes. A map from this machine to its projects, to their sessions, to what each session used. Which copy wins when a name exists twice. The conversation of any session, and where the time of each answer went. |
| **Manage it** | Create, edit, copy and remove skills, subagents, hooks, MCP servers and rules, for every project (Global) or for one. Start from a list, from a project, or from a place on the map. |
| **Pick up where you left off** | Open any session of Claude Code, Codex or `agy` again in a terminal, in its folder, with the tool's own resume command, on Windows, macOS or Linux. A session open somewhere else is marked **Open now** and is not opened twice. |
| **Work across tools** | One switch narrows every screen to one tool, or shows them all. Copy a skill, a subagent, a command, a hook, a memory file or an MCP server from one tool to another: the tool it goes to gets it in its own place and its own form. |
| **Discover more** | Browse and search community skills, subagents and hooks, and the plugins Claude Code offers. Read them in full, see where each is installed already, and install them where you want them. |
| **Tidy up** | Find skills duplicated across projects and fold them into one Global copy. Remove old sessions, several at a time, and the records of projects that no longer exist. Switch a plugin off without uninstalling it. |
| **Stay safe** | Read-only at every start. Every change shows its plan first. Everything removed or replaced is kept in a trash for 30 days, and a change can be undone from its report. Secrets are masked and credential files are never opened. |

## Install

Download the file for your system from the **[latest release](https://github.com/jawad-zaarour/agentropy/releases/latest)**:

| System | File |
|---|---|
| Windows | the one ending in `-setup.exe` (or the `.msi`) |
| macOS, Apple silicon and Intel | the `.dmg` |
| Ubuntu, Debian | the `.deb` |
| Fedora, openSUSE | the `.rpm` |
| Other Linux | the `.AppImage` (make it executable first: `chmod +x`) |

The installers are **not signed yet**, so your system warns you the first time:

- **Windows:** choose **More info**, then **Run anyway**. Where Smart App Control is on, Windows 11 blocks unsigned apps and does not offer this: build from source instead.
- **macOS:** open it once, close the warning, then go to **System Settings > Privacy & Security** and choose **Open Anyway**.

Each release lists the SHA-256 of every file in `SHA256SUMS.txt`, so you can check your download.

### Build from source

You need:

- [Node.js](https://nodejs.org) 22 or newer
- [Rust](https://rustup.rs) (stable)
- the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system. On Windows 11 that is the Microsoft C++ Build Tools; WebView2 is already there. On macOS it is the Xcode command line tools. On Linux it is `webkit2gtk` and a few build packages.

Then:

```sh
git clone https://github.com/jawad-zaarour/agentropy.git
cd agentropy
npm install
npm run tauri build
```

The installer is written to `target/release/bundle/` (an `.msi` and a setup `.exe` on Windows, a `.dmg` on macOS, a `.deb`, an `.rpm` and an AppImage on Linux). Run it like any other installer. The first build compiles the Rust core and takes a few minutes; later builds are quick.

To run it without installing:

```sh
npm run tauri dev
```

### Try it without Rust

To look around before you install a toolchain, the interface runs in a browser with sample data:

```sh
npm install
npm run dev        # then open http://localhost:1420
```

Nothing is read from your machine in this mode, and nothing is written.

### See what it would find, without the app

```sh
cargo run -p agentropy-core --example scan_summary
```

This prints counts and sizes only, never file contents.

## A quick tour

![The overview: what is on this machine, what needs attention, and where the disk space goes](docs/screenshots/overview-light.png)

**The map** opens step by step: this machine, its projects, their sessions, and the skills and MCP servers each session used. Add, copy or remove things right there.

![The map: a project opened to its skills](docs/screenshots/map-light.png)

**Lists** show every skill, hook, MCP server and so on, grouped by project, with where each one lives, how often it was used, and a preview.

![The skills list, grouped by project, with a Markdown preview](docs/screenshots/skills-light.png)

**Discover** is a catalog of community skills, subagents, hooks and plugins. Read an entry in full before you install it.

![The community catalog: popular skills, a preview, and the install controls](docs/screenshots/discover-light.png)

There is also a session reader with a timeline, a finder for duplicate skills, a trash with undo, and a dark theme. The **[guide](docs/guide.md)** covers every screen and the [keyboard shortcuts](docs/guide.md#keyboard).

## How it keeps you safe

- **Read-only at every start.** Scanning and viewing never write and never run a program. Editing is a switch in the top bar, and it is off again the next time you open the app.
- **Every change shows its plan first.** Creating, installing, copying, editing a server, folding duplicates and deleting each open a dialog that lists what will happen, the files involved and any command that will run. Nothing changes until you confirm.
- **A 30-day trash.** What is removed or replaced is kept, with a restore that never overwrites: at most it moves what is in the way into the trash, when you ask for that. The trash lives in agentropy's own data folder: `%LOCALAPPDATA%\agentropy` on Windows, `~/Library/Application Support/agentropy` on macOS, `~/.local/share/agentropy` on Linux.
- **Secrets stay in the core.** JSON is shown with secret values masked, in the content pane, in dialogs and in plans. Credential files (`.credentials.json`, OAuth caches, key files) are never opened. Editing or copying an MCP server keeps its existing secrets on disk without showing them, including a key among its arguments and credentials in its address.
- **It notices what changed behind its back.** Every few seconds the app checks whether the files it lists were changed by something else, and scans again. A plan made from a list that is out of date is refused rather than applied to the wrong thing.
- **It refuses when a change is unsafe.** An open or just-written session, anything a plugin provides, managed or built-in items and symlinks are refused, with the reason.
- **Only the tools' own paths.** Changes are confined to what belongs to the tool they are for: `~/.claude`, `~/.codex`, `~/.gemini`, `~/.agents/skills`, and inside a project only the tools' own folders and files (`.claude`, `.codex`, `.agents`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `GEMINI.md`, `.mcp.json`). A copy from one tool to another may touch what belongs to those two, and nothing else. Your source code is never touched.
- **Claude Code does its own removals.** A project's records are removed by `claude purge` and an MCP server by `claude mcp remove`, after agentropy has kept a copy, and `~/.claude.json` is changed only through the `claude` command. The other tools document their configuration files, so agentropy changes one entry of the file and keeps the file as it was in the trash; a session of theirs is moved to the trash whole.

### What goes over the network

Nothing, unless you open **Discover**. Scanning, viewing and every change work offline, and there is no telemetry.

Discover asks the Rust core (not the window, which has no network access) to make read-only HTTPS requests to four places: `skills.sh`, `www.aitmpl.com`, `api.github.com` and `raw.githubusercontent.com`. No credentials and nothing about your machine are sent; a request carries only the words you searched for and the entry you opened. The list of plugins is not fetched by agentropy at all: it asks Claude Code (`claude plugin list`), which fetches it the way it does for its own `/plugin` screen. See [SECURITY.md](SECURITY.md) for the full list of guarantees and what they do not cover.

## What it does not do

- It does not show Claude desktop chat history. That is kept with your account, not in local files.
- It does not search inside conversations yet. A session's text can be read, one session at a time.
- It does not switch single skills or MCP servers off. Claude Code has settings for both, but its documentation does not pin down their exact form, and a switch that says "off" while Claude Code still loads the item would be worse than none. Plugins can be switched.
- It does not install or remove the plugins and extensions of Codex or Antigravity. It lists them.
- It does not list Gemini CLI, which Google moved into Antigravity. What Antigravity reads in `~/.gemini` is listed under Antigravity.
- It does not tell you which project a session of Antigravity belongs to when the tool's own files do not say. Such a session is listed without a project.
- It does not manage Cursor or other tools yet. A tool is added by describing where it keeps things; see [docs/adding-a-provider.md](docs/adding-a-provider.md).
- It does not replace `claude` itself. It reads and edits the files Claude Code uses; Claude Code picks changes up the next time a session starts.

## Questions

**Will it change anything when I just open it?** No. It reads, and the editing switch is off. Even with editing on, nothing happens until you confirm a plan.

**I removed something by mistake.** Open **Trash** and choose **Restore**. Copies are kept for 30 days.

**Does a new skill work straight away?** Claude Code loads skills, subagents, hooks and MCP servers when a session starts. Start a new session (or restart the open one) to pick up a change.

**Why does a skill say "no recorded use"?** Use is read from marks in session transcripts, which only newer versions of Claude Code write. It is a hint for tidying up, not proof.

**Where do Global and Project differ?** Global items live in `~/.claude` and apply in every project. Project items live in the project's own `.claude` folder and travel with the repository. Local items apply to one project and stay on your machine.

**The scan misread something.** The overview's **Needs attention** card says what could not be read. Please [report it](CONTRIBUTING.md#reporting-a-format-problem) with the shape of the file, never its content.

## How it is built

One installed app and no local server. The Rust core runs inside the app and talks to the window over Tauri's built-in channel.

```text
src/                 the interface: React and TypeScript
  app/               the shell: sidebar, top bar, routing, and what screens can ask for
  components/ui/     buttons, dialogs, menus and the other shared pieces
  features/          one folder per screen or flow: overview, projects, inventory, map,
                     discover, create, changes, duplicates, trash, editors
  lib/               the bridge to the core, formatting, and the table of item kinds
  theme/             the colour tokens of both themes, and their contrast test
crates/core/         all logic: model, provider interface, providers, safety. No UI code.
src-tauri/           the thin desktop shell (Tauri 2)
docs/                design, storage layouts, the study behind the project, the provider guide
```

Each tool family is one **provider**: a self-contained module that detects the tool, reads its data, and describes (never performs) changes. A single executor in the core carries changes out, and it starts read-only. Providers reach the machine through a `Host`, so they are tested against fixture folders on every operating system without the real tool installed.

- [docs/guide.md](docs/guide.md): every screen in detail, and the keyboard shortcuts.
- [docs/design.md](docs/design.md): the look, the components and the accessibility rules of the interface.
- [docs/adding-a-provider.md](docs/adding-a-provider.md): how to teach agentropy about another tool.
- [docs/storage-layouts.md](docs/storage-layouts.md): where Claude Code, Claude desktop, Antigravity and Codex keep their data, and what Gemini CLI left behind, with sources.
- [docs/study.md](docs/study.md): the product, competitive and technical study behind the project.

## Development

```sh
npm run tauri dev          # the app, with hot reload of the interface
npm run dev                # the interface alone in a browser, with sample data

cargo test --workspace     # core unit and fixture tests; also regenerates src/lib/bindings
cargo clippy --all-targets -- -D warnings
npm run typecheck && npm run lint && npm test
```

The TypeScript types in `src/lib/bindings` are generated from the Rust model by `cargo test`. See [CONTRIBUTING.md](CONTRIBUTING.md) for the rules of the codebase.

## Roadmap

| | |
|---|---|
| **Done** | Scan of Claude Code and Claude desktop, Codex and Antigravity; a switch between tools, and copying between them; lists, map and overview; create, edit, copy and remove with plans, a trash and undo; several items at once; duplicate skills; which copy wins; a session reader; resuming a session in a terminal; activity over time; the community catalog; light and dark themes. |
| **Next** | Search inside session transcripts; what each item costs in context; switches for skills and MCP servers; signed installers. |
| **Later** | More tools; removing the sessions of the tools that keep an index of them; duplicates across tools. |

## Licence

[Apache-2.0](LICENSE). agentropy is an independent project and is not affiliated with Anthropic, Google or OpenAI. The marks of Claude, Codex and Antigravity are trademarks of their owners, used only to name the tools.
