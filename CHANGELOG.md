# Changelog

All notable changes to agentropy are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## 0.2.0 - 2026-12-18

Open any session of Claude Code, Codex or `agy` again from agentropy, in a terminal.

### Added

- **Resume in terminal.** A session of Claude Code, Codex or `agy` opens in a new terminal window, in the session's folder, running the tool's own resume command: `claude --resume <id>`, `codex resume <id> -C .` or `agy --conversation <id>`. The window stays open in your shell when the tool exits. On Windows it is a console in your default terminal (Windows Terminal or the classic console). On macOS it is your terminal app, given a `.command` file. On Linux it is the terminal in `$TERMINAL`, `xdg-terminal-exec`, `x-terminal-emulator`, or the first of the common ones found. Conversations of the Antigravity app and editor are opened there, not here. A session that is open now cannot be resumed a second time: the action says so.
- A session Codex or `agy` has open now is marked **Open now**, like a running Claude Code session, and cannot be deleted while it is open.

### Fixed

- Sessions of Antigravity and Codex are named as the tools name them: by the title Antigravity keeps in `annotations/<id>.pbtxt`, and by the name Codex keeps in `session_index.jsonl`. They were named by their first prompt. A session without such a name is still named by its first prompt.
- A Codex session is no longer named after the project's `AGENTS.md`, which newer versions of Codex send ahead of the first prompt.
- Conversations of `agy` are listed under the project they were held in, as `agy` recorded it, even when no command ran in them. Many were listed under "Not in a project".
- A conversation Antigravity started by itself, which `agy` does not list, is named "Background conversation" and says so, instead of showing a code.

## 0.1.0 - 2026-12-17

The first public release, with installers for Windows, macOS and Linux.

### Added

