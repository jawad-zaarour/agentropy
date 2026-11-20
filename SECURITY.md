# Security

agentropy reads files that can hold sensitive material: conversation transcripts, configuration with API keys, and account state. This page says what it does with them and how to report a problem.

## What the app guarantees today

**Reading**

- **Scanning and viewing never write and never run a program.** A test runs a full scan, loads every item's content, and asserts that no program was started.
- **Credential files are never opened.** `.credentials.json`, `oauth_creds.json`, `auth.json`, OAuth token caches, `.env`, key files (`.key`, `.pem`, `.age`, `.p12`, `.pfx`) and IDE lock files are refused by `Host::read_text` before any disk access. The Claude desktop app's `config.json` (an OAuth token cache) is never read.
- **Secrets are masked before display.** JSON is never shown raw: values under `env` and `headers`, values of secret-named keys, token-like strings, secret-looking command arguments, and URL credentials and query strings are replaced.
- **Account state is listed, not shown.** `~/.claude.json` appears in the inventory with its size, and its content is refused.

**Changing**

- **Read-only at every start.** The one component allowed to act (`safety::Executor`) refuses everything until editing is switched on in the top bar, and the switch resets when the app closes.
- **All mutations run through `safety::Executor` with Trash backups:**
  - *Creating, editing, and copying* skills, subagents, rules/`CLAUDE.md`, and Markdown items use `CreateDir`, `CopyTree`, and atomic `Write` after backing up any replaced file to Trash for 30 days. Direct Markdown edits verify `before_hash` so concurrent external edits are never clobbered.
  - *Adding, editing, and copying MCP servers* preserves existing secret `env` and `headers` values inside the Rust core (`SecretFieldOp::Keep`) without ever exposing secrets to the UI, and `ChangePlan::redacted()` masks any secret-bearing arguments or JSON before returning a plan preview to the UI.
  - *Adding, copying, and removing Hooks* merges or removes only the targeted `/hooks/<Event>` handler inside `settings.json` / `settings.local.json`, checks `before_hash`, and backs up the previous settings file to 30-day Trash.
  - *Deleting a session, skill, subagent, or memory/rule file* moves its files into agentropy's 30-day trash.
  - *Deleting a project's records or removing an MCP server* keeps a verified copy/definition in Trash first, then invokes Claude Code's own `claude purge` or `claude mcp remove`.
- **Every plan previews what will happen** (and direct Markdown saves create a 30-day Trash backup + `before_hash` check).
- **Confined to Claude Code's owned paths.** `Executor` refuses to copy, move, or write anything outside `~/.claude`, `<project>/.claude`, `<project>/CLAUDE.md`, `<project>/CLAUDE.local.md`, and `<project>/.mcp.json` (and never modifies `~/.claude.json` directly—only via `claude` CLI), rejecting `..` traversal segments.
- **Refusals.** A session that is registered as open, or whose transcript was written to in the last two minutes, cannot be deleted. A project with an open session cannot be deleted. When a project's transcript folder is shared with another project, the user must type the project name. Plugin, managed, built-in, synced, symlinked, and `AGENTS.md` files are refused for edits/deletes.
- **A failed move or copy is rolled back.** If any step in `TrashWriter` / `CopyTree` fails, the writer aborts and restores moved files.
- **Copies expire after 30 days.**
- **The UI cannot choose arbitrary paths.** Plans are derived in `agentropy-core` from scanned entity IDs and validated slugs/project keys, each `PendingPlan` can be applied at most once, and `reveal_in_explorer` / `open_disk_folder` only open paths belonging to entities or disk entries recorded in `last_scan`.
- **Restoring never overwrites.** An item whose original path is occupied stays in the trash.

**Always**

- **Locked-down network & browser boundary.** The desktop shell registers no HTTP, shell or file-system Tauri plugins, and scanning/viewing make zero network calls. Only when the user explicitly searches or previews remote items in the Search & Install modal does `Host::http_get` perform unauthenticated HTTPS `GET` requests strictly allowlisted to `https://skills.sh/api/search`, `https://www.aitmpl.com/api/v1/catalog/`, `https://www.aitmpl.com/component-content/`, `https://api.github.com/`, and `https://raw.githubusercontent.com/` (8s timeout, bounded response size, no credentials sent, and previewed before any disk plan is created). Clicking `[OPEN ↗]` validates the URL against allowlisted `https://` catalog origins and launches the OS browser directly without invoking a command shell. Companion skill files (`references/`, `scripts/`, etc.) are validated against path traversal (`..`), hidden `.git`/`.env` paths, and credential deny lists before planning.
- **A strict content security policy** limits the UI WebView to its own bundled scripts, styles and fonts (`connect-src` has no external origins).

These properties are covered by tests in `crates/core` (see `tests/claude_fixture.rs`, `tests/claude_delete.rs`, `tests/claude_v2.rs`, `src/mask.rs`, `src/host.rs`).

## What it does not protect against

- Other software on your machine. agentropy reads the same files any program running as you can read.
- Secrets in places the masking does not recognise, for example a key pasted into a Markdown memory file or into a hook command. Markdown is shown as written.
- What is in the trash. Copies are ordinary files under agentropy's data folder (`%LOCALAPPDATA%\agentropy`, `~/Library/Application Support/agentropy` or `~/.local/share/agentropy`), with the same protection as the originals. Transcripts there can contain anything the session saw.
- Changes Claude Code makes by itself. A session that is still running can write a purged project's list entry back.
- A session that is open without being registered and has been idle for more than two minutes. Open sessions are found through the files Claude Code keeps in `~/.claude/sessions`, whose format is not documented; the two-minute rule is the fallback. Deleting such a session moves its transcript away while Claude Code still holds it.
- Other records of a deleted session. Prompts typed in it stay in `history.jsonl`, and the Claude desktop app keeps its own list entry for sessions started there.
- Unsigned installers: until builds are signed, verify downloads against the checksums published with each release.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use the repository's private vulnerability reporting ("Report a vulnerability" under the Security tab) and include steps to reproduce. Remove real tokens, transcripts and account details from anything you send.
