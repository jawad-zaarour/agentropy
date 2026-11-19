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
- **One kind of change exists:** deleting Claude Code's records of a project. agentropy does not edit Claude Code's files. It runs Claude Code's own `claude purge <path>`, after showing that command's dry-run output and getting an explicit confirmation.
- **A copy first.** Before the purge, the transcript folders and checkpoint snapshots it will remove are copied into agentropy's trash and the copy is verified. If the copy fails, nothing is removed. Copies expire after 30 days.
- **Refusals.** A project with an open Claude Code session cannot be deleted. A plan that names a folder outside Claude Code's own data folder is rejected. When the transcript folder is shared with another project, the user must type the project name.
- **The project's own folder is never involved.** Only Claude Code's records about it are.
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
- Unsigned installers: until builds are signed, verify downloads against the checksums published with each release.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use the repository's private vulnerability reporting ("Report a vulnerability" under the Security tab) and include steps to reproduce. Remove real tokens, transcripts and account details from anything you send.
