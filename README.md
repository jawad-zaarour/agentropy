# agentropy

A desktop control panel for the AI coding assistants on your machine: see everything they keep on disk, understand how it fits together, and (soon) change it safely.

![agentropy overview, GREEN theme](docs/screenshots/overview-green.png)

*Screenshots show built-in sample data, not a real machine.*

> **Status: early scaffold (milestone M0).** agentropy is **read-only** and supports **Claude Code** and the **Claude desktop app**. Editing, more tools and installers are on the [roadmap](#roadmap). There are no published releases yet; for now you [build from source](#build-from-source).

## What it does today

- **Finds your tools.** Detects Claude Code and the Claude desktop app, including the Windows Store build whose data folder the vendor docs do not mention.
- **Lists everything**, by kind and by scope (user, project, local, plugin):
  projects, sessions, memory files (`CLAUDE.md`, rules, auto memory), skills, commands, subagents, hooks, MCP servers, plugins and settings files.
- **Gets projects right.** Claude Code's transcript folder names cannot be decoded back into paths (`C:\a\b-c` and `C:\a\b\c` share one folder), so agentropy reads the real path from inside each transcript and merges the three places Claude Code records projects.
- **Shows disk usage** per tool and folder, largest first, including data the vendors' own cleanup commands ignore.
- **Shows content safely.** Markdown is shown as written. JSON is re-serialised with secrets masked. Credential files are never opened.
- **Reports what it did not understand**, instead of failing: unknown transcript record types, corrupt lines, plugins whose folder is missing.

![Skills list with detail, AMBER theme](docs/screenshots/skills-amber.png)

## What it will not do

- **It does not write.** In this version the one component allowed to change files refuses every request. Nothing on your machine is modified.
- **It does not talk to the network.** The app has no HTTP, shell or file-system plugins; the UI can call two commands (`scan`, `read_entity`) and nothing else. Fonts are bundled.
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

On Windows, version 0.1.0 builds to a 2.6 MB setup `.exe` and a 3.6 MB `.msi`. Both are unsigned, so Windows will warn before running them.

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
- Everything works from the keyboard, with a visible focus ring on every control: `F5` rescan, `/` filter, `↑` `↓` move, `Esc` clear.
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

Each tool family is one **provider**: a self-contained module that detects the tool, reads its data, and describes (never performs) changes. Providers reach the machine through a `Host`, so they are tested against fixture folders on every operating system without the real tool installed. To add a tool, see [docs/adding-a-provider.md](docs/adding-a-provider.md).

Background reading:

- [docs/study.md](docs/study.md): the product, competitive and technical study behind the project.
- [docs/storage-layouts.md](docs/storage-layouts.md): where Claude Code, Claude desktop, Gemini CLI, Antigravity and Codex keep their data, with sources.

## Roadmap

| Release | Theme | Contents |
|---|---|---|
| M0 (done) | Scaffold | Provider interface, read-only Claude scan, terminal UI, tests, CI |
| v0.1 | See | Session reader and search, activity stats, live refresh, Antigravity/Gemini configuration (read-only), installers |
| v0.2 | Manage | The safe-write engine (preview, backup, undo, trash), then create, edit and delete |
| v0.3 | Understand | Relationship graph, "why does this apply here" view, health checks, disk cleanup planner |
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
