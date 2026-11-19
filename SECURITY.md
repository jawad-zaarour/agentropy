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
- **Two kinds of change exist**, and neither rewrites a file:
  - *Deleting a session* moves its transcript, its companion folder and its checkpoint snapshots into agentropy's trash. No program is run.
  - *Deleting a project's records* runs Claude Code's own `claude purge <path>`, after showing that command's dry-run output. Before the purge, the transcript folders and checkpoint snapshots it will remove are copied into the trash and the copy is verified; if the copy fails, nothing is removed.
- **Every change needs an explicit confirmation** of a plan that lists the steps and the files involved.
- **Confined to the tool's own folder.** The executor refuses to copy or move anything outside Claude Code's data folder (`~/.claude`), including paths that climb out with `..`. Project folders and `~/.claude.json` are outside it. Session ids are used as folder names only when they are plain names.
- **Refusals.** A session that is registered as open, or whose transcript was written to in the last two minutes, cannot be deleted. A project with an open session cannot be deleted. When a project's transcript folder is shared with another project, the user must type the project name.
- **A failed move is undone.** If one file of a session cannot be moved, the files already moved are put back.
- **The project's own folder is never involved.** Only Claude Code's records about it are.
- **Copies expire after 30 days.**
- **The UI cannot choose what runs.** It sends an item id to get a plan, and a plan id to apply it. Paths, programs and arguments are decided in the core, and a plan can be applied once.
- **Restoring never overwrites.** An item whose original path is occupied stays in the trash.

**Always**

- **No network.** The desktop shell registers no HTTP, shell or file-system plugins.
- **A strict content security policy** limits the UI to its own bundled scripts, styles and fonts.

These properties are covered by tests in `crates/core` (see `tests/claude_fixture.rs`, `tests/claude_delete.rs`, `src/mask.rs`, `src/host.rs`).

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
