# Security

agentropy reads files that can hold sensitive material: conversation transcripts, configuration with API keys, and account state. This page says what it does with them and how to report a problem.

## What the app guarantees today

**Reading**

- **Scanning and viewing never write and never run a program.** A test runs a full scan, loads every item's content, and asserts that no program was started.
- **Credential files are never opened.** `.credentials.json`, `oauth_creds.json`, `auth.json`, OAuth token caches, `.env`, key files (`.key`, `.pem`, `.age`, `.p12`, `.pfx`) and IDE lock files are refused by `Host::read_text` before any disk access. The Claude desktop app's `config.json` (an OAuth token cache) is never read.
- **Secrets are masked before display.** JSON is never shown raw: values under `env` and `headers`, values of secret-named keys, token-like strings, secret-looking command arguments, and the credentials, query values and fragment of any address are replaced. This holds for the content pane, for the forms that edit an MCP server or a hook, and for every JSON file a plan would write (`ChangePlan::redacted`).
- **A hidden value is never written back as dots.** A form that was filled with masked arguments or a masked address sends them back; the core puts the value on disk in their place (`mask::unmask_args`, `mask::unmask_url`) and refuses the change when a mask has nothing behind it.
- **A session is read through the same masking.** `read_session` and `read_session_before` pass an item of the last scan and a byte offset, never a path. What a tool was given goes through `mask_json`, all text through `mask_url`, and thinking blocks are not returned. The timeline is drawn from the same entries: times, token counts and the shortened, masked text, nothing more.
- **Checking for changes reads no content.** The fingerprint that tells the window to scan again is built from sizes, modification times and file names, plus the project list and MCP server names of `~/.claude.json`.
- **Account state is listed, not shown.** `~/.claude.json` appears in the inventory with its size, and its content is refused.

**Changing**

- **Read-only at every start.** The one component allowed to act (`safety::Executor`) refuses everything until editing is switched on in the top bar, and the switch resets when the app closes.
- **All mutations run through `safety::Executor` with Trash backups:**
  - *Creating, editing, and copying* skills, subagents, rules/`CLAUDE.md`, and Markdown items use `CreateDir`, `CopyTree`, and atomic `Write` after backing up any replaced file to Trash for 30 days. Direct Markdown edits verify `before_hash` so concurrent external edits are never clobbered.
  - *Adding, editing, and copying MCP servers* preserves existing secret `env` and `headers` values inside the Rust core (`SecretFieldOp::Keep`) without ever exposing secrets to the UI, and `ChangePlan::redacted()` masks any secret-bearing arguments or JSON before returning a plan preview to the UI.
  - *Adding, editing, copying, and removing Hooks* merges, replaces or removes only the targeted `/hooks/<Event>` handler inside `settings.json` / `settings.local.json`, checks `before_hash`, and backs up the previous settings file to 30-day Trash. A hook is found again by what it runs, not only by its position: when the file was edited since the scan, the change is refused.
  - *Switching a plugin off or on* sets its entry under `enabledPlugins` in `~/.claude/settings.json`, with the same backup and hash check.
  - *Deleting several items at once* joins the plans each item would have on its own, refusals included. A plan that rewrites a settings file or asks for a typed confirmation is never joined.
  - *Deleting a session, skill, subagent, or memory/rule file* moves its files into agentropy's 30-day trash.
  - *Deleting a project's records or removing an MCP server* keeps a verified copy/definition in Trash first, then invokes Claude Code's own `claude purge` or `claude mcp remove`.
