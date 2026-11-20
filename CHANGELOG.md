# Changelog

All notable changes to agentropy are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Added

- Project scaffold: Tauri 2 desktop shell, Rust core library, React + TypeScript UI.
- The provider interface (`Provider`, `Host`, `Registry`) and the tool-neutral data model, with TypeScript types generated from Rust.
- Claude provider, read-only: detection of Claude Code and the Claude desktop app; projects, sessions (metadata), memory, skills, commands, subagents, hooks, MCP servers, plugins and settings; disk usage per folder.
- Secret masking and a credential deny list in the core.
- Deleting Claude Code's records of a project: from the row menu (right-click, `Shift+F10`), the `Del` key or the detail pane. The removal is done by Claude Code's own `claude purge`; agentropy shows the plan first, keeps a verified copy in its trash for 30 days, refuses when a session is open in the project, and asks for a typed confirmation when the transcript folder is shared with another project.
- Deleting a session, from the same places. Its transcript, companion folder and checkpoint snapshots are moved to the trash; no program is run. A session that is open, or was written to in the last two minutes, is refused.
- Deleting a skill or a memory file, from the same places. The skill folder or the file is moved to the trash. What a plugin provides, what is synced from the account, links and `AGENTS.md` are refused with the reason.
- Removing an MCP server. Claude Code does it (`claude mcp remove`, run in the project folder for local and project scope). The server's definition is kept in the trash first, with the command that puts it back (`claude mcp add-json`). Plugin and desktop-app servers are refused with the reason.
- Lists are grouped by project: what applies in every project, then each project, then each plugin. Groups can be closed; grouping can be switched off.
- The executor refuses to copy, move or read anything outside what belongs to the tool (its data folder, and in a project only `.claude`, `CLAUDE.md` and `CLAUDE.local.md`), and puts back what it moved if a move fails part way.
- A MAP screen: a diagram of this machine that opens step by step, from projects to their sessions, memory and skills, to what each session used. Any item can be put at the centre, and links can be followed both ways. It is an accessible tree with full keyboard operation.
- The scan records what each session used (skills, MCP servers, subagents, plugins), read from the marks Claude Code leaves in transcripts, and links each use to the local item.
- SHOW IN MAP on every list, and SHOW IN LIST on the map.
- A trash view to restore kept copies or remove them for good.
- An editing switch in the top bar. agentropy is read-only at every start.
- Open sessions are detected and shown on projects and sessions.
- The projects list shows each project's path, so projects with the same name can be told apart.
- Terminal-style WebTUI / Monospace Web UI with DARK and PAPER themes, full keyboard operation, `Ctrl+K` command palette, and reduced-motion support.
- Suppressed native WebView2 right-click menu (`Share`, `Save as`, `Print`), replacing it with custom row actions and text copy/paste menus.
- Create, edit, and copy Claude Code skills, subagents (including delete with 30-day Trash restore), and best-practices rules (`CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/*.md` with `paths:` glob frontmatter and starter templates) for Global (`~/.claude`) or specific project scope.
- Add, edit, and copy MCP servers across User (`~/.claude.json`), Project Shared (`.mcp.json`), and Project Local scopes while preserving masked secrets on disk and redacting plans sent to the UI.
- Markdown Preview (`react-markdown` + `remark-gfm` + YAML frontmatter table) and Editor mode (`Ctrl+S` direct save with automatic 30-day Trash backup and `before_hash` conflict detection).
- Duplicate Skills finder screen to detect exact duplicate skills across projects, diff same-name variants, and promote exact duplicates to Global (`~/.claude/skills/`) while trashing redundant project copies.
- Enhanced Map with `JUMP>` search, `100%` / `75%` zoom, `OPEN PROJECTS`, and expandable `INHERITED (GLOBAL & PLUGINS)` per project.
- Web & GitHub Search & Install modal (`SEARCH & INSTALL`) for Skills, Subagents, and Hooks: searches open web registries (`skills.sh` and `aitmpl.com` Catalog API v1) with word-boundary relevance ranking, optionally expands to live GitHub Repository Search (`api.github.com` or any `owner/repo`), and previews full Markdown or parsed Hook JSON before installing to Global or Project scope.
- Full Claude Code Hooks management: create custom hooks (`PreToolUse`, `PostToolUse`, `Stop`, `SessionStart`, etc.), install curated safety/formatter hook recipes, copy hooks across Global / Project Shared / Project Local scopes, and remove hooks with 30-day Trash backups while preserving all other settings keys.
- Fixture-based tests for the core (`claude_fixture`, `claude_delete`, `claude_v2`), contrast tests for `DARK` and `PAPER`, and Vitest unit tests.
