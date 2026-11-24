# Adding a provider

A provider teaches agentropy about one tool. There are two ways to write one, and the first is almost always the right one.

Before writing code, add the tool's storage layout to [storage-layouts.md](storage-layouts.md), with a source for every path. Guessing paths is how adapters break.

## 1. Describe the tool

Most of what an AI coding tool keeps on disk has one of a few forms: a folder per skill, a file per subagent or command, a memory file, a list of MCP servers or of hooks inside a settings document. The **kit** (`crates/core/src/providers/kit/`) knows these forms. A provider says *where* its tool keeps them and gets the rest: the scan, the reading, the plans that create, change, copy and remove, the hand-over to other tools, what a plan may touch, and the fingerprint that notices changes.

`providers/codex/mod.rs` is the example to copy. It is a list of places:

```rust
Kit {
    provider: "codex",
    name: "Codex",
    places: vec![
        place(Kind::Skill, Scope::User, at(agents.join("skills")), Shape::Skills).for_new(),
        place(Kind::Skill, Scope::Project, At::InProject(".agents/skills"), Shape::Skills).for_new(),
        place(Kind::Agent, Scope::User, at(home.join("agents")), Shape::Files { extension: "toml", depth: 1 }).for_new(),
        place(Kind::Memory, Scope::Project, At::InProject("AGENTS.md"), Shape::File).for_new(),
        place(Kind::McpServer, Scope::User, at(home.join("config.toml")), Shape::Servers(&mcp::CODEX)).for_new(),
        place(Kind::Hook, Scope::User, at(home.join("hooks.json")), Shape::Hooks(&hooks::CODEX)).for_new(),
        // ...
    ],
    roots: vec![home.clone()],
    session_roots: vec![(home.join("sessions"), 3)],
    hook_note: Some("..."),
    rule_note: None,
}
```

| Part | What it says |
|---|---|
| `Place` | One kind of item, at one scope, in one place: a path on the machine (`At::Path`) or the same path inside every project (`At::InProject`). `for_new()` marks where new items of that kind and scope are written. `readers` names the surfaces that read it. |
| `Shape` | How the place is read: `Skills` (a folder of skill folders), `Files` (one file an item, Markdown or TOML), `File` (one file that is one item), `Servers` and `Hooks` (entries of a JSON or TOML document), `Settings`. |
| `mcp::Flavor`, `hooks::Flavor` | What the tool calls things inside a settings document: the key its servers are listed under, its word for a remote address, its hook events, whether a timeout counts seconds or milliseconds. Add a constant for a tool whose words are new. |
| `roots` | The tool's own data folders. Plans may write there. |
| `session_roots` | Where sessions are kept, for the fingerprint: a session that grows is not a change, one that appears is. |

Then implement `Tool` (`kit/tool.rs`): `info`, `detect`, `kit`, how well sessions can be read, and `scan_own` for what is the tool's own: the projects it has worked in (`found.note_project`), its sessions (`pager::session_entity`), its plugins. A session reader turns a transcript into `pager::Entries` (`prompt`, `said`, `tool`, `result`, `thinking`, `done`, `used`); masking, shortening and paging are done for it. Wrap the tool in `Described` and register it in `Registry::builtin()`.

Detection must look for something that is the tool's alone. Two tools can share a folder (`~/.gemini` was Gemini CLI's and is Antigravity's): the folder says nothing by itself, and a tool that is not installed is not scanned at all.

## 2. Or implement the interface yourself

The Claude provider (`providers/claude/`) does, because Claude Code changes much of its state through its own command. The interface:

```rust
pub trait Provider: Send + Sync {
    fn info(&self) -> ProviderInfo;                 // id, name, surfaces
    fn detect(&self, host: &Host) -> Detection;     // what is installed, and where
    fn capabilities(&self) -> Capabilities;         // per kind: read / create / edit / delete; hook events
    fn scan(&self, host: &Host, request: &ScanRequest) -> Scan;
    fn scan_projects(&self, host: &Host, projects: &[String]) -> Scan;     // inside the project folders any tool knows
    fn read(&self, host: &Host, entity: &Entity, page: Page) -> Result<Body, ReadError>;
    fn read_session(&self, host: &Host, entity: &Entity, from: SessionFrom) -> Result<SessionPage, ReadError>;
    fn mcp_draft(..) -> Result<McpEditDraft, ReadError>;                    // what the edit forms start from
    fn hook_draft(..) -> Result<HookInput, ReadError>;
    fn plan(&self, host: &Host, change: &Change, entities: &[Entity]) -> Result<ChangePlan, PlanError>;
    fn export(&self, host: &Host, entity: &Entity, entities: &[Entity]) -> Result<Portable, PlanError>;
    fn import(&self, host: &Host, item: &Portable, landing: Landing, entities: &[Entity]) -> Result<ChangePlan, PlanError>;
    fn owned_paths(&self, host: &Host, entities: &[Entity]) -> OwnedPaths;   // what belongs to the tool; nothing else is ever touched
    fn watch(&self, host: &Host) -> Vec<WatchPath>;
    fn fingerprint(&self, host: &Host, entities: &[Entity]) -> String;
    fn running(&self, host: &Host) -> Vec<RunningInstance> { Vec::new() }
}
```

A tool can have several **surfaces** (Claude: the CLI and the desktop app). List them in `info()` and name the ones that read each item in `Entity::consumers`.

### Handing items to other tools

An item never goes from one tool's form straight into another's. `export` gives it as what it *is* (`transfer::Portable`: a skill folder, a subagent's name, description and instructions, a server's command and values, a hook's moment and command), and `import` writes that in the tool's own place and form. Three tools are three readers and three writers, not six converters. `transfer::plan` routes every change: to the tool an existing item belongs to, to the tool a new item names, and for a copy to another tool through `export` and `import`. The executor is then given what both tools own.

A scan takes two steps. `scan` reads the tool's own data, names the projects it has worked in and looks into those; `scan_projects` is then given the folders the *other* tools named, and lists what the tool's own places hold in them, without reporting the folders as its own projects. A file that belongs to another tool but is read in passing is marked `"guest": true` in its `attrs`: where the other tool is installed, its entity takes the file over and keeps the guest as a reader.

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