- **Every plan previews what will happen** (and direct Markdown saves create a 30-day Trash backup + `before_hash` check).
- **Confined to Claude Code's owned paths.** `Executor` refuses to copy, move, or write anything outside `~/.claude`, `<project>/.claude`, `<project>/CLAUDE.md`, `<project>/CLAUDE.local.md`, and `<project>/.mcp.json` (and never modifies `~/.claude.json` directly—only via `claude` CLI), rejecting `..` traversal segments.
- **Refusals.** A session that is registered as open, or whose transcript was written to in the last two minutes, cannot be deleted. A project with an open session cannot be deleted. When a project's transcript folder is shared with another project, the user must type the project name. Plugin, managed, built-in, synced, symlinked, and `AGENTS.md` files are refused for edits/deletes.
- **A failed move or copy is rolled back.** If any step in `TrashWriter` / `CopyTree` fails, the writer aborts and restores moved files. When Windows removes part of a folder and then refuses the rest, what was removed is put back from the copy before the copy is dropped.
- **An interrupted change keeps its copy.** A trash entry is recorded before anything is moved into it, so what a change had moved when the app stopped is listed and can be restored.
- **A copy never lands on something that exists.** `CopyTree` is refused when its destination is there and the same plan does not move it to the trash first.
- **File names that Windows would change are refused.** A companion file of an installed skill cannot be named so that it lands on `SKILL.md` (`SKILL.md.`, trailing spaces) or on a device (`NUL`, `COM1`).
- **A hook's script goes only where a hook's files belong.** A catalog hook is installed with the files its command runs, written as downloaded: the command is not changed. Each file goes to the path the hook itself names, and only under `.claude/hooks/` or `.claude/scripts/` of the project or of the home folder. A hook cannot bring a settings file, a skill, a subagent or a memory file, and no path leads out of those folders. A file that is there with other content stops the plan and is never replaced. At most 20 text files, 256 KB each. The plan shows what each file holds before anything is written.
- **An open session is left alone.** A session its tool has open now (Claude Code's record of its running sessions, `agy`'s lock on `presence/<id>.lock`, Codex's lock on `thread-writer-locks/<id>.lock`) is not deleted and not resumed a second time; the lock is asked again when the plan is made, not taken from the scan. Testing such a lock opens the file for reading and takes a shared lock that is let go at once: nothing is written.
- **Resuming a session runs only the tool's own command, and only when you ask.** "Resume in terminal" opens a terminal that runs `claude --resume <id>`, `codex resume <id> -C .` or `agy --conversation <id>`, and sends nothing to the tool. The program is one of those three names, or the path where it was found. The id is handed over only when it is a plain word (letters, digits, `-`, `_`, `.`, not starting with `-`). The folder never appears on a command line: the terminal is started in it. On Windows the command is read by `cmd`, which expands `%NAME%` even between quotes, so a program path holding `%`, `!`, `"`, `&`, `|`, `<`, `>` or `^` is not used; the bare name is used instead. On macOS and Linux every word is single-quoted in a script that is written to agentropy's own folder, readable only by you, and deleted as it starts.
- **Plugins are installed by Claude Code, not by agentropy.** The list of plugins is Claude Code's own (`claude plugin list --json --available`), and installing or uninstalling one runs `claude plugin install` or `claude plugin uninstall` behind a plan that shows the command. agentropy never writes `installed_plugins.json` or Claude Code's plugin folders, so an organisation's marketplace rules and Claude Code's own checks stay in force. A plugin's id is handed to the command only when it is two plain names (`name@marketplace`: letters, digits, `.`, `_`, `-`), so it cannot be read as an option. The confirmation Claude Code asks for when a marketplace installs by running a command is never given on the user's behalf (`--yes` is not passed): such a plugin is refused here and has to be installed from Claude Code. Before installing, the plan repeats Claude Code's own warning that a plugin can run code, and the catalog shows the hooks and MCP servers the plugin brings, read from its files on GitHub at the commit its marketplace pins, with secrets in commands and addresses masked. When those files cannot be read, the catalog says so instead of showing nothing.
- **Copies expire after 30 days.**
- **The UI cannot choose arbitrary paths.** Plans are derived in `agentropy-core` from scanned entity IDs and validated slugs/project keys, each `PendingPlan` can be applied at most once, and `reveal_in_explorer` / `open_disk_folder` only open paths belonging to entities or disk entries recorded in `last_scan`.
- **Restoring never overwrites.** An item whose original path is occupied stays in the trash. Only when the user asks for the kept copy to take its place (Undo, or "Replace with the kept copy") is what is there moved into a new trash entry first; it is never deleted.

**Always**

- **Locked-down network & browser boundary.** The desktop shell registers no HTTP, shell or file-system Tauri plugins, and scanning/viewing make zero network calls. Only when the user opens the Discover screen (which lists the most installed entries) or searches or previews items there does `Host::http_get` perform unauthenticated HTTPS `GET` requests strictly allowlisted to `https://skills.sh/api/search`, `https://www.aitmpl.com/api/v1/catalog/`, `https://www.aitmpl.com/component-content/`, `https://api.github.com/`, and `https://raw.githubusercontent.com/` (8s timeout, bounded response size, no credentials sent, and previewed before any disk plan is created). The **Source** button validates the URL against allowlisted `https://` catalog origins and launches the OS browser directly without invoking a command shell. Companion skill files (`references/`, `scripts/`, etc.) are validated against path traversal (`..`), hidden `.git`/`.env` paths, and credential deny lists before planning.
- **A strict content security policy** limits the UI WebView to its own bundled scripts, styles and fonts (`connect-src` has no external origins).

These properties are covered by tests in `crates/core` (see `tests/claude_fixture.rs`, `tests/claude_delete.rs`, `tests/claude_v2.rs`, `src/mask.rs`, `src/host.rs`).

### Several tools

- A plan is confined to what belongs to the tool it is for. A copy from one tool to another is confined to what belongs to those two: the executor is given both sets and nothing more.
- For Codex and Antigravity, agentropy changes their documented configuration files itself (`config.toml`, `hooks.json`, `mcp_config.json`): one entry is set or taken out, the file as it was is kept in the trash first, and the write is refused when the file changed since it was read. A file that is not valid JSON or TOML is never rewritten.
- A session of Codex or Antigravity is removed by moving its files to the trash, from where they can be put back. One written to in the last two minutes is taken to be open and is refused. The tool's own list of sessions is not changed, with one exception: removing Antigravity's records of a project also takes that project out of `config/projects`, `cache/last_conversations.json` and `history.jsonl` in `~/.gemini`, after a copy of each file is kept in the trash.
- A project's records are removed for the tool that is named, and for no other. For Claude Code that is its own `claude purge`; what another tool keeps of the same project is not handed to it.
- A server copied to another tool carries its real values (a key among its arguments, its environment, its headers) from one file to the other inside the core. The plan shown in the window has them masked, in JSON and in TOML alike.
- A hook copied to another tool runs the same command there. agentropy says so in the plan and changes nothing about the command; Codex additionally asks you to trust a hook that is new before it runs it.
- Conversations of the other tools go through the same masking and shortening as Claude Code's before they reach the window.

## What it does not protect against

- Other software on your machine. agentropy reads the same files any program running as you can read.
- Secrets in places the masking does not recognise, for example a key pasted into a Markdown memory file, into a hook command, or typed as plain words in a conversation. Markdown, commands and conversation text are shown as written.
- What is in the trash. Copies are ordinary files under agentropy's data folder (`%LOCALAPPDATA%\agentropy`, `~/Library/Application Support/agentropy` or `~/.local/share/agentropy`), with the same protection as the originals. Transcripts there can contain anything the session saw.
- Changes Claude Code makes by itself. A session that is still running can write a purged project's list entry back.
- A session that is open without being registered and has been idle for more than two minutes. Open sessions are found through the files Claude Code keeps in `~/.claude/sessions`, whose format is not documented; the two-minute rule is the fallback. Deleting such a session moves its transcript away while Claude Code still holds it.
- Other records of a deleted session. Prompts typed in it stay in `history.jsonl`, and the Claude desktop app keeps its own list entry for sessions started there.
- Unsigned installers: until builds are signed, verify downloads against the checksums published with each release.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use the repository's private vulnerability reporting ("Report a vulnerability" under the Security tab) and include steps to reproduce. Remove real tokens, transcripts and account details from anything you send.
