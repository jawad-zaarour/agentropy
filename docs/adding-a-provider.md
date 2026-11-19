# Adding a provider

A provider teaches agentropy about one tool family. The Claude provider (`crates/core/src/providers/claude/`) is the reference; this page describes the shape to copy.

Before writing code, add the tool's storage layout to [storage-layouts.md](storage-layouts.md), with a source for every path. Guessing paths is how adapters break.

## 1. Create the module

```text
crates/core/src/providers/<tool>/
├─ mod.rs        the Provider implementation
├─ layout.rs     every path the provider uses, in one place
└─ scan.rs       the read-only scan
```

Register it in `Registry::builtin()` in `crates/core/src/provider.rs` and declare the module in `providers/mod.rs`.

## 2. Implement the interface

```rust
pub trait Provider: Send + Sync {
    fn info(&self) -> ProviderInfo;                 // id, name, surfaces
    fn detect(&self, host: &Host) -> Detection;     // what is installed, and where
    fn capabilities(&self) -> Capabilities;         // per kind: read / create / edit / delete
    fn scan(&self, host: &Host, request: &ScanRequest) -> Scan;
    fn read(&self, host: &Host, entity: &Entity, page: Page) -> Result<Body, ReadError>;
    fn plan(&self, host: &Host, change: &Change, entities: &[Entity]) -> Result<ChangePlan, PlanError>;
    fn owned_paths(&self, host: &Host, entities: &[Entity]) -> OwnedPaths;   // what belongs to the tool; nothing else is ever touched
    fn watch(&self, host: &Host) -> Vec<WatchPath>;
    fn running(&self, host: &Host) -> Vec<RunningInstance> { Vec::new() }
    fn templates(&self) -> Vec<Template> { Vec::new() }
}
```

A tool family can have several **surfaces** (Claude: the CLI and the desktop app; Antigravity: app, CLI and IDE). List them in `info()` and name the ones that read each item in `Entity::consumers`.

## 3. Follow the rules

| Rule | Why |
|---|---|
| Reach the machine only through `Host`: `host.home`, `host.env(..)`, `host.read_text(..)`, `host.read_json(..)`, `host.project_dir(..)`, `host.process(..)`, `host.run(..)`, `host.run_in(..)`. | Tests swap in a fixture folder, a forced operating system, and stand-ins for processes and programs. |
| `scan` and `read` must not call `host.run`. Only `plan` may, and only to ask a tool what it *would* do. | Looking must never change or start anything. |
| To change something, return a `ChangePlan`. Prefer the tool's own command: `Backup` what it will remove, then `RunTool` (with `cwd` when the command acts on "the project you are in"). Where the tool has no command and documents its files as safe to remove or edit, use `Trash`, `CreateDir`, `CopyTree`, or atomic `Write` (with `before_hash` for edits). Refuse (`PlanError::Blocked`) when the tool is using the data. | The executor makes the copies first and is the only thing that acts. |
| When the tool's command removes a value from inside a file (one server from a settings file), add `KeepValue` with the file, the JSON pointer and the tool's command that puts the value back (`undo`). Use `VALUE_ARG` where the value goes. Never put the value itself in the plan; `ChangePlan::redacted()` also masks secret-bearing arguments/JSON before returning plans to the UI. | The plan is shown in the UI and the value can hold secrets. The executor reads it and stores it in the trash; restoring runs `undo`. |
| From `owned_paths`, return only what is the tool's: its data folders (`roots`), and per project that the scan found, the tool's own folder and files there (`roots`, `files`). List under `documents` the files a value may be kept from. Never a whole project folder. | The executor rejects any copy, move or read outside them, whatever a plan says. |
| Refuse what the user cannot really remove, with a reason they can act on (`PlanError::Unsupported`): what a plugin provides, what is synced and would come back, what another tool also reads. | A delete that silently returns, or breaks another tool, costs more trust than a clear no. |
| Never build a path from data without checking it. An id read from a file is used as a folder name only if it is a plain name. | A crafted id such as `..` must not turn into a parent folder. |
| Keep every path in `layout.rs`. | A vendor moving a folder becomes a one-file change. |
| Never fail the scan. Push a `Diagnostic` and continue. | Formats change between releases. |
| Parse tolerantly: ignore unknown keys, treat wrong-typed fields as absent, count what you skipped. | Same reason. |
| Never return a secret. Keep only the *names* of environment variables and headers; mask arguments and URLs with `mask`. | The inventory is serialised to the UI. |
| Derive ids with `kind + normalised path (+ pointer)`, not with the provider name. | A file read by several tools (`~/.agents/skills`, `AGENTS.md`) is then reported once, with all its consumers. |
| Use `paths::project_key` for project paths. | Tools spell the same path differently, even within one tool. |
| Say what cannot be done. Use `Support::No { reason }` and `ReadError::Unsupported`. | The UI shows the reason instead of an empty screen. |

## 4. Test against a fixture

Build a fake home folder under `crates/core/tests/fixtures/<tool>/<case>/` that reproduces the awkward cases you found, then assert on the scan:

```rust
let host = Host::fixture(fixture("basic").join("home"), Os::Windows)
    .with_project("C:\\work\\app", fixture("basic").join("projects").join("app"));
let inventory = scan_all(&Registry::builtin(), &host, &ScanRequest::default());
```

Forcing `Os::Windows` (or `Linux`, `MacOs`) makes the same assertions hold on every CI runner. Include at least:

- a secret in configuration, with an assertion that it appears nowhere in the serialised inventory;
- a credential file, with an assertion that no item points at it;
- one malformed or unexpected input per parser.

Fixtures must be invented data. Never copy real transcripts or configuration into the repository.

## 5. Report relations, so the map can draw them

The MAP screen is built from what the scan returns. Nothing in it is specific to one tool.

| What | How to report it |
|---|---|
| An item belongs to a project | Set `Entity::project` to the project's key. The project itself is an item of kind `Project` with the same key |
| An item applies everywhere | Leave `project` empty and use scope `User` or `Managed` |
| A plugin or extension provides an item | Push an `Edge` with `Relation::Provides` from the plugin to the item |
| A session used an item | Add a list to the session's `attrs`: `usedSkills`, `usedMcpServers`, `usedAgents` or `usedPlugins`. Each entry is `{ "name", "count", "id" }`, where `id` is the item's id, or `null` when there is no local item (add `"builtIn": true` for something that ships with the tool). Also push an `Edge` with `Relation::Uses` for each entry that has an id |

Only report usage the tool really records. If it records none, leave the lists out and the map simply shows no "used" branches for that tool.

## 6. Check it on a real machine

```sh
cargo run -p agentropy-core --example scan_summary
```

This prints counts, sizes and diagnostics only. Compare them with what the tool itself reports.