- **Codex and Antigravity.** Each is found when it is installed and left out when it is not. For each: skills, subagents, commands, memory files and rules, hooks, MCP servers, settings files, plugins or extensions, projects and sessions, with the same lists, map, overview and search as for Claude.
- **A switch between tools** at the top of the sidebar: every tool's things, or one tool's. It appears when more than one tool is installed. With every tool shown, rows carry the marks of the tools that read them.
- **Copy to another tool.** A skill, a subagent, a command, a memory file, a hook or an MCP server can be copied from any tool to any other that has such a thing. The tool it goes to writes it in its own place and form; what cannot be carried over is named in the plan, and secret values are copied without being shown.
- **New items for any tool.** The dialogs for a skill, a subagent, a rule or memory file, a hook and an MCP server ask which tool it is for, and show only what that tool has: its hook events, its places.
- **Sessions of the other tools** in the session reader, with the timeline: prompts, answers, tool calls with what came back, times and tokens where the tool records them. A session of Codex or Antigravity can be removed: its files go to the trash and can be put back.
- **A project's records, tool by tool.** With the screens narrowed to one tool, deleting a project's records removes that tool's and no other's. With every tool shown, each tool that keeps some removes its own, in one plan that names them.
- **Discover installs for the tool you choose.** A skill or a subagent from the catalog goes to the tool the screens are narrowed to, or to the one picked beside the install button; the path shown is that tool's, and "installed" means installed for it. The catalog's hooks and plugins are Claude Code's, and the screen says so.
- A file several tools read (`AGENTS.md`, a project's `.agents/skills`) is listed once, with all its readers, and a project several tools worked in is one project that counts the sessions of each.
- A subagent or command written in TOML can be edited in the detail pane, like a Markdown file. What is saved is checked to be valid TOML first.
- Each tool is shown by its own mark, in the colour of the text (`docs/logo/tools`).
- Removing Antigravity's records of a project also removes its workspace entry, its last conversation and its lines in the prompt history. A project Antigravity knows but has no sessions of can be removed too.

### Changed

- The sidebar starts with the search box; the logo and name above it are gone.
- `AGENTS.md` belongs to the tools that are built around it. Where Codex or Antigravity is installed, the file is listed under that tool, can be edited and removed, and names Claude Code as one of its readers.
- The scan runs the tools side by side, then looks into every project folder any of them knows, so a skill for Codex in a project only Claude Code has worked in is found too.
- A command of Claude Code can be copied, to another place or to another tool, and removed: its file goes to the trash.
- A project only another tool has worked in can hold things for Claude Code (a skill in its `.claude` folder, a `CLAUDE.md`): they are listed too.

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
- Show in map on every list, and Show in list on the map.
- A trash view to restore kept copies or remove them for good.
- An editing switch in the top bar. agentropy is read-only at every start.
- Open sessions are detected and shown on projects and sessions.
- The projects list shows each project's path, so projects with the same name can be told apart.
- Full keyboard operation, a `Ctrl+K` command palette, and reduced-motion support.
- Suppressed native WebView2 right-click menu (`Share`, `Save as`, `Print`), replacing it with custom row actions and text copy/paste menus.
- Create, edit, and copy Claude Code skills, subagents (including delete with 30-day Trash restore), and best-practices rules (`CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/*.md` with `paths:` glob frontmatter and starter templates) for Global (`~/.claude`) or specific project scope.
- Add, edit, and copy MCP servers across User (`~/.claude.json`), Project Shared (`.mcp.json`), and Project Local scopes while preserving masked secrets on disk and redacting plans sent to the UI.
- Markdown Preview (`react-markdown` + `remark-gfm` + YAML frontmatter table) and Editor mode (`Ctrl+S` direct save with automatic 30-day Trash backup and `before_hash` conflict detection).
- Duplicate Skills finder screen to detect exact duplicate skills across projects, diff same-name variants, and promote exact duplicates to Global (`~/.claude/skills/`) while trashing redundant project copies.
- The map can jump to an item by name, zoom, open every project at once, and show per project what it inherits from Global and from plugins.
- Search and install for skills, subagents and hooks: searches open web registries (`skills.sh` and `aitmpl.com` Catalog API v1) with word-boundary relevance ranking, optionally expands to live GitHub Repository Search (`api.github.com` or any `owner/repo`), and previews full Markdown or parsed Hook JSON before installing to Global or Project scope.
- Full Claude Code Hooks management: create custom hooks (`PreToolUse`, `PostToolUse`, `Stop`, `SessionStart`, etc.), install curated safety/formatter hook recipes, copy hooks across Global / Project Shared / Project Local scopes, and remove hooks with 30-day Trash backups while preserving all other settings keys.
- Fixture-based tests for the core (`claude_fixture`, `claude_delete`, `claude_v2`), contrast tests for both themes, and Vitest unit tests.
- **Discover**, a full screen for the community catalog in place of the search dialog. It opens on the most installed skills, subagents and hooks, shows an entry's files and a hook's exact command before installing, marks what is already installed and offers a reinstall, and reports real download progress.
- **Projects** as cards: sessions, size, last use and what each project holds, with a side panel to open or add to each kind.
- **Add from the map.** Global, every project and their groups carry a **+** that creates or installs right there; right-click a box for every action. What was added appears on the map, selected.
- New items are selected where you are after they are created: in the list of their kind, or on the map.
- Lists show how many sessions used each skill, subagent, MCP server and plugin, and can be sorted by it. The overview lists the most used items and counts skills with no recorded use.
- The overview gathers what needs attention: duplicated skills, projects whose folder is gone, items that could not be read, and scan diagnostics.
- Lists can be filtered by scope, and narrowed to one project from the Projects screen.
- The screen, the selected item and a list's project are kept in the address, so Back and Forward work.
- A **System** theme choice that follows the operating system.
- The sidebar collapses to icons, on request and in a narrow window.
- **A reader for sessions.** Selecting a session shows the conversation: what was typed, what the assistant answered, and each tool call with a short summary of what it was given and what came back. It loads a page at a time, so a transcript of any size opens at once. Tool inputs and addresses are masked; thinking is not shown. Claude Code's transcript format is internal, so the reader is marked experimental.
- **A timeline for sessions.** A session opens as a trace: one row for each prompt with how long the work on it took, and a bar split into thinking, writing and tools running. Opened, a prompt shows every step on a ruler from the prompt to the end of the answer; a tool's row shows Claude writing the call and then the tool running. Pointing at a row gives its numbers, opening it the details: the command or query, what came back, the tokens of the response, and whether it failed. The times are the ones Claude Code records, so nothing is estimated. The three colours of the chart were checked to be told apart by colour-blind readers, in both themes.
- **A session is read newest first.** The newest prompt is at the top, with the work that followed it and its answer; older parts load below, a page at a time or all at once. A long run of steps between a prompt and its answer is folded into one line. "Oldest first" reads from the start, as before. A checkbox shows only your own prompts, and one button gives the conversation the whole width of the window.
- **Double-click a project** to go to its sessions. Enter on the selected card does the same.
- **Search finds items.** The search box (`Ctrl+K`) finds any skill, subagent, hook, MCP server, rule, plugin or session by name and opens it in its list. It used to know only screens and projects.
- **Ready-made ways to narrow a list**: no recorded use, needs attention, overridden by another, duplicated, older than 30 days. They are kept in the address, so the overview's counts and the activity calendar open the list already narrowed.
- **A sort menu** on every list. Sorting by use and by date was only possible through column headers that are hidden at the default window size.
- **Several items at once.** Tick rows (`Space`, `Shift`+click for a range, `Ctrl+A` for all that are listed) and delete them with one plan and one trash entry. What cannot be removed, such as an open session or a plugin's skill, is left out and named with its reason. An item that lies inside another selected one (a session in the folder kept for its project) goes into the trash once. A tick lasts as long as its row is listed: a filter or a search that hides the row removes it. The overview can remove the records of every project whose folder is gone in one step.
- **Undo.** The report of a change offers Undo: what was removed returns, and where the change wrote something new, the earlier version returns and the new one goes to the trash. In the trash, a copy whose place is taken can now replace what is there, which is kept in the trash in turn. Until now the previous version of a saved file could never be restored from the app.
- **Which copy wins.** When a skill, subagent, MCP server or command exists under the same name in several places, Claude Code uses one and ignores the other. Lists mark the one that is never used, the detail pane says where an item is ignored and what it is used instead of, and the overview counts them. The order follows Claude Code's documentation for each kind.
- **Switch a plugin off and on** without uninstalling it, with Claude Code's own `enabledPlugins` setting, behind a plan and a backup.
- **Edit a hook** in place: its command, timeout, matcher or event. Fields the form does not show (`async`, `statusMessage`, `if` and others) are kept. All 33 events of Claude Code's reference can be chosen.
- **An activity calendar** on the overview: sessions per day over the last 26 weeks. A day opens its sessions.
- **Where the session data is**, on the overview's storage card: the projects that hold the most, each opening its sessions largest first.
- **How often each item was used**, on the map, with a control to show only what has a recorded use or only what has none.
- **Plugins in the catalog.** Discover has a Plugins tab with the plugins Claude Code itself offers, from the marketplaces it knows (`claude plugin list --json --available`), searched as you type. An entry shows the plugin's README, its version and the commit its marketplace pins it to, and the hooks and MCP servers it would run, read from its files before anything is installed. Installing and uninstalling are Claude Code's own commands (`claude plugin install`, `claude plugin uninstall`), behind a plan, for every project, for one project, or for you alone in one project. agentropy writes none of Claude Code's plugin files itself.
- **Installed, and where.** Every catalog entry says whether it is installed and where: "Installed · Global", a project's name, or the number of places. Hooks have this now too: a hook is recognised by the script it runs, which still holds after the command was edited, or by its command.
- **Changes on disk are noticed.** The app checks every few seconds whether Claude Code, an editor or a `git pull` changed something it lists, and scans again by itself. While a dialog is open or something is being typed it waits, and the status bar says that files changed. Claude Code's state file is read again only when its size or time changed; caught half-written, or written back with the same servers in another order, it does not count as a change.

### Changed

- **A new logo.** The prompt and cursor give way to the letter **a** of agentropy: three loose particles close its ring and become one solid line, and its stem is the cursor. It is in the sidebar, the window, the taskbar and the installer. Its source files and the rules for using it are in [docs/design.md](docs/design.md#logo) and `docs/logo`.
- **A new look.** The terminal-style interface is replaced by a calmer one: Geist Mono throughout, rounded cards, a black pill for what is selected, one blue accent, icons beside every kind of item, and light and dark themes. See [docs/design.md](docs/design.md).
- Labels are written in sentence case and plain words. `user` scope is called **Global** everywhere, and subagents are called subagents everywhere.
- Rows have two lines (the name, then what tells the item apart), and columns that say nothing are left out.
- A healthy item no longer carries a status tag; only what needs a look is marked.
- Creating over an existing name asks to replace it, with the path of what would be replaced, instead of an "overwrite" box on every dialog.
- The report of an action is a toast with its follow-up steps (open the folder, open the trash, open the new item) instead of a strip across the screen.
- "Show in map" opens the whole-machine map with the item in its place; "Focus map here" centres the map on it.
- The interface loads in parts: the map, the catalog, the dialogs and the Markdown renderer are fetched when first shown. One variable font file replaces a file per weight.
- New app icon.
- **Search that follows the typing.** The whole catalog is searched by one engine: results from the first letters, words in any order, names written together or apart (`springboot`, `spring boot`, `spring-boot`), and typing slips forgiven (`pyhton`, `kubernets`). A match in the name counts more than one in the description, and how much something is installed only decides between equal matches. What is already in memory answers within a fraction of a second; skills.sh and GitHub are added when typing pauses. Before, a word had to be whole or at least four letters long, and every keystroke waited for the network.
- The filter of a list takes several words in any order (`app review` finds the skill `code-review` of the project `app`).
- A session's detail gets half of the window instead of two fifths: a conversation needs the room.
- What a background task reports back to Claude is shown in a session as a notice, not as something you typed. An error of the model's service is marked as an error.
- A tool call in a session shows what it searched for before where it searched (`sort\( · path: src`), and a long path is shortened to its end, where the file's name is.
- **Rescans are several times faster.** A transcript or a skill folder that has not changed since the last scan is not read again, and folders are measured side by side. On a generated home with 150 sessions and 120 skills a rescan went from about 2 seconds to about 0.2.
- Unsaved text in the editor is kept per item until it is saved or reverted, and the item is marked in its list.
- The Rule and Copy dialogs ask to replace an existing item the way the Skill and Subagent dialogs do, naming its path, instead of an "overwrite" box.
- A name with accents keeps its letters (`Über Skill` becomes `uber-skill`), the name on disk is shown while typing, and a name that cannot be used says why.
- Arguments of an MCP server are written the way a shell reads them, so one with a space goes in quotes. The dialog shows how they will be split.
- Delete is shown as unavailable, with the reason, on items that can never be removed here (a plugin's, a synced one, one set by the organisation).
- A settings file that is rewritten keeps the order of its keys.

### Removed

- The command-prompt header, box-drawing frames and padded counters of the terminal look.
- The PAPER theme (replaced by the light theme).
- The quick-actions panel on the overview: **New** in the top bar and the **+** on the map do the same from everywhere.
- Made-up progress percentages while searching and previewing the catalog.

### Fixed

- Escape now closes the command palette even after something was typed.
- Declining to switch editing on while saving a Markdown file ends the save instead of leaving it pending.
- A plan is computed once per change; it was computed again whenever the screen behind the dialog redrew.
- A menu opened from inside a dialog (right-click in a text field) is now shown and usable.
- An item created with a name that also exists in another project is no longer confused with its namesake.
- Navigating away while a change was being applied no longer brought the earlier screen back.
- **Secrets could reach the window.** A key in an MCP server's arguments and the credentials in its address were shown in the Edit dialog, the address also in the content pane, and a plan that rewrote a settings file carried the whole file, tokens included. All are masked now; a hidden value that is sent back unchanged keeps what is on disk.
- **An install could replace the `SKILL.md` that was reviewed.** A companion file named `SKILL.md.` lands on `SKILL.md` on Windows. Names that Windows would change, and device names, are refused.
- **The window could be scrolled into emptiness.** Labels that only screen readers see, inside a long list, stretched the page below the window, so the whole app could be scrolled away. The window itself no longer scrolls; every list scrolls on its own.
- A plugin installed in two places (for every project, and for one project) was listed as one item. Each install is an item now, and says where it is.
- **A catalog hook was installed without the script it runs.** A hook such as `python3 .claude/hooks/dangerous-command-blocker.py` got its entry in the settings file and nothing else, so it did nothing: Claude Code reports an error that does not block and carries on. A hook is now installed with the files its command runs, whether the catalog entry lists them or only names them in the command (22 of the 64 hooks on aitmpl.com). The files are written as downloaded, to the path the hook expects, and the command is not changed. The catalog screen lists them and lets you read them, and the plan shows what is written. A hook whose script lives in the project folder is offered for a project only. Installing a hook that is already there adds only the files it is missing.
- **Deleting a hook could remove a different one** when the settings file had been edited since the last scan. The hook is now checked against what was listed, and the plan says what the hook runs.
- **Editing an MCP server and choosing another place** left the original behind and replaced a server of that name there without keeping a copy. An edit now keeps a server where it is; Copy to… is what moves it. Fields the form does not show are kept, and so is an argument with a space.
- **Folding duplicate skills** could copy a skill into Global a second time when the Global copy had another folder name, and could move to the trash a project copy that had been edited since the scan. The Global copy is now recognised by its content, and a changed copy stops the plan.
- **Unsaved text in the editor was dropped** when switching to Preview or Raw, selecting another row, leaving the screen or rescanning.
- **A change that was interrupted could lose its copy.** The trash entry was recorded only when the change finished; what had been moved before a crash sat in an entry nobody could see, and was removed a day later. The entry is now recorded before anything is moved.
- A copy no longer lands on a folder that appeared after its plan was made.
- A session's prompt count no longer includes tool results and injected notes (a session with 2 prompts could show 6).
- A Markdown file that starts with a byte-order mark can be saved; every save used to fail with "changed on disk".
- A description written by the app's own dialogs is read back as it was typed (`Says "hi"`, not `Says \"hi\"`).
- The detail of a project no longer shows its path and its size twice, and lists are separated by commas.
- The map's legend includes Local, and the status bar lists the `A` key.
- The browser preview's sample data agrees with itself: every kept copy appears in its trash, identical copies have one size, a project is as large as its sessions, and undoing a save brings the earlier text back.
- A delete that stops part way no longer loses files. When another program holds a file of the item open, or a terminal stands in its folder, Windows removes some of the files and then refuses the rest. Those files were gone and no copy was kept, while the message said everything was put back. Now what was removed is put back before the delete is given up.
