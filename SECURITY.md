# Security

agentropy reads files that can hold sensitive material: conversation transcripts, configuration with API keys, and account state. This page says what it does with them and how to report a problem.

## What the app guarantees today

- **No writes.** The only component allowed to change files (`safety::Executor`) refuses every request in this version.
- **No network.** The desktop shell registers no HTTP, shell or file-system plugins. The UI can call two commands, `scan` and `read_entity`, and it passes an item id, never a path.
- **Credential files are never opened.** `.credentials.json`, `oauth_creds.json`, `auth.json`, OAuth token caches, `.env`, key files (`.key`, `.pem`, `.age`, `.p12`, `.pfx`) and IDE lock files are refused by `Host::read_text` before any disk access. The Claude desktop app's `config.json` (an OAuth token cache) is never read.
- **Secrets are masked before display.** JSON is never shown raw: values under `env` and `headers`, values of secret-named keys, token-like strings, secret-looking command arguments, and URL credentials and query strings are replaced.
- **Account state is listed, not shown.** `~/.claude.json` appears in the inventory with its size, and its content is refused.
- **A strict content security policy** limits the UI to its own bundled scripts, styles and fonts.

These properties are covered by tests in `crates/core` (see `tests/claude_fixture.rs`, `src/mask.rs`, `src/host.rs`).

## What it does not protect against

- Other software on your machine. agentropy reads the same files any program running as you can read.
- Secrets in places the masking does not recognise, for example a key pasted into a Markdown memory file or into a hook command. Markdown is shown as written.
- Unsigned installers: until builds are signed, verify downloads against the checksums published with each release.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use the repository's private vulnerability reporting ("Report a vulnerability" under the Security tab) and include steps to reproduce. Remove real tokens, transcripts and account details from anything you send.
