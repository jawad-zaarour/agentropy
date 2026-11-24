# agentropy

**A desktop control panel for the AI coding assistants on your machine.** See everything Claude Code, Codex and Antigravity keep on disk, understand how it fits together, copy it from one tool to another, and add, edit, tidy and remove it safely.

![The agentropy overview: what is on this machine, what needs attention, and where the disk space goes](docs/screenshots/overview-light.png)

*Screenshots show built-in sample data, not a real machine.*

[Apache-2.0](LICENSE) · Windows, macOS and Linux · works offline · read-only until you say otherwise

## Why

Claude Code spreads its configuration over many places: `~/.claude`, `~/.claude.json`, a `.claude` folder in every project, plugins, and a transcript folder per project. After a few months it is hard to answer simple questions:

- Which skills, subagents, hooks and MCP servers do I have, and which projects see them?
- Which of them are actually used?
- Why is this skill in four projects, and are the copies still the same?
- What is taking 10 GB?
- How do I remove a project's records without breaking something?

agentropy reads all of it, shows it in one window, and lets you change it with a preview of every change and a 30-day trash.

> **Status.** agentropy supports **Claude Code** and the **Claude desktop app**, **Codex** and **Antigravity**. It shows the ones that are installed and says nothing of the others. There are no published installers yet: for now you [build it from source](#install), which takes two commands.

## What you can do with it

| | |
|---|---|
| **See everything** | Projects, sessions, skills, subagents, commands, hooks, MCP servers, memory and rules (`CLAUDE.md`, `.claude/rules`), plugins and settings files, each with its scope: Global, Project, Local or Plugin. |
| **Understand it** | An overview of what needs attention, what is used most, when you worked on what, and where the disk space goes. A map from this machine to its projects, to their sessions, to what each session used. Which copy wins when a name exists twice. The conversation of any session, and where the time of each answer went. |
| **Manage it** | Create, edit, copy and remove skills, subagents, hooks, MCP servers and rules, for every project (Global) or for one. Start from a list, from a project, or from a place on the map. |
| **Work across tools** | One switch narrows every screen to one tool, or shows them all. Copy a skill, a subagent, a command, a hook, a memory file or an MCP server from one tool to another: the tool it goes to gets it in its own place and its own form. |
| **Discover more** | Browse and search community skills, subagents and hooks, and the plugins Claude Code offers. Read them in full, see where each is installed already, and install them where you want them. |
| **Tidy up** | Find skills duplicated across projects and fold them into one Global copy. Remove old sessions, several at a time, and the records of projects that no longer exist. Switch a plugin off without uninstalling it. |
| **Stay safe** | Read-only at every start. Every change shows its plan first. Everything removed or replaced is kept in a trash for 30 days, and a change can be undone from its report. Secrets are masked and credential files are never opened. |

## Install

### Build from source

You need:

- [Node.js](https://nodejs.org) 22 or newer
- [Rust](https://rustup.rs) (stable)
- the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system. On Windows 11 that is the Microsoft C++ Build Tools; WebView2 is already there. On macOS it is the Xcode command line tools. On Linux it is `webkit2gtk` and a few build packages.

Then:

```sh
git clone <repository-url>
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

## A tour

### Overview

What is on this machine in one glance: how many of each kind of item there are and in which scope, what needs attention (duplicated skills, items that are never used because another of the same name comes first, projects whose folder is gone, files that could not be read), which skills and MCP servers your sessions use most, a calendar of your sessions over the last 26 weeks, and which folders and which projects take the disk space. The counts are links: each opens its list already narrowed to what it counted.

### Projects

![Projects as cards, with the detail of one project](docs/screenshots/projects-light.png)

Every folder where you have used one of the tools, as a card: its sessions, its size, when it was last used, and what it holds of its own. Select one to open its skills, hooks or sessions, to add something to it, or to delete the records a tool keeps of it. With the screens narrowed to one tool that is this tool's records and no other's; with every tool shown, the records of each tool that keeps some, each named in the plan. Double-click a card (or press Enter on the selected one) to go straight to its sessions.

agentropy reads the real path from inside each transcript, because Claude Code's transcript folder names cannot be decoded back into paths (`C:\a\b-c` and `C:\a\b\c` share one folder).

### Lists

![The skills list, grouped by project, with a Markdown preview](docs/screenshots/skills-light.png)

One list per kind, grouped by the project each item belongs to: Global first, then each project, then each plugin. Filter by text or by scope, sort by name, size, date or use, and narrow to what has no recorded use, what needs attention, what is overridden, or sessions older than 30 days. The detail pane shows where the item lives, how often your sessions used it, and its content.

Tick several rows to delete them together: one plan to read, one trash entry that puts all of them back. What cannot be removed is left out, with the reason.

When the same name exists in several places, Claude Code uses one copy and ignores the other. Which one depends on the kind: your personal skill comes before a project's; a project's subagent before yours; a local MCP server before the project's, the project's before yours. agentropy marks the copy that is never used and tells you which one is used instead.

Select a session to open its conversation, the newest prompt first. It has two views:

- **Timeline** is a trace of the session. Every prompt is a row with how long the work on it took and a bar that shows what the time went to: thinking, writing, or a tool running. Open a prompt to see each step on a ruler that runs from the prompt to the end of the answer, left to right. A tool's row shows Claude writing the call and then the tool running. Point at a row for its numbers; open it for the details: the command or query, what came back, the tokens of that response, and whether it failed.
- **Messages** is the conversation to read: each prompt, the steps that followed (folded into one line when there are many) and the answer.

Both can show only your prompts, can be searched, and can be turned to oldest first. One button gives the conversation the whole width of the window. Older parts load a page at a time or all at once, so a transcript of any size opens at once.

The times are the ones Claude Code writes into the transcript: when each record was written, when a tool's result came back, and how long it says a turn took. A tool's time includes any wait for your approval. What a background task reports back is shown as a notice, not as a prompt of yours. Claude Code's transcript format is internal and changes between versions, so this view is marked experimental.

Markdown items (skills, subagents, commands, rules, `CLAUDE.md`) open in a preview with their frontmatter as a table, and in an editor that saves with `Ctrl+S`. A save keeps the previous version in the trash and refuses if the file changed on disk meanwhile. Text you have not saved stays with its item while you look at something else, and the item is marked in the list.

### The map

![The map: a project opened to its skills](docs/screenshots/map-light.png)

A diagram you open step by step, left to right:

- **This machine** branches into **Global** (your `~/.claude`), **Plugins**, and **Projects**.
- **A project** holds its sessions, memory and rules, skills, subagents, hooks, MCP servers and settings, and an **Inherited** branch with the Global and plugin items that apply there too.
- **A session** shows the skills, MCP servers, subagents and plugins it used, each as a link to the real item.
- **A link works both ways.** Open a skill to see every session that used it.

The map is also a place to work. The **+** on Global, on a project or on one of its groups adds something right there: a new skill, subagent, hook, MCP server or rule, or one from the catalog. Right-click any box to edit, copy or remove it. What you add appears on the map, selected, as soon as it is written.

What a session used is read from marks Claude Code leaves in its transcripts. They are not documented, older sessions do not have them, and they do not cover commands, hooks or memory files. So "no recorded use" does not mean "never used".

### Several tools

agentropy looks for three tools and shows the ones it finds: **Claude** (Claude Code and the desktop app), **Codex** and **Antigravity**. Gemini CLI is not one of them: Google moved it into Antigravity, which reads the same `~/.gemini` folder, so what was Gemini CLI's alone (`settings.json`, `tmp`) is not listed. With more than one installed, a switch at the top of the sidebar chooses whose things the screens show: every tool's, or one tool's. With every tool shown, each row carries the marks of the tools that read it, and typing a tool's name in a filter finds what it reads.

Tools share more than it seems. A skill in a project's `.agents/skills` is read by Codex and by Antigravity; `AGENTS.md` in a project by Codex, Antigravity and, when there is no `CLAUDE.md`, Claude Code. Such an item is listed once, with every tool that reads it, and a project is one project however many tools have worked in it.

**Copy to…** on any item offers the other tools as well as the other places. What is copied is what the item *is*; how it is written is the business of the tool it goes to:

| | What happens |
|---|---|
| Skill | The whole folder is copied. Every tool reads skills in the same form. |
| Subagent | Its name, description and instructions are carried over and written in the other tool's form: Markdown with front matter, or TOML for Codex. Settings only one tool understands (a model's name, a list of that tool's tools) stay behind, and the plan names them. |
| Command | The prompt is carried over, with the place for your own words in the other tool's notation (`$ARGUMENTS` or `{{args}}`). Codex has no commands of this kind: the plan says so. |
| Memory file | The text goes into the other tool's own file: `CLAUDE.md`, `AGENTS.md` or `GEMINI.md`. |
| MCP server | The command or the address, with its environment and headers, in the other tool's words (`url`, `httpUrl`, `serverUrl`). Secret values are copied without being shown. |
| Hook | The command, the matcher and the timeout, at the moment that means the same in the other tool (before a tool is used, when a session starts, …). A moment only one tool has is not copied, and the plan says why. The command is copied as it is: check it, since each tool hands a hook its own input. |

New items can be made for any installed tool: the dialogs ask which, and show only what that tool has.

For the other tools agentropy edits the documented configuration files directly, one entry at a time, and leaves the rest of the file as it is: a TOML file keeps its comments and order. Sessions of Codex and Antigravity can be read, with the same timeline, and removed: one session, or all a tool keeps of a project. Their files go to the trash and can be put back. Those tools keep their own list of sessions, which agentropy does not change, so the tool may still name a removed session until it looks again; a session written to in the last two minutes is taken to be open and is left alone. Their plugins and extensions are listed; installing and removing them is done in the tool.

### Discover

![The community catalog: popular skills, a preview, and the install controls](docs/screenshots/discover-light.png)

A catalog of community skills, subagents and hooks, and of plugins. A skill or a subagent is installed for the tool you choose: the one the screens are narrowed to, unless you pick another beside the install button, and the path it will be written to is shown before anything is. The catalog's hooks and plugins are Claude Code's; to use such a hook in another tool, install it and copy it there. It opens on the most installed entries; type to search the open registries ([skills.sh](https://skills.sh) and [aitmpl.com](https://www.aitmpl.com)), tick a box to search GitHub repositories as well, or paste `owner/repo` to list what one repository offers.

The search follows your typing. Results come from the first letters, words can be in any order, a name can be written together or apart (`springboot`, `spring boot`), and a slip of the finger is forgiven (`pyhton`, `kubernets`). What is already in memory answers at once; the sources on the network are added when you pause.

Select an entry to read its `SKILL.md` in full, look at the files that come with it, and see the exact command a hook would run. A hook whose command runs a script is installed with that script, unchanged, and you can read it first. Choose Global or a project and install. Entries you already have are marked with where they are ("Installed · Global", a project's name, or the number of places), and offer a reinstall instead.

**Plugins** are the ones Claude Code itself lists, from the marketplaces it knows. An entry shows the plugin's README, its version and the commit its marketplace pins it to, and the hooks and MCP servers it would run on your machine, read from its files before anything is installed. Installing and uninstalling are done by Claude Code's own commands, behind a plan: for every project, for one project, or for you alone in one project.

### Duplicates

![Duplicate skills: identical copies, and same-name skills that differ](docs/screenshots/duplicates-light.png)

Skills that exist more than once. Identical copies can be folded into one Global skill in a single reversible step. Skills that share a name but not their content can be compared line by line.

### Trash

Everything agentropy removed or replaced, for 30 days. Restore puts an item back where it was and never overwrites what is there now. When something is in the way, such as the newer version of a file you saved, you can ask for the kept copy to take its place; what was there goes to the trash in turn. The report of every change offers the same as **Undo**.

### Light, dark, or follow the system

![The overview in the dark theme](docs/screenshots/overview-dark.png)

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

## Keyboard

| Key | What it does |
|---|---|
| `Ctrl+K` (`⌘K` on macOS) | Search: find any item by name, jump to any screen or project, start creating something |
| `F5` | Scan again |
| `/` | Filter the current list |
| `↑` `↓` `PgUp` `PgDn` `Home` `End` | Move through a list |
| `Enter` or `Space` | Open or close a group; open or close a branch of the map |
| `←` `→` | Close or open a group; move between a map node and what it holds |
| `Space` on a row | Tick the row, to act on several at once; `Shift+Space` ticks a range |
| `Ctrl+A` in a list | Tick every listed row; `Esc` unticks them |
| `Del` | Remove the selected item, or the ticked ones (shows the plan first) |
| `Shift+F10` or the Menu key | Open the menu of actions for the selected item |
| `F` on the map | Put the selected item at the centre |
| `A` on the map | Add something at the selected place |
| `Ctrl+S` in the editor | Save |
| `Esc` | Close a dialog or a menu; clear a filter |

Every control can be reached and used with the keyboard, the focus is always visible, and state is never shown by colour alone.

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
| **Done** | Scan of Claude Code and Claude desktop, Codex and Antigravity; a switch between tools, and copying between them; lists, map and overview; create, edit, copy and remove with plans, a trash and undo; several items at once; duplicate skills; which copy wins; a session reader; activity over time; the community catalog; light and dark themes. |
| **Next** | Search inside session transcripts; what each item costs in context; switches for skills and MCP servers; signed installers. |
| **Later** | More tools; removing the sessions of the tools that keep an index of them; duplicates across tools. |

## Licence

[Apache-2.0](LICENSE). agentropy is an independent project and is not affiliated with Anthropic, Google or OpenAI. The marks of Claude, Codex and Antigravity are trademarks of their owners, used only to name the tools.
