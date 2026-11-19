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
- Terminal-style UI with GREEN, AMBER and PAPER themes, full keyboard operation and reduced-motion support.
- Fixture-based tests for the core, a contrast test for the themes, and CI on Windows, macOS and Linux.
