# Storage layouts

Where each supported AI coding tool keeps its configuration and data on disk. This is the reference that provider authors code against. Researched 2026-11-19; the sections on Codex, Gemini CLI and Antigravity were checked again on 2026-11-24, against the vendors' pages and against files the tools had written, while their providers were built.

## How to read this document

**Evidence tags**

| Tag | Meaning |
|---|---|
| [D] | Official vendor documentation |
| [S] | Official source code (docs-grade, but can change without notice) |
| [O] | Observed read-only on one Windows 11 machine, November 2026 (structure only) |
| [3P] | Third-party tool, issue or post; treat as unverified |

**Conventions**

- `~` means `%USERPROFILE%` on Windows and `$HOME` on macOS and Linux. When a path is given once, it is the same under home on all three OSes.
- `<proj>` is a project's root folder.
- Key and field names are listed without values.
- "Heuristic" means the signal can be wrong or stale and must be shown to the user as such.

**Versions observed [O]**

| Tool | Version |
|---|---|
| Claude Code CLI (native install) | 2.1.325–2.1.328 |
| Claude desktop (Windows MSIX) | 5.11492.5.0 |
| Gemini CLI | 0.59.0 |
| Antigravity App | 2.11.0 |
| Antigravity IDE | 2.5.5 (VS Code 1.107 base) |
| Antigravity CLI (`agy`) | 1.x (exact version not read) |
| Codex CLI | 0.164.0 |

**Rules that apply to every provider**

1. Never fail a whole scan because one file is malformed or has an unknown shape. Record a diagnostic and continue.
2. Never decode a folder name to recover a project path when the path is stored inside the data.
3. Never read, display, copy, index or back up a file on a tool's deny list.
4. Open another tool's SQLite database read-only, and never write to it.
5. Treat the last line of an append-only log as possibly half-written.

---

## 1. Claude Code

Root: `~/.claude/` plus the sibling file `~/.claude.json`. Claude Code's own files sit at the same path under home on all three OSes; only the managed tier differs.

### 1.1 Settings

| Data kind | Path(s) per OS | Format | Scope | Evidence | Notes |
|---|---|---|---|---|---|
| User settings | `~/.claude/settings.json` | Strict JSON (no comments, no trailing commas) | user | [D][O] | Observed keys: `model`, `enabledPlugins`, `extraKnownMarketplaces`, `effortLevel`, `modelSettings`, `autoUpdatesChannel`, `tui`, `voice`, `theme`, `editorMode`, `agentPushNotifEnabled`, `autoMode`, `voiceEnabled` |
| Shared project settings | `<proj>/.claude/settings.json` | JSON | project | [D] | Read from the session's primary working directory |
| Local project settings | `<proj>/.claude/settings.local.json` | JSON | local | [D] | In a git repo it is read and written at the repo root, except on Windows, where it stays next to `.claude/settings.json`. Claude Code adds `**/.claude/settings.local.json` to the global git excludes |
| Managed settings file | Windows `C:\Program Files\ClaudeCode\managed-settings.json`; macOS `/Library/Application Support/ClaudeCode/managed-settings.json`; Linux and WSL `/etc/claude-code/managed-settings.json`. Optional `managed-settings.d/*.json`, merged alphabetically | JSON | managed | [D] | The legacy `C:\ProgramData\ClaudeCode\` is not read. Read-only for agentropy |
| OS policy | Windows `HKLM\SOFTWARE\Policies\ClaudeCode`, value `Settings` (REG_SZ or REG_EXPAND_SZ holding JSON), with `HKCU` as a lower-priority fallback; macOS managed-preferences domain `com.anthropic.claudecode`; Linux none | JSON string / plist | managed | [D] | Checked every 30 minutes. `HKCU` applies only when no admin source is present |
| Server-managed cache | `~/.claude/remote-settings.json`, `~/.claude/policy-limits.json` (+ `.stamp.json`) | JSON | managed | [D] | Fetched at startup, then hourly. Absent on the observed machine |
| Global config and app state | `~/.claude.json` (or `$CLAUDE_CONFIG_DIR/.claude.json`) | JSON | global | [D][O] | See 1.2 |
| Legacy config name | `~/.claude/.config.json` | JSON | global | [D] | If both files exist, `.config.json` wins |
| Backups of `~/.claude.json` | `~/.claude/backups/.claude.json.backup.<epoch-ms>`, `.claude.json.corrupted.<ts>` | JSON copies | global | [D][O] | The five newest are kept |
| Credentials | Windows and Linux `~/.claude/.credentials.json`; macOS Keychain, falling back to the file | JSON | global | [D][O] | Deny list. Top-level keys `claudeAiOauth`, `mcpOAuth` |
| Keybindings | `~/.claude/keybindings.json` | JSON: `$schema`, `$docs`, `bindings[]` of `{context, bindings}` | user | [D] | Hot-reloaded |
| Themes | `~/.claude/themes/*.json` | JSON (`base`, `overrides`) | user | [D] | Selecting one stores `custom:<slug>` |
| Status line | `statusLine` key in any settings file | `{type: "command", command, padding, refreshInterval}` | any | [D] | Receives JSON on stdin (`session_id`, `transcript_path`, `cwd`, `workspace`, `model`, ...) |

**Precedence**, highest first [D]: managed, then `--settings`, then project local, then project shared, then user. List-valued keys such as `permissions.allow` merge across files. Environment variables are not a level; each has its own rule.

**Environment variables and settings that relocate storage** [D]

| Name | Effect |
|---|---|
| `CLAUDE_CONFIG_DIR` | Moves all of `~/.claude` plus `.claude.json`, `.credentials.json` and the IDE lock directory. Can be set in the shell, user settings or managed settings; ignored in project and local settings |
| `CLAUDE_CODE_PROJECT_DIR_NAME` | Pins the `projects/<name>` folder name. Works only together with `CLAUDE_CONFIG_DIR` |
| `CLAUDE_CODE_PLUGIN_CACHE_DIR` | Moves the plugins root |
| `CLAUDE_CODE_PLUGIN_SEED_DIR`, `CLAUDE_CODE_PLUGIN_DIRS` | Add plugin sources |
| `CLAUDE_CODE_TMPDIR` | Moves the temp, scratchpad and images tree |
| `CLAUDE_CODE_DEBUG_LOGS_DIR` | Sets the debug log path (default `~/.claude/debug/<session-id>.txt`) |
| `CLAUDE_CODE_SKIP_PROMPT_HISTORY`, `--no-session-persistence` | Suppress transcript and history writes |
| Setting `autoMemoryDirectory` | Moves auto memory |
| Setting `plansDirectory` | Moves plan files |

Claude Code sets these inside its own child processes: `CLAUDECODE=1`, `CLAUDE_CODE_CHILD_SESSION=1`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_JOB_DIR`.

### 1.2 `~/.claude.json`

Claude Code writes this file for itself [D]. Only twelve "global config" keys are documented; everything else below is observed.

- **Documented global config keys [D]:** `autoConnectIde`, `autoInstallIdeExtension`, `claudeInChromeDefaultEnabled`, `copyFullResponse`, `copyOnSelect`, `defaultToAgentsView`, `diffTool`, `externalEditorContext`, `leftArrowOpensAgents`, `permissionExplainerEnabled`, `prStatusFooterEnabled`, `teammateDefaultModel`.
- **Observed top level [O]:** about 95 keys. Notable: `projects`, `mcpServers`, `oauthAccount`, `userID`, `machineID`, `installMethod`, `githubRepoPaths`, `skillUsage`, `pluginUsage`, `agentLastUsed`, `claudeAiMcpEverConnected`, `mcpNeedsAuthNoticed`, `cachedFeatureFlags`, `cachedGrowthBookFeatures`, many other `cached*` keys, and tip and upsell counters.
- **Sensitive keys:** `oauthAccount` (account and organisation identifiers, email), `userID`, `machineID`, and the per-project `lastSessionFirstPrompt` (prompt text). Never display these.
- **`projects` map [D][O]:** keyed by absolute project path. On Windows the keys mix `C:/...` and `C:\...`; some pairs are the same folder once normalised. Per-project keys observed:
  - Trust and tools: `hasTrustDialogAccepted`, `allowedTools`
  - MCP: `mcpServers`, `enabledMcpjsonServers`, `disabledMcpjsonServers`, `disabledMcpServers`, `mcpContextUris`
  - Memory imports: `hasClaudeMdExternalIncludesApproved`, `hasClaudeMdExternalIncludesWarningShown`
  - Last-session state: `lastSessionId`, `lastSessionFirstPrompt`, `lastSessionModified`, `lastCost`, `lastDuration`, `lastAPIDuration*`, `lastTotal*Tokens`, `lastModelUsage`, `lastSessionMetrics`, `lastLinesAdded`, `lastLinesRemoved`, `lastGracefulShutdown`, `lastVersionBase`, `lastFps*`
  - Other: `exampleFiles`

### 1.3 Memory

| Data kind | Path(s) per OS | Format | Scope | Evidence | Notes |
|---|---|---|---|---|---|
| Managed CLAUDE.md | Windows `C:\Program Files\ClaudeCode\CLAUDE.md`; macOS `/Library/Application Support/ClaudeCode/CLAUDE.md`; Linux `/etc/claude-code/CLAUDE.md` | Markdown | managed | [D] | |
| User CLAUDE.md | `~/.claude/CLAUDE.md` | Markdown | user | [D] | |
| User rules | `~/.claude/rules/**/*.md` | Markdown, optional `paths:` frontmatter | user | [D] | |
| Project CLAUDE.md | `<proj>/CLAUDE.md` or `<proj>/.claude/CLAUDE.md` | Markdown | project | [D] | Files in the cwd and every parent load at launch; subdirectory files load on demand. `AGENTS.md` is read when no CLAUDE.md exists |
| Local CLAUDE.md | `<proj>/CLAUDE.local.md` | Markdown | local | [D] | Created by hand |
| Project rules | `<proj>/.claude/rules/**/*.md` (recursive) | Markdown, `paths:` globs | project | [D] | Rules without `paths` load at launch; symlinks supported |
| Auto memory | `~/.claude/projects/<project>/memory/MEMORY.md` plus topic `*.md` files | Markdown; topic files carry YAML frontmatter | per repo | [D][O] | First 200 lines or 25 KB of MEMORY.md load each session. `<project>` is derived from the git repo, so all worktrees share one folder. Never removed by the age-based cleanup |
| Subagent memory | `~/.claude/agent-memory/<agent>/`, `<proj>/.claude/agent-memory/<agent>/`, `<proj>/.claude/agent-memory-local/<agent>/` | MEMORY.md + topic files | user / project / local | [D] | |

- **Imports [D]:** `@path` inside CLAUDE.md, relative to the importing file; absolute and `~` paths allowed; at most 4 hops. Imports inside code spans are skipped.
- **Limits [D]:** a CLAUDE.md over 4 MiB is skipped; HTML block comments are stripped; the `claudeMdExcludes` setting excludes files.
- **Unconfirmed:** whether the auto-memory `<project>` folder name is encoded exactly like transcript folders.

### 1.4 Skills, commands, subagents and related files

| Data kind | Path(s) per OS | Format | Scope | Evidence | Notes |
|---|---|---|---|---|---|
| Personal skills | `~/.claude/skills/<name>/SKILL.md` + supporting files | Markdown + YAML frontmatter | user | [D][O] | |
| Synced claude.ai skills | `~/.claude/skills/synced/`; removed ones move to `~/.claude/skills/.trash/` | as above | account | [D][O] | |
| Project skills | `<proj>/.claude/skills/<name>/SKILL.md`, also nested and parent directories, and `--add-dir` directories | as above | project | [D] | |
| Managed skills | `<managed dir>/.claude/skills/<name>/` | as above | managed | [D] | The docs give only the Linux example (`/etc/claude-code/.claude/skills/`); Windows and macOS equivalents are inferred |
| Plugin skills | `<plugin>/skills/<name>/SKILL.md` | as above | plugin | [D] | Invoked as `/plugin:skill` |
| Skills-directory plugin | `~/.claude/skills/<dir>/.claude-plugin/plugin.json` | plugin | user / project | [D] | Plugin id `<name>@skills-dir` |
| Legacy commands | `~/.claude/commands/*.md`, `<proj>/.claude/commands/*.md` | Markdown + YAML | user / project | [D] | Same frontmatter as skills minus `name` and `paths`. A skill with the same name wins |
| Subagents | `~/.claude/agents/*.md`, `<proj>/.claude/agents/*.md`, `<plugin>/agents/`, managed, `--agents` JSON flag | Markdown + YAML | see precedence | [D] | Hot-reloaded |
| Output styles | `~/.claude/output-styles/*.md`, `<proj>/.claude/output-styles/*.md`, plugin `output-styles/` | Markdown + YAML (`name`, `description`, `keep-coding-instructions`, `force-for-plugin`) | user / project / plugin | [D] | Read at startup only; selected with the `outputStyle` key |
| Workflows | `~/.claude/workflows/*.js`, `<proj>/.claude/workflows/*.js` | JavaScript | user / project | [D] | |
| Plans | `~/.claude/plans/<slug>.md` | Markdown | user | [D][O] | |

- **Skill frontmatter fields [D]:** `name`, `description`, `when_to_use`, `argument-hint`, `arguments`, `disable-model-invocation`, `user-invocable`, `allowed-tools`, `disallowed-tools`, `model`, `effort`, `context`, `agent`, `background`, `hooks`, `paths`, `shell`, `metadata`, `license`, `compatibility`. Non-standard fields also occur in the wild [O]: `triggers`, `authors`, `version`. Keep unknown fields when editing.
- **Subagent frontmatter fields [D]:** `name`, `description`, `tools`, `disallowedTools`, `model`, `permissionMode`, `maxTurns`, `autoCompactWindow`, `skills`, `mcpServers`, `hooks`, `memory`, `background`, `effort`, `isolation`, `color`, `initialPrompt`, `omitClaudeMd`, `experimental`.
- **Subagent precedence [D]:** managed > `--agents` > project > user > plugin.

### 1.5 Hooks

| Where configured | Path | Evidence | Notes |
|---|---|---|---|
| Settings files | `hooks` key in user, project, local and managed settings | [D] | Edits are picked up by the file watcher. `disableAllHooks` and `allowManagedHooksOnly` exist |
| Plugin | `<plugin>/hooks/hooks.json` (wrapped in a top-level `hooks` key), or the `hooks` field of `plugin.json` | [D] | Disk changes reach a session only after `/reload-plugins` |
| Skill frontmatter | `hooks:` in SKILL.md | [D] | Active for the rest of the session once the skill is invoked |
| Subagent frontmatter | `hooks:` in `agents/*.md` | [D] | Ignored for plugin subagents |
| Agent SDK | In-process callbacks | [D] | Not on disk |

Entries merge across levels.

**Schema [D]**

```json
{"hooks": {"<Event>": [{"matcher": "...", "hooks": [{"type": "command", "...": "..."}]}]}}
```

| Handler `type` | Fields |
|---|---|
| all | `type`, `if`, `timeout`, `statusMessage`, `once` |
| `command` | `command`, `args`, `async`, `asyncRewake`, `shell` (bash or powershell), `onFailure` |
| `http` | `url`, `headers`, `allowedEnvVars`, `onFailure` |
| `mcp_tool` | `server`, `tool`, `input` |
| `prompt`, `agent` | `prompt`, `model` |

**Events (33) [D]:** `SessionStart`, `Setup`, `SessionEnd`, `UserPromptSubmit`, `UserPromptExpansion`, `Stop`, `StopFailure`, `PreToolUse`, `PermissionRequest`, `PermissionDenied`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `SubagentStart`, `SubagentStop`, `TaskCreated`, `TaskCompleted`, `TeammateIdle`, `PreCompact`, `PostCompact`, `PreModelSwitch`, `PostModelSwitch`, `Elicitation`, `ElicitationResult`, `InstructionsLoaded`, `ConfigChange`, `CwdChanged`, `DirectoryAdded`, `FileChanged`, `WorktreeCreate`, `WorktreeRemove`, `Notification`, `MessageDisplay`.

**Hook input fields [D]:** `session_id`, `prompt_id`, `transcript_path`, `cwd`, `scratchpad_dir`, `permission_mode`, `effort`, `hook_event_name`, plus `agent_id` and `agent_type` in subagents.

### 1.6 MCP servers

| Source | File and JSON path | Scope | Evidence | Notes |
|---|---|---|---|---|
| Local | `~/.claude.json` → `projects["<abs path>"].mcpServers` | local | [D] | |
| User | `~/.claude.json` → top-level `mcpServers` | user | [D][O] | The docs name the file but not the key; the key is observed |
| Project | `<proj>/.mcp.json` → `mcpServers` | project | [D] | Needs approval. Max 2 MiB |
| Approval of `.mcp.json` servers | Settings keys `enableAllProjectMcpServers`, `enabledMcpjsonServers`, `disabledMcpjsonServers`; also stored per project in `~/.claude.json` | local | [D][O] | |
| Per-project on/off toggles | `~/.claude.json` → `projects[].disabledMcpServers` / `enabledMcpServers` | local | [D] | Separate from the `.mcp.json` approval lists |
| Managed, exclusive | `managed-mcp.json` in the managed directory (see 1.1) → `mcpServers` | managed | [D] | When present, users cannot add other servers |
| Managed, additive | `managedMcpServers` key in managed settings (http and sse only) | managed | [D] | Plus `allowedMcpServers`, `deniedMcpServers`, `allowManagedMcpServersOnly` |
| Plugin | `<plugin>/.mcp.json`, or `mcpServers` in `plugin.json` | plugin | [D] | Bundles unpack to `~/.claude/plugins/mcpb/` |
| Per session | `--mcp-config <file or json>`, `--strict-mcp-config` | session | [D] | Not on disk |
| claude.ai connectors | Fetched from the account | account | [D][O] | Local traces only: `claudeAiMcpEverConnected[]`, `mcpNeedsAuthNoticed[]` in `~/.claude.json`, and `~/.claude/mcp-needs-auth-cache.json` |
| OAuth tokens | Windows: `~/.claude/.credentials.json` → `mcpOAuth` | — | [D][O] | Deny list |
| MCP server logs | Windows `%LOCALAPPDATA%\claude-cli-nodejs\Cache\<encoded-cwd>\mcp-logs-<server>\<timestamp>.jsonl`; macOS `~/Library/Caches/claude-cli-nodejs`; Linux `~/.cache/claude-cli-nodejs` | JSONL | — | [O][3P] | Not documented. The macOS and Linux paths were not checked |

- **Collision order [D]:** managed > local > project > user > plugin > claude.ai connectors. The whole entry from the winning source is used; fields are never merged.
- **Entry schema [D]:** `type` (`stdio` when absent, `http` / `streamable-http`, `sse`, `ws`, `sdk`), `command`, `args`, `env`, `url`, `headers`, `headersHelper`, `oauth{clientId, callbackPort, authServerMetadataUrl, scopes}`, `timeout`, `alwaysLoad`. `${VAR}` and `${VAR:-default}` expand in `command`, `args`, `env`, `url`, `headers`.
- **Secrets:** `env` and `headers` values often hold tokens. Mask them by default.
- **Not a documented location [O]:** a `~/.claude/.mcp.json` can exist; it would only load when Claude Code is launched inside `~/.claude`.
- **Removing and re-adding [D][O]:** `claude mcp remove <name> -s user|local|project` and `claude mcp add-json -s <scope> <name> <json>` (Claude Code 2.1.328). Observed: `local` and `project` act on the project of the folder the command is started in, and only from exactly that folder; from a subfolder or anywhere else the answer is `No MCP server named "<name>" in <scope> scope` with exit code 1. `add-json` answers `MCP server <name> already exists in <scope> config` (exit code 1) when the name is taken. Removing the last server leaves `.mcp.json` in place with an empty `mcpServers`. `add-json` can read the JSON from stdin (`-`), but refuses that when it is started from inside a Claude Code session, so agentropy passes the JSON as an argument. There is no dry run for either command.

### 1.7 Plugins

Root: `~/.claude/plugins/`.

| Data kind | Path under the plugins root | Format | Evidence | Notes |
|---|---|---|---|---|
| Install records | `installed_plugins.json` | JSON | [D][O] | Shape: `{version: 2, plugins: {"<name>@<marketplace>": [{scope, installPath, version, installedAt, lastUpdated, gitCommitSha}]}}`, an array per id |
| Known marketplaces | `known_marketplaces.json`, `known_marketplaces_claudeai.json` | JSON | [D][O] | Entry: `{source: {source, repo}, installLocation, lastUpdated}` |
| Plugin cache | `cache/<marketplace>/<plugin>/<version>/` | files | [D] | This directory is `${CLAUDE_PLUGIN_ROOT}`. Old versions get an `.orphaned_at` marker and are deleted 14 days later |
| Marketplace clones | `marketplaces/<name>/` | git / files | [D] | |
| Plugin data | `data/<plugin-id>/` | files | [D] | `${CLAUDE_PLUGIN_DATA}`. Deleted on the last uninstall |
| Other documented | `synced/`, `.trash/`, `mcpb/`, `flagged-plugins.json`, `installed_plugins.set-aside.*`, `*.unreadable.*.kept` | | [D] | |
| Undocumented extras | `plugin-catalog-cache.json`, `plugin-directory-cache-v2.json`, `.last_inuse_sweep`, `store/`, `.in_use/<pid>` markers inside cache directories | | [O] | |

- **Enabled state [D]:** `enabledPlugins: {"<name>@<origin>": true or false}` in user, project, local, `--settings` or managed settings. For each id, the highest-precedence source that mentions it wins. Origins: `@<marketplace>`, `@inline`, `@skills-dir`, `@synced`.
- **Install scope writes to [D]:** user → `~/.claude/settings.json`; project → `<proj>/.claude/settings.json`; local → `<proj>/.claude/settings.local.json`.
- **Marketplaces [D]:** declared in `extraKnownMarketplaces`. Plugin option values go in `pluginConfigs`.
- **Plugin layout [D]:** `.claude-plugin/plugin.json` (`name`, `description`, `version`, `author`), `skills/`, `commands/`, `agents/`, `hooks/hooks.json`, `.mcp.json`, `.lsp.json`, `output-styles/`, `workflows/`, `themes/`, `monitors/monitors.json`, `bin/`. Marketplace catalog: `.claude-plugin/marketplace.json`.
- A project's `.claude/plugins/` folder is not scanned [D].

### 1.8 Sessions and history

| Data kind | Path | Format | Evidence | Notes |
|---|---|---|---|---|
| Transcript | `~/.claude/projects/<encoded-cwd>/<session-uuid>.jsonl` | JSONL | [D] | The record format is internal and changes between versions |
| Set-aside transcripts | `<session>.orphaned-<ts>-<suffix>.jsonl`, `<session>.jsonl.superseded-<ts>` | JSONL | [D] | Not shown in the session picker |
| Subagent transcripts | `<encoded-cwd>/<session>/subagents/agent-<id>.jsonl` | JSONL | [D] | Lines carry `agentId` and `isSidechain: true` |
| Subagent metadata | `<encoded-cwd>/<session>/subagents/agent-<id>.meta.json` | JSON | [O] | Undocumented. Keys: `agentType`, `isBuiltIn`, `description`, `toolUseId`, `spawnDepth`, `finished`, ... |
| Usage marks | Fields on `assistant` lines of a transcript: `attributionSkill`, `attributionMcpServer`, `attributionMcpTool`, `attributionPlugin` | strings | [O] | Undocumented. They name what the line belongs to. See "What a session used" below |
| Session sidecars | `<session>/tool-results/`, `<session>/mcp-tasks/` | files | [D] | Large spilled outputs and MCP images |
| Custom title sidecar | `<session>/custom-title.json` | JSON `{customTitle}` | [O] | Undocumented |
| Prompt history | `~/.claude/history.jsonl` | JSONL | [D][O] | Fields: `display`, `pastedContents`, `timestamp` (epoch ms), `project`, `sessionId`. `project` uses backslashes on Windows. Not swept |
| Large pastes | `~/.claude/paste-cache/<hash>.txt` | text | [D] | |
| Checkpoints | `~/.claude/file-history/<session-uuid>/<16hex>@v<n>` | raw file copies | [D][O] | Last 100 checkpoints; the file naming is observed |
| Task lists | `~/.claude/tasks/` | | [D] | `todos/` is legacy and no longer written |
| Shell snapshots | `~/.claude/shell-snapshots/snapshot-bash-<ms>-<rand>.sh` | sh | [D][O] | Deleted on clean exit |
| Session environment | `~/.claude/session-env/<session-uuid>/` | | [D] | |
| Other app data | `debug/<session>.txt`, `uploads/<session>/`, `usage-data/`, `feedback-bundles/`, `stats-cache.json`, `cache/changelog.md`, `.last-cleanup` | | [D][O] | |
| Scratchpad | Windows `%TEMP%\claude\<16-char hash>\<session>\scratchpad\`; macOS `/private/tmp/claude-<uid>/...`; Linux `/tmp/claude-<uid>/...` | | [D] | |

**Folder-name encoding [D][O].** `<encoded-cwd>` is the working directory with every character that is not a letter or digit replaced by `-`. Names over 200 characters are truncated and a hash is appended. The encoding is lossy: `C:\a-b`, `C:\a_b` and `C:\a\b` all become `C--a-b`. Not specified: how non-ASCII letters are treated, and which hash is used.

**Session-to-project mapping rule.** Read the `cwd` field on message records. Never decode the folder name. One transcript can contain more than one `cwd`; `relocated` records mark moves. For live sessions use `sessions/<pid>.json` → `cwd`. For desktop Code-tab sessions use the desktop record's `cwd` / `originCwd` (section 2).

**Enumerating projects.** Take the union of:

1. Keys of the `~/.claude.json` `projects` map. These survive the cleanup sweep. Normalise slashes and case on Windows first.
2. `project` values in `history.jsonl`.
3. `cwd` values inside transcripts.
4. Optionally `githubRepoPaths` in `~/.claude.json`.

On the observed machine the three sources disagreed: 27 map entries, 8 transcript folders, 21 distinct history values [O].

**Record types [O]** (field names only; the schema is officially unstable)

| Record `type` | Fields |
|---|---|
| `user` | `uuid`, `parentUuid`, `sessionId`, `timestamp`, `cwd`, `gitBranch`, `version`, `entrypoint` (`cli` or `claude-desktop`), `userType`, `isSidechain`, `isMeta`, `isCompactSummary`, `message{role, content}`, `toolUseResult`, `promptId`, `permissionMode`, `slug`, ... |
| `assistant` | The common fields plus `message{id, model, role, content, stop_reason, usage, ...}`, `requestId`, `requestedModel`, `effort`, `isApiErrorMessage`, ... |
| `system` | `subtype`: `turn_duration`, `stop_hook_summary`, `away_summary`, `compact_boundary` (adds `logicalParentUuid`, `compactMetadata`), `local_command`, `informational`, `permission_retry` |
| `attachment` | `attachment{type}`; about 25 subtypes such as `skill_listing`, `deferred_tools_delta`, `nested_memory`, `edited_text_file`, `task_reminder` |
| Metadata (no `uuid`) | `custom-title{customTitle}`, `ai-title{aiTitle}`, `agent-name`, `last-prompt{lastPrompt, leafUuid}`, `mode`, `permission-mode`, `relocated{relocatedCwd}`, `session-owner{accountUuid, organizationUuid}`, `tools-used`, `cost-state`, `queue-operation`, `bridge-session`, `atis-latch`, `file-history-snapshot{messageId, snapshot, isSnapshotUpdate}`, `file-history-delta`, `api-request`, `api-request-blob`, `api-request-shape` |
| Subagent only | `fork-context-ref{parentSessionId, parentLastUuid}` |

- Content block types: `text`, `thinking`, `tool_use`, `tool_result`, `image`.
- Timestamps are ISO-8601 UTC with milliseconds. `cwd` uses backslashes on Windows.
- Titles come from `custom-title` or `ai-title` records. No `summary` record type was observed, and none is documented.
- `session-owner` holds account identifiers; do not display it.
- Transcripts can include the system prompt and tool definitions [D].

**What a session used [O].** Claude Code 2.1.x marks transcript lines with the skill, MCP server and plugin they belong to, and writes a `.meta.json` beside each subagent transcript. agentropy counts these to show what each session used. None of this is documented, so it is read tolerantly and may stop working in a later release. Names are written in several ways, and a name is matched to a local item the way Claude Code would resolve it:

| Mark | Forms seen | Matched to |
|---|---|---|
| `attributionSkill` | `react-expert`, `figma:figma-use` (`<plugin>:<skill>`) | A skill with that name: the project's own first, then the user's, then a plugin's. A `<plugin>:` prefix selects that plugin's skill |
| `attributionMcpServer` | `postgres`, `plugin:figma:figma` (`plugin:<plugin>:<server>`), `claude.ai Gmail`, a UUID | An MCP server with that name, local scope first. claude.ai connectors and desktop-provided servers have no local file, so they match nothing |
| `attributionPlugin` | `figma` | The installed plugin with that name |
| `agentType` in `agent-<id>.meta.json` | `Explore` with `isBuiltIn: true`, `code-reviewer` with `isBuiltIn: false` | A subagent file with that name. Built-in types match nothing |

Not recorded, so not shown: which commands and hooks ran, and which memory files were loaded. Sessions written before these marks existed show no usage.

**Cleanup [D].** `cleanupPeriodDays` defaults to 30 (minimum 1). The sweep covers transcripts, subagents, tool-results, file-history, plans, debug, paste-cache, session-env, tasks, shell-snapshots and backups. It does not sweep auto memory, `history.jsonl`, `stats-cache.json` or `sessions/`. Desktop and Cowork transcripts are kept at any age unless `desktopSessionCleanupPeriodDays` is set. The last sweep time is in `~/.claude/.last-cleanup` [O].

### 1.9 Running instances

| Signal | Path or command | Status | Evidence | Notes |
|---|---|---|---|---|
| Agent listing | `claude agents --json [--all]` | Official | [D] | Fields: `cwd`, `kind` (interactive or background), `startedAt`, `id`, `state`, `pid`, `status` (busy, waiting, idle), `waitingFor`, `sessionId`, `name`. Not verified: whether invoking it starts a supervisor or shows a trust dialog |
| Session registry | `~/.claude/sessions/<pid>.json` | Heuristic (purpose documented, format not) | [D][O] | Fields: `pid`, `procStart`, `pidDomain`, `sessionId`, `cwd`, `kind`, `entrypoint`, `status`, `waitingFor`, `name`, `nameSource`, `startedAt`, `updatedAt`, `statusUpdatedAt`, `version`, `peerProtocol`, `peerFeatures`, `messagingSocketPath` |
| Session key files | `~/.claude/sessions/<pid>.<sha256>.key` | Ignore | [O] | Undocumented; stale ones occur. Deny list |
| Supervisor state | `~/.claude/daemon.lock`, `daemon.status.json`, `daemon/roster.json`, `daemon.log`, `jobs/<id>/state.json`, `jobs/<id>/timeline.jsonl` | Unstable | [D][O] | Docs: "not a stable interface". These files were stale on the observed machine. Do not treat as authoritative |
| IDE lock | `~/.claude/ide/<port>.lock` | Heuristic | [D] | Contains an auth token. Check existence only; deny list for contents |
| Crash hint | `~/.claude.json` → `projects[].lastGracefulShutdown` | Heuristic | [O] | |
| Plugin in-use markers | `.in_use/<pid>` inside plugin cache directories | Heuristic | [O] | Undocumented |
| Process scan | `claude` executable: native install under `~/.local/bin/`; the desktop app's bundled copy; `node` for npm installs | Heuristic | [O] | Version binaries live under `~/.local/share/claude/versions/<ver>` |

**Recommended detection.** Read `sessions/*.json`, confirm the PID is alive, then confirm the process start time equals `procStart` to guard against PID reuse. Alternatively call `claude agents --json`. Lock files go stale.

**Not feasible:** connecting to the per-session messaging pipe or socket (it needs a token exported only to child processes); discovering desktop sessions through any documented API.

### 1.10 Official machine-readable commands

| Command | Use | Evidence |
|---|---|---|
| `claude plugin list --json [--available] [--data-size]` | Plugin inventory. Always-present fields: `id`, `version`, `scope`, `enabled`, `installPath` | [D] |
| `claude plugin install / uninstall / enable / disable / update --json` | Plugin changes | [D] |
| `claude agents --json [--all]` | Running sessions | [D] |
| `claude auth status` | JSON including `configDirectory` | [D] |
| `claude purge --dry-run` / `--all` | First-party cleanup | [D] |
| `claude mcp add-json`, `claude mcp add`, `claude mcp remove` | MCP changes; these take a config lock | [D] |
| Agent SDK `listSessions()`, `getSessionInfo()`, `getSessionMessages()`, `renameSession()`, `tagSession()`, `forkSession()` | Stored sessions (TypeScript and Python only) | [D] |

There is no documented `claude mcp list --json`.

### 1.11 Live reload

| Area | Behaviour | Evidence |
|---|---|---|
| Settings files | Watched; most edits apply live. `model` and `effortLevel` are read only at start | [D] |
| Skill and agent folders | Watched | [D] |
| Keybindings, themes | Hot-reloaded | [D] |
| Output styles | Read at startup only | [D] |
| Plugins | Changes need `/reload-plugins` | [D] |
| Managed settings | File reloads on change; OS policy every 30 minutes; server-managed hourly | [D] |

### 1.12 Write safety

- **`~/.claude.json` is the main conflict risk.** Claude Code rewrites it constantly while running (observed changing seconds before a check, with five backups rotated in about 15 minutes) [O]. It is written on `/config` changes, folder trust, login and logout, and MCP add and remove [D]. The docs do not say what happens to outside edits made while sessions run; assume a running process can overwrite them. Write it only when no `claude` process is alive, or go through the CLI (`claude mcp add-json`). Replace the file atomically and re-read it immediately before writing.
- **Settings files** are also written by Claude Code itself: `/config`, `/model`, "don't ask again" (to local settings), plugin enable and install, `marketplace add`. Re-read before writing.
- **Plugin records** (`installed_plugins.json`, `known_marketplaces.json`) are rewritten by plugin commands and by background auto-update. Prefer the plugin CLI for changes.
- **Transcripts** are append-only. Live transcripts opened with shared read access without error [O]. Two processes writing the same session can lose messages [D]. Never write to a transcript.
- A file Claude Code cannot parse is copied to `.corrupted.<ts>` and the user is offered a reset [D]. Corrupting a config file is therefore user-visible.

### 1.13 Deny list

Never read values from, display, copy, index or back up:

- `~/.claude/.credentials.json`
- `~/.claude/sessions/*.key`
- `~/.claude/daemon/control.key`, `~/.claude/daemon/pipe.key`
- `~/.claude/ide/*.lock` (contents)
- In `~/.claude.json`: `oauthAccount`, `userID`, `machineID`, and per-project `lastSessionFirstPrompt`
- In transcripts: `session-owner` records
- MCP `env` and `headers` values (mask)

---

## 2. Claude desktop

### 2.1 Storage map

| Data kind | Path(s) per OS | Format | Scope | Evidence | Notes |
|---|---|---|---|---|---|
| App data folder | Windows, documented: `%APPDATA%\Claude` or `%LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Roaming\Claude`. Windows, observed MSIX build: `%LOCALAPPDATA%\Claude-Data\claude_pzs8sxrjxfjjc\`. macOS: `~/Library/Application Support/Claude`. Linux: `~/.config/Claude` (the Linux app is in beta; treat as unverified) | mixed | per install | [D][O][3P] | The `Claude-Data` location is named in no Anthropic doc. On the observed machine `%APPDATA%\Claude` did not exist and the `Packages\...\Roaming\Claude` folder held only a marker file |
| Config file | `claude_desktop_config.json` in the app data folder | JSON | desktop | [D][O] | Documented keys: `mcpServers`, `preferences`. Observed keys: `coworkUserFilesPath`, `preferences` (no `mcpServers`) |
| App config with secrets | `config.json` (+ `.journal` sidecar) in the app data folder | JSON | desktop | [O] | Holds OAuth token-cache keys. Deny list |
| Logs | Windows, documented `%APPDATA%\Claude\logs`; observed `%LOCALAPPDATA%\Claude\logs\`. macOS `~/Library/Logs/Claude`. Linux `~/.config/Claude/logs` | text | — | [D][O] | Files include `main*.log`, `mcp.log`, `mcp-server-<name>.log`, `coworkd.log` |
| Code-tab session records | `<appdata>/claude-code-sessions/<id>/<id>/local_<uuid>.json`, `deleted_<uuid>` tombstones, `scheduled-tasks.json` | JSON | per account | [D][O] | The two `<id>` levels are account and organisation identifiers; do not display them. Record keys: `sessionId`, `cliSessionId`, `cwd`, `originCwd`, `title`, `titleSource`, `model`, `permissionMode`, `isArchived`, `createdAt`, `lastActivityAt` |
| Code-tab transcripts | `~/.claude/projects/...` (the Claude Code store) | JSONL | — | [D][O] | Records carry `entrypoint: "claude-desktop"`. `cliSessionId` in the desktop record equals the transcript's session id |
| Bundled CLI | `<appdata>/claude-code/<ver>/<hash>/claude` (`.exe` on Windows); `<appdata>/claude-code-vm/<ver>/claude` | binary | — | [D][O] | The desktop app runs its own copy |
| Cowork / local agent sessions | `<appdata>/local-agent-mode-sessions/...` | `local_<uuid>.json` + working folder with `uploads/`, `outputs/`, `audit.jsonl`, `memory/`, `spaces/<id>/memory/` | per account | [D][O] | On the observed machine this held only caches and a skills plugin; no task folders were present to verify the layout |
| Cowork VM images | `<appdata>/vm_bundles/` | disk images | — | [D][O] | About 9.6 GB on the observed machine; the single largest item |
| Cowork output folder | `~/Claude` or `~/Documents/Claude` | user files | user | [D] | |
| Desktop extensions (`.mcpb`, `.dxt`) | Not documented. A `Claude Extensions/` folder under app data is reported by the community | — | — | [3P] | Could not be determined. `config.json` has `dxt:allowlist*` keys and an `extensions-blocklist.json` exists [O] |
| Chromium stores | `IndexedDB/`, `Local Storage/`, `Session Storage/`, `Cache/` in the app data folder | Chromium | — | [D][O] | Described as renderer-side UI state |
| Device policy | Windows `HKLM\SOFTWARE\Policies\Claude`; macOS domain `com.anthropic.claudefordesktop`; Linux `/etc/claude-desktop/managed-settings.json` | registry / plist / JSON | managed | [D] | Separate from Claude Code's managed settings |
| Third-party (3P) mode | Windows `%LOCALAPPDATA%\Claude-3p\` (older versions `%APPDATA%\Claude-3p`); macOS `~/Library/Application Support/Claude-3p/`; Linux `~/.config/Claude-3p/` | mixed | per install | [D] | Keeps chats on the device |
| Browser extension manifest | Windows `%APPDATA%\Claude Code\ChromeNativeHost\com.anthropic.claude_code_browser_extension.json` | JSON | — | [O] | Native-messaging manifest |

### 2.2 Details

- **Detection on Windows must probe several candidates**, in this order: `%LOCALAPPDATA%\Claude-Data\claude_*`, `%APPDATA%\Claude`, `%LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc\LocalCache\{Roaming,Local}\...`, `%LOCALAPPDATA%\Claude-3p`.
- **The Windows build is MSIX** [D]. Its package manifest exempts `Claude-Data`, `Claude-3p` and `Claude\logs` under local app data from path redirection [O]. Whether Claude Code sessions started by the desktop app inherit AppData redirection is reported only in community issues [3P].
- **MCP.** The desktop Code tab loads `claude_desktop_config.json` → `mcpServers`; the standalone CLI does not [D]. `claude mcp add-from-claude-desktop` copies them, on macOS and WSL only [D]. Restart the desktop app after editing its MCP config [D].
- **Chat conversations.** For the standard (claude.ai sign-in) app, chats belong to the account and sync across devices [D]. No local history store was found, only Chromium caches [O]. No official page states outright whether standard chats are or are not stored locally. Treat them as not manageable locally. Local Cowork tasks and 3P-mode chats are stored on the device [D].
- **Running instances.** No documented API lists desktop sessions. Use the `claude-code-sessions` records together with the transcripts, plus a process scan for the desktop executable (heuristic).
- **Write safety.** The app rewrites `claude_desktop_config.json` itself (it holds `preferences`). Edit only when the app is not running.
- **Cleanup interplay.** Desktop transcripts are exempt from Claude Code's age-based sweep unless `desktopSessionCleanupPeriodDays` is set [D].

### 2.3 Deny list

- `config.json` in the app data folder
- The account and organisation identifiers in `claude-code-sessions/` paths
- The Chromium stores (`IndexedDB/`, `Local Storage/`, `Session Storage/`, cookies)

---

## 3. Gemini CLI (legacy)

**Status.** Google announced on 2026-05-19 that Gemini CLI is moving into Antigravity. On 2026-06-18 Gemini CLI stopped serving consumer accounts (free, AI Pro, Ultra). It remains available with paid API keys and enterprise licences [D]. It still ships and still shares the `~/.gemini` root with Antigravity.

**In agentropy.** Gemini CLI is not listed as a tool. What Antigravity reads in the shared folder (`GEMINI.md`, `skills/`) is listed under Antigravity; what was Gemini CLI's alone (`settings.json`, `tmp/`, `projects.json`) is left alone. This section is kept as a record of the layout.

Root: `~/.gemini/`.

### 3.1 Storage map

| Data kind | Path(s) per OS | Format | Scope | Evidence | Notes |
|---|---|---|---|---|---|
| User settings | `~/.gemini/settings.json` | JSON (nested schema) | user | [D][O] | An older flat schema existed; leftover `settings.json.orig` files occur |
| Project settings | `<proj>/.gemini/settings.json` | JSON | project | [D] | Skipped in untrusted folders |
| System defaults | Windows `C:\ProgramData\gemini-cli\system-defaults.json`; macOS `/Library/Application Support/GeminiCli/system-defaults.json`; Linux `/etc/gemini-cli/system-defaults.json` | JSON | system | [D] | Relocated by `GEMINI_CLI_SYSTEM_DEFAULTS_PATH` |
| System override settings | Same directories, file `settings.json` | JSON | system-managed | [D][S] | Relocated by `GEMINI_CLI_SYSTEM_SETTINGS_PATH` |
| `.env` | First `.env` from cwd upward (stops at the `.git` root or home), else `~/.env`; `.gemini/.env` is always loaded; each extension can have its own | dotenv | project / user | [D] | Deny list |
| Trusted folders | `~/.gemini/trustedFolders.json` | JSON (schema undocumented) | user | [D][S] | Relocated by `GEMINI_CLI_TRUSTED_FOLDERS_PATH` |
| Global memory | `~/.gemini/GEMINI.md` | Markdown | user | [D] | Also read by every Antigravity surface. File name configurable with `context.fileName` |
| Project memory | `GEMINI.md` in the cwd and each parent up to the `.git` root or home; also scans subfolders | Markdown, `@path.md` imports | project | [D] | `context.discoveryMaxDirs` default 200; `context.memoryBoundaryMarkers` default `[".git"]` |
| Private / auto memory | `~/.gemini/tmp/<slug>/memory/`, `.../memory/skills/` | Markdown, patches | per project | [D][S] | `experimental.autoMemory`, off by default |
| Skills | User `~/.gemini/skills/`, `~/.agents/skills/`; workspace `<proj>/.gemini/skills/`, `<proj>/.agents/skills/`; extension `skills/`; built-in | `<name>/SKILL.md` | user / project / extension / built-in | [D][S] | Precedence: workspace > user > extension > built-in. Within a tier `.agents/` wins. Settings `skills.enabled`, `skills.disabled` |
| Custom commands | `~/.gemini/commands/**/*.toml`, `<proj>/.gemini/commands/**/*.toml`, extension `commands/` | TOML (`prompt` required, `description` optional) | user / project / extension | [D] | Subfolder = namespace (`git/commit.toml` → `/git:commit`). Project wins. Supports `{{args}}`, `!{shell}`, `@{file}` |
| Subagents | `~/.gemini/agents/*.md`, `<proj>/.gemini/agents/*.md`, extension `agents/` | Markdown + YAML | user / project / extension | [D] | Frontmatter: `name`, `description`, `kind`, `tools`, `mcpServers`, `model`, `temperature`, `max_turns`, `timeout_mins`. Acknowledgments in `~/.gemini/acknowledgments/agents.json` [S] |
| Hooks | `hooks.<Event>` arrays in settings.json (system, user, project); extension `hooks/hooks.json` | JSON | all | [D] | See 3.2 |
| Policies | User `~/.gemini/policies/*.toml` (+ `auto-saved.toml`); workspace `<proj>/.gemini/policies/*.toml`; admin: Windows `C:\ProgramData\gemini-cli\policies`, macOS `/Library/Application Support/GeminiCli/policies`, Linux `/etc/gemini-cli/policies`; extension `policies/` | TOML `[[rule]]` | tiers | [D][S] | Docs say the workspace tier is currently disabled. Integrity file `policy_integrity.json` |
| Extensions | `~/.gemini/extensions/<name>/gemini-extension.json` | JSON manifest | user | [D] | Keys: `name`, `version`, `description`, `mcpServers`, `contextFileName`, `excludeTools`, `settings`, `themes`, `plan`, `migratedTo` |
| Extension enablement | `extension-enablement.json`, probably in `~/.gemini/extensions/` | JSON `{name: {overrides: [...]}}` | per path | [S] | Last matching rule wins. The exact directory is not shown in the source that was read |
| MCP servers | `mcpServers.<name>` in each settings layer and in extension manifests | JSON | user / project / extension | [D] | See 3.2 |
| MCP enablement and tokens | `~/.gemini/mcp-server-enablement.json`, `~/.gemini/mcp-oauth-tokens.json`, `~/.gemini/a2a-oauth-tokens.json` (or OS keychain) | JSON | user | [D][S] | Tokens: deny list |
| Project registry | `~/.gemini/projects.json` | JSON `{projects: {"<normalised abs path>": "<slug>"}}` | user | [S][O] | See 3.3 |
| Ownership markers | `~/.gemini/tmp/<slug>/.project_root`, `~/.gemini/history/<slug>/.project_root` | text: the project path | per project | [S][O] | Reverse index from folder to project |
| Sessions (current) | `~/.gemini/tmp/<slug>/chats/session-<YYYY-MM-DDTHH-MM>-<8-char id>.jsonl`; subagents `chats/<parentSessionId>/<sessionId>.jsonl` | JSONL, append-only | per project | [S] | See 3.4 |
| Sessions (legacy) | `~/.gemini/tmp/<sha256(projectRoot)>/chats/session-*.json` | one JSON document | per project | [S][O] | Converted to `.jsonl` on resume |
| Prompt log (legacy) | `~/.gemini/tmp/<hash>/logs.json` | JSON array | per project | [O] | Current source uses `tmp/<slug>/logs/` [S] |
| Shell history | `~/.gemini/tmp/<slug>/shell_history` | text | per project | [D][S] | |
| Checkpoints | `~/.gemini/tmp/<slug>/checkpoints/*.json` plus a shadow git repo at `~/.gemini/history/<slug>/` | JSON + git | per project | [D][S] | Needs `general.checkpointing.enabled` (default off) |
| Plans, tracker, tasks | `~/.gemini/tmp/<slug>/[<sessionId>/]plans`, `tracker`, `tasks` | files | per session | [S] | Deleted with the session |
| Saved chats (`/resume save`) | Stored per project; the docs do not give the path | — | project | [D] | Undocumented |
| Auth and identity | `~/.gemini/oauth_creds.json` (or OS keychain), `~/.gemini/google_accounts.json`, `~/.gemini/installation_id` | JSON / text | user | [S][O] | Deny list |
| Keybindings | `~/.gemini/keybindings.json` | JSON | user | [S] | |
| IDE companion discovery | Under the OS temp dir, in or near `gemini/ide/`: `gemini-ide-server-<pid>-<port>.json` (older: `gemini-ide-server-<pid>.json`) | JSON `{port, workspacePath, authToken, ideInfo}` | runtime | [S] | Written by the IDE side. Holds an auth token; deny list |
| Bundled tools | `~/.gemini/tmp/bin/` | binary | user | [S][O] | |

### 3.2 Settings, hooks and MCP shapes

- **Precedence**, lowest to highest [D]: defaults, system defaults, user, project, system override, environment variables, CLI arguments.
- **Relocation [D][S]:** `GEMINI_CLI_HOME` replaces the home directory, giving `$GEMINI_CLI_HOME/.gemini`. Under the macOS `sandbox-exec` sandbox, runtime files (`tmp/`, `projects.json`, tokens) move to `~/.cache/.gemini`.
- **Untrusted folders [D]:** project settings, `.env`, MCP, commands and memory are not loaded.
- **Hook events [D]:** `SessionStart`, `SessionEnd`, `BeforeAgent`, `AfterAgent`, `BeforeModel`, `AfterModel`, `BeforeToolSelection`, `BeforeTool`, `AfterTool`, `PreCompress`, `Notification`.
- **Hook entry [D]:** `{matcher, hooks: [{type: "command", command, name, timeout, description}]}`; timeout in milliseconds, default 60000. JSON on stdin and stdout. Exit code 2 blocks. Project hooks are fingerprinted; where fingerprints are stored is undocumented.
- **MCP entry [D]:** `command`, `args`, `env`, `cwd`, `url` (SSE), `httpUrl`, `headers`, `timeout`, `trust`, `includeTools`, `excludeTools`, `oauth`, `authProviderType`. Filters: `mcp.allowed`, `mcp.excluded`.
- **Session retention [D]:** `general.sessionRetention.{enabled, maxAge, maxCount, minRetention}`; `maxAge` default `30d`, `minRetention` default `1d`.

### 3.3 Projects

- **Mapping rule [S]:** `projects.json` maps a normalised absolute path to a slug. The slug is the lowercased folder name with non-alphanumerics replaced by `-`, plus `-1`, `-2` on collision. Paths are lowercased on Windows only.
- **Enumerating projects:** keys of `projects.json`, plus `tmp/*/.project_root` and `history/*/.project_root`.
- **Legacy folders:** `tmp/<64-hex>` is a SHA-256 of the project root and cannot be reversed without guessing candidate paths. They are renamed to the slug form only when that project is opened again, so they linger. The normalisation used for the legacy hash on Windows was not confirmed.
- The session header field is still called `projectHash` even though folders are now slugs [S]. The docs still say `<project_hash>` [D]; the source uses the slug.

### 3.4 Session format

**Current JSONL [S]**

| Line | Fields |
|---|---|
| Line 1 (header) | `sessionId`, `projectHash`, `startTime`, `lastUpdated`, `kind`, `directories`, `summary` |
| Message | `id`, `timestamp`, `type` (`user`, `gemini`, ...), `content`, `displayContent`, `thoughts`, `tokens{input, output, cached, thoughts, tool, total}`, `model`, `toolCalls[{id, name, result, displayName, ...}]` |
| Edit record | `{"$set": {...}}` (can replace `messages` or set `memoryScratchpad`), `{"$rewindTo": id}` (drops that message and everything after), `{"$patch": ...}` (updates, `removeIds`, `orderIds`) |

- **A reader must replay the file:** upsert messages by `id`, then apply `$set`, `$rewindTo` and `$patch` in order.
- **Legacy `.json` [S][O]:** one object `{sessionId, projectHash, startTime, lastUpdated, messages[]}`. Resuming writes a `.jsonl` sibling and the old `.json` can remain, so de-duplicate by `sessionId` [3P].
- Corrupt files are renamed `<file>.unreadable-<ts>` [S].

### 3.5 Running instances, commands, safety

- **Running instances:** no PID or lock file is documented. `projects.json` is locked only briefly during writes [S]. The process is `node` running the gemini bundle. Detection is a process scan (heuristic).
- **Machine-readable commands [D]:** `-o json` and `-o stream-json` apply to prompt output only. No listing command (`--list-sessions`, `gemini extensions list`, `gemini mcp list`, `gemini skills list`) is documented as having JSON output. `--list-sessions` covers the current project only; `--delete-session <index or id>` exists.
- **Write safety:** `projects.json` writes use a file lock plus atomic rename [S]. Do the same or do not write it.
- **Stability:** sessions changed from JSON to JSONL; project folders from hash to slug; settings from a flat to a nested schema; the product is in sunset for consumers.

### 3.6 Deny list

`oauth_creds.json`, `mcp-oauth-tokens*.json`, `a2a-oauth-tokens.json`, `google_accounts.json` (email addresses), `installation_id`, IDE companion JSON (`authToken`), any `.env`, and `mcpServers.*.env` and `headers` values.

---

## 4. Antigravity (App, CLI, IDE)

Antigravity 2.0 (2026-05-19) is three surfaces that share one customisation folder, all inside the same `~/.gemini` tree Gemini CLI uses [D]. The docs write every path with `~` and give no per-OS variants.

| Surface | Data folder (`<app_data_dir>`) | Evidence |
|---|---|---|
| App (desktop) | `~/.gemini/antigravity` | [D] |
| CLI (`agy`) | `~/.gemini/antigravity-cli` | [D] |
| IDE | `~/.gemini/antigravity-ide` | [D] |
| Shared customisations | `~/.gemini/config/` | [D] |

Antigravity 1.x also used `~/.gemini/antigravity/`, the same name the App now uses [O]. An `~/.gemini/antigravity-backup/` folder can exist from the 1.x migration; its origin is undocumented [O].

### 4.1 Installs

| Item | Path(s) per OS | Evidence |
|---|---|---|
| CLI binary | Windows `%LOCALAPPDATA%\agy\bin\agy.exe`; macOS and Linux `~/.local/bin/agy` | [D][O] |
| App install | Windows `%LOCALAPPDATA%\Programs\Antigravity\` (includes `resources\bin\language_server.exe`); macOS `/Applications`; Linux tarball | [D][O] |
| IDE install | Windows `%LOCALAPPDATA%\Programs\Antigravity IDE\`; macOS and Linux undocumented | [O] |
| Electron user data | Windows `%APPDATA%\Antigravity\` (App and 1.x) and `%APPDATA%\Antigravity IDE\`; macOS `~/Library/Application Support/Antigravity IDE` (older `.../antigravity`); Linux `~/.config/Antigravity IDE` (older `~/.config/Antigravity`) | Windows [O]; macOS and Linux [3P] |
| Editor extensions | `~/.antigravity/extensions` (1.x), `~/.antigravity-ide/extensions` (IDE) | [O] |

### 4.2 Storage map

| Data kind | Path(s) | Format | Scope | Evidence | Notes |
|---|---|---|---|---|---|
| CLI settings | `~/.gemini/antigravity-cli/settings.json`, `keybindings.json` | JSON | user | [D][O] | Keys include `permissions{allow, ask, deny}`, `toolPermission`, `agentMode`, `trustedWorkspaces`, `allowNonWorkspaceAccess`, `model`, `modelProvider`, `gcp`, `statusLine`, `historySize`. A `hooks` key here is kept but never loaded |
| Shared settings | `~/.gemini/config/config.json` | JSON `{plugins, userSettings, sidecars}` | user | [D][O] | The only place plugin enablement lives |
| App and IDE settings | Changed in the UI; the docs name no file. On disk: `<app_data_dir>/user_settings.pb`, and `state.vscdb` for the IDE and 1.x | protobuf / SQLite | user | [D][O] | |
| Project definitions | `~/.gemini/config/projects/<uuid>.json`, `default-cli-project.json`, `outside-of-project.json` | JSON | user | [O] | Keys: `id`, `name`, `projectResources`, `permissionGrants`, `settings{fileAccessPolicy, internetPolicy, autoExecutionPolicy, artifactReviewMode}`, `updatedAt`. The docs describe the concept and CLI flags only |
| Repo pointer | `<proj>/.gemini/config.json` → `personal_customization_dir` | JSON | project | [D] | |
| Rules, global | `~/.gemini/GEMINI.md`, `~/.gemini/AGENTS.md`, `~/.gemini/config/GEMINI.md`, `~/.gemini/config/AGENTS.md`, `~/.gemini/config/rules/*.md` | Markdown; `rules/*.md` need YAML `trigger` | user | [D] | `~/.gemini/GEMINI.md` is the same file Gemini CLI reads. The IDE omits the `config/` copies |
| Rules, workspace | `AGENTS.md` / `GEMINI.md` in each folder from the workspace up to the `.git` root; `.agents/AGENTS.md`, `.agents/GEMINI.md`, `.agents/rules/*.md` | as above | project | [D] | Legacy folder names `.agent/`, `_agents/`, `_agent/` are still read. No downward search |
| Skills | Workspace `.agents/skills/<name>/SKILL.md` (also parents up to the repo root); global `~/.gemini/config/skills/`; CLI-only `~/.gemini/antigravity-cli/skills/` and `~/.gemini/skills/`; IDE legacy `~/.gemini/antigravity/skills/`; plugin `~/.gemini/config/plugins/<p>/skills/`; built-in `<app_data_dir>/builtin/skills` | SKILL.md (`description` required, `name` optional) | project / user / plugin / built-in | [D][O] | The three surfaces read different paths. The CLI-only folders have the highest priority. `~/.agents/skills` is not listed in the Antigravity docs |
| Workflows (deprecated) | Workspace `.agents/workflows/<name>.md`; global `~/.gemini/config/global_workflows/<name>.md` (also `~/.gemini/config/workflows/`) | Markdown, 12,000 characters max | project / user | [D] | `/migrate-workflows` converts them to skills and renames the originals `.bak` |
| Subagents | `.agents/agents/<name>.md` or `<name>/agent.md`; `~/.gemini/config/agents/...`; plugin `agents/` | Markdown + YAML | project / user / plugin | [D] | Frontmatter: `name`, `description`, `tools`, `mainAgent`, `subagent`, `model`, `commandExecutionPolicy`, `mcpServers`, `skills`, `plugins`. Max nesting depth 10 |
| Hooks | `~/.gemini/config/hooks.json`, `.agents/hooks.json`, plugin `hooks.json` | JSON | user / project / plugin | [D] | See 4.3 |
| MCP | `~/.gemini/config/mcp_config.json`, `.agents/mcp_config.json`, `<plugin>/mcp_config.json` | JSON, root key `mcpServers` | user / project / plugin | [D][O] | See 4.3. Legacy copies can exist at `~/.gemini/antigravity-ide/mcp_config.json` and in the backup folder [O] |
| MCP OAuth tokens | `~/.gemini/antigravity/mcp_oauth_tokens.json` | JSON | user | [D] | Deny list |
| MCP tool-schema cache | `<app_data_dir>/mcp/<server>/*.json` | JSON | per surface | [O] | |
| Plugins | Global `~/.gemini/config/plugins/<p>/`; workspace `.agents/plugins/<p>/` | `plugin.json` (or `.antigravity-plugin/plugin.json`, `.gemini-plugin/plugin.json`) | user / project | [D] | Manifest keys: `name`, `displayName`, `version`, `description`, `logo`, `suggestedPrompts`. Can bundle skills, rules, agents, hooks and MCP |
| Plugin data, marketplace cache | `<app_data_dir>/plugin_data/<plugin>/`; `~/.gemini/antigravity-cli/cache/marketplaces/<mkt>/` | JSON | per surface | [O] | |
| Sidecars (App only) | `~/.gemini/config/sidecars/<id>/sidecar.json`; plugin `sidecars/` | JSON | user / plugin | [D] | Enabled under `sidecars` in `config.json` |
| Permissions | CLI: `settings.json` → `permissions.{allow, ask, deny}`. App: per-project `permissionGrants`. Browser allowlist `<app_data_dir>/browserAllowlist.txt` | JSON / text | user / project | [D][O] | Rules look like `action(target)`; deny beats ask beats allow |
| Conversations | `<app_data_dir>/conversations/<uuid>.pb` (older) or `<uuid>.db` (newer) | see 4.4 | per conversation | [O] | Not documented |
| CLI conversation index | `~/.gemini/antigravity-cli/conversation_summaries.db` | SQLite | CLI | [O] | See 4.4 |
| App and IDE indexes | App `<app_data_dir>/agyhub_summaries_proto.pb`; IDE and 1.x `state.vscdb` key `antigravityUnifiedStateSync.trajectorySummaries` | protobuf / SQLite | per surface | [O][3P] | |
| Last conversation per workspace | `~/.gemini/antigravity-cli/cache/last_conversations.json` | JSON `{"<abs workspace path>": "<conversationId>"}` | CLI | [D] | |
| Prompt history | `~/.gemini/antigravity-cli/history.jsonl` | JSONL: `display`, `timestamp`, `workspace`, `type` (older lines also `conversationId`) | CLI | [O] | Path not documented |
| Artifacts ("brain") | `<app_data_dir>/brain/<conversationId>/` | Markdown, JSON, images | per conversation | [O] | `task.md`, `implementation_plan.md`, `walkthrough.md`, each with `.md.metadata.json` and `.md.resolved[.N]` versions; `scratch/`, `.user_uploaded/` |
| Transcripts | `<app_data_dir>/brain/<id>/.system_generated/logs/transcript.jsonl`, `transcript_full.jsonl`, `messages/<uuid>.json`, `steps/<n>/output.txt`, `tasks/task-<n>.log` | JSONL / JSON / text | per conversation | [O] | Half-confirmed by docs: hooks receive `transcriptPath` and `artifactDirectoryPath` [D] |
| Conversation titles | `<app_data_dir>/annotations/<conversationId>.pbtxt` (field `title`) | text protobuf | per conversation | [O] | |
| Knowledge items | `<app_data_dir>/knowledge/` | undocumented | per surface | [D][3P] | The docs mention them; the format is community-described only |
| Logs | `~/.gemini/antigravity-cli/cli.log`, `log/cli-<timestamp>.log`; App on macOS `~/Library/Logs/Antigravity/language_server.log` | text | — | [D][O] | |
| Presence and updater | `~/.gemini/antigravity-cli/presence/<conversationId>.lock`, `updater/update.lock`, `update_status.json` | lock files | runtime | [O] | See 4.6 |
| VS Code-style state | `<userData>/User/globalStorage/state.vscdb`, `User/workspaceStorage/<32-hex>/{workspace.json, state.vscdb}` | SQLite `ItemTable(key, value)` | per install | [O] | Holds an OAuth token under `antigravityUnifiedStateSync.*`. Deny list |
| Browser profile | `~/.gemini/antigravity-browser-profile/` | Chromium profile | user | [D][O] | Deny list; never touch |

### 4.3 Shapes

- **Rules frontmatter [D]:** `trigger` (`always_on`, `model_decision`, `glob`, `manual`), `description`, `globs`. Limits: 24,000 bytes per file; always-on and global rules share a budget of about 20k tokens. Rules are cumulative, with no override order.
- **Hooks [D]:** `{<hookName>: {enabled?, <Event>: [...]}}`. Only `PreToolUse` and `PostToolUse` hold groups (`{matcher, hooks: [{type: "command", command, timeout}]}`); the other events list handlers directly (`[{type, command}]`). Events: `SessionStart`, `PreToolUse`, `PostToolUse`, `PreInvocation`, `PostInvocation`, `Stop`. Timeout in seconds, default 30. Input fields are camelCase (`conversationId`, `transcriptPath`, ...). These event names differ from both Gemini CLI's and Claude Code's.
- **MCP entry [D]:** `command`, `args`, `env`, `cwd`, or `serverUrl` (alias `url`; `httpUrl` is not supported), `headers`, `authProviderType`, `oauth{clientId, clientSecret}`, `disabled`, `enabledTools`, `disabledTools`, `tools{eager, background}`, `timeoutSeconds`. Entries on disk sometimes carry an undocumented `$typeName` key [O]; preserve it.
- **Plugin commands [D]:** `agy plugin list [--json]`, `install`, `enable`, `disable`, `uninstall`, `validate`, `import gemini` and `import claude` (from `~/.gemini/extensions/` and `~/.claude/plugins/`).
- **No relocation environment variable is documented.** `AGY_CLI_DISABLE_AUTO_UPDATE` exists [D].
- **Gemini CLI migration [D]:** on first run `agy` offers to import settings, extensions and commands (commands become skills). Workspace `.gemini/skills` must be moved by hand to `.agents/skills`. MCP moves from settings.json into `mcp_config.json` with `url` / `httpUrl` renamed to `serverUrl`. The docs do not say whether old Gemini sessions are imported.

### 4.4 Conversations: what can be read

| Form | Where | Readable? | Evidence |
|---|---|---|---|
| `.pb` conversation files (1.x and early IDE) | `conversations/<uuid>.pb`, `implicit/*.pb` | **No.** About 8.0 bits per byte with no protobuf tag structure: encrypted or compressed. No schema, key or export is documented. Community workarounds call the running app's local RPC or need a key of unknown origin; not a realistic dependency | [O][3P] |
| `.db` conversation files (IDE from mid-2026, CLI, App 2.x) | `conversations/<uuid>.db` | **Partly.** SQLite container is readable; step payloads are protobuf with no published schema | [O] |
| CLI summary index | `antigravity-cli/conversation_summaries.db` | **Yes.** Plain SQLite. Best source for listing and searching CLI conversations; undocumented | [O] |
| JSONL transcripts | `brain/<id>/.system_generated/logs/transcript*.jsonl` | **Yes**, for conversations from mid-2026 on. Use these for content | [O] |
| Artifacts | `brain/<id>/*.md` | **Yes.** Plans and walkthroughs, not the conversation itself | [O] |

**`.db` tables [O]:** `trajectory_meta(trajectory_id, cascade_id, trajectory_type, source)`, `steps(idx, step_type, status, has_subtrajectory, metadata, error_details, permissions, task_details, render_info, step_payload, step_format)`, `gen_metadata`, `executor_metadata`, `parent_references`, `trajectory_metadata_blob`, `battle_mode_infos`.

**Summary index columns [O]:** `conversation_summaries(conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status, source, project_id, agent_name, parent_conversation_id, nesting_depth, not_fully_idle, killed, last_user_input_time, app_data_dir, raw_summary, group_id, ...)`, an FTS5 table `conversations_fts(title, workspace, project, user_body, agent_body)`, and `conversation_parents`. The FTS table contains full conversation text; do not copy the database.

**Transcript JSONL fields [O]:** `step_index`, `source` (`MODEL`, `USER_EXPLICIT`, `SYSTEM`), `type` (`USER_INPUT`, `PLANNER_RESPONSE`, `GENERIC`, `CHECKPOINT`, `SYSTEM_MESSAGE`, `ERROR_MESSAGE`), `status`, `created_at`, `content`, `thinking`, `tool_calls`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `model`, `error`, `media`, `truncated_fields`.

**How a transcript reads [O], checked 2026-11-24:** what the user typed is wrapped (`<USER_REQUEST>…</USER_REQUEST>`, then `<ADDITIONAL_METADATA>`). A `PLANNER_RESPONSE` step holds the model's text, a `thinking` text and `tool_calls` (`name`, `args`, no id); every text among the arguments is written inside quotes of its own, as JSON would. What each tool gave back follows as a step of its own (`source: MODEL`, a type such as `GENERIC`, `VIEW_FILE`, `RUN_COMMAND`), in the order of the calls, starting with a `Created At:` line. Other step types seen: `EPHEMERAL_MESSAGE`, `CONVERSATION_HISTORY`, `KNOWLEDGE_ARTIFACTS` (what Antigravity tells the model). `transcript.jsonl` has long fields cut (`truncated_fields`); `transcript_full.jsonl` has them whole. A transcript does not name its workspace: `last_conversations.json` does for the last conversation of each, and the `Cwd` of a `run_command` call says which folder a command ran in.

**What agentropy reads:** the transcripts, the `title` in `annotations/<id>.pbtxt` (the name the tool's own list shows), `last_conversations.json`, `cache/conversation_metadata.json` (`summary.WorkspaceURIs`, the folder of each conversation as a `file://` address, and `is_internal`, conversations Antigravity started by itself, which its list leaves out), the workspaces and `conversationId`s in `history.jsonl`, and `config/projects/*.json`. A conversation's folder is the one in its metadata, else the one in `history.jsonl`, else the workspace it was last open in, else the folder its first command ran in. The metadata outlives its conversations, so a folder it names makes no project by itself: only the conversations that still have a transcript are placed by it. It opens none of the databases.

**Open now:** while `agy` has a conversation open it holds a lock on `presence/<id>.lock`, released when it ends, even after a crash. The files stay behind, so a file alone means nothing. agentropy tests the lock by taking a shared lock on the file, opened for reading, and letting it go at once; a conversation whose lock is held is shown as open, is not resumed again, and is not deleted.

**Recommended approach**

- List and search: the summaries database for the CLI; for App and IDE, list `conversations/*.db` and `*.pb`, add titles from `annotations/*.pbtxt` and times from `brain/` folders.
- Read content: `transcript_full.jsonl`.
- Old `.pb` conversations: show as "opaque (metadata only)".
- Never write to any of these files. Open live databases with `mode=ro` (not `immutable`), so half-written pages are not read.

### 4.5 Projects

- **Mapping rule:** conversations are stored flat by UUID. The workspace and project come from the summary index (`workspace_uris`, a JSON array of `file://` URIs, and `project_id`), `history.jsonl` (`workspace`) and `last_conversations.json`. No path hashing.
- **Enumerating projects:** union of `~/.gemini/config/projects/*.json` (`projectResources`), the summary index, `history.jsonl`, `last_conversations.json` keys, `settings.json` → `trustedWorkspaces`, and for the IDE and 1.x `User/workspaceStorage/*/workspace.json`.
- A project (2.0 concept) is a set of one or more folders with its own permissions. The CLI has a default project, `default-cli-project`.

### 4.6 Running instances (all heuristic)

| Signal | Notes | Evidence |
|---|---|---|
| Process names | `agy`, `Antigravity`, `Antigravity IDE`, `language_server` / `language_server_windows_x64` | [O] |
| Language-server arguments | `--app_data_dir antigravity` or `antigravity-ide`, plus CSRF and port arguments | [3P] |
| Summary index | `status` (for example `CASCADE_RUN_STATUS_RUNNING`), `not_fully_idle`, `killed` | [O] |
| `presence/<conversationId>.lock` | Zero-byte files that persist for months. File existence alone is not a liveness signal; whether they are OS-held locks is unverified | [O] |
| `DevToolsActivePort` in the Electron user-data folder | Chromium file; can be stale | [O] |
| Local RPC of the language server | CSRF-protected, self-signed TLS, undocumented. Do not depend on it | [3P] |

**Machine-readable commands [D]:** `agy plugin list --json`; `agy -p ... --output-format json` or `stream-json` for prompt output. Nothing official lists conversations, skills or MCP servers.

### 4.7 Stability and write safety

- Stability is the lowest of all tools covered here. The 1.x to 2.0 split arrived in May 2026; config moved into `~/.gemini/config`; conversations moved from `.pb` to SQLite; hooks moved to a shared file; plugin enablement moved into `config.json`; `.agent/` was renamed `.agents/`; workflows were deprecated. The `agy` changelog ran from 1.0.0 to 1.5.12 in about six months with frequent storage changes [D][O].
- A third-party tool reports that the IDE overwrites its state databases on shutdown [3P]. Never write to them.
- Customisation files (rules, skills, hooks, MCP) are plain Markdown and JSON and are the realistic write targets.

### 4.8 Deny list

- OS keyring entries (CLI sign-in) and the CLI's secrets-file fallback (path undocumented)
- `mcp_oauth_tokens.json`
- `state.vscdb` and its backup
- `credential-user-scope` in the Electron user-data folder
- `antigravity-browser-profile/` (the whole Chromium profile)
- `mcp_config.json` → `env`, `headers`, `oauth.clientSecret` values (mask)
- `installation_id`
- `brain/<id>/.user_uploaded/`

---

## 5. Codex

Root: `~/.codex` (`CODEX_HOME`). The vendor docs moved; the old developer domain redirects to a new docs site.

### 5.1 Storage map

| Data kind | Path(s) per OS | Format | Scope | Evidence | Notes |
|---|---|---|---|---|---|
| User config | `~/.codex/config.toml`; profile files `~/.codex/<name>.config.toml` | TOML | user | [D][O] | See 5.2 |
| Project config | `<proj>/.codex/config.toml` (trusted projects only) | TOML | project | [D] | Cannot set `profile` / `profiles` |
| System and managed | Windows `%ProgramData%\OpenAI\Codex\requirements.toml`; macOS and Linux `/etc/codex/requirements.toml`, `/etc/codex/config.toml`; macOS MDM domain `com.openai.codex`; legacy `managed_config.toml` | TOML | system-managed | [D] | The Windows system `config.toml` location is undocumented |
| Instructions | Global `~/.codex/AGENTS.override.md`, else `~/.codex/AGENTS.md`; then from the git root down to the cwd, per folder `AGENTS.override.md` > `AGENTS.md` > fallback names | Markdown | user / project | [D] | At most one file per folder, joined root first. 32 KiB cap. No imports documented |
| Memories | `~/.codex/memories/`, `memories_1.sqlite` | files + SQLite | user | [D][O] | Off by default (`features.memories`) |
| Skills | Repo `.agents/skills` (cwd, parents, repo root) and `<proj>/.codex/skills`; user `~/.agents/skills`, and `~/.codex/skills/<name>` (the earlier place, still read); admin `/etc/codex/skills`; bundled `~/.codex/skills/.system/` | SKILL.md + optional `agents/openai.yaml` | project / user / admin / system | [D][O] | `[[skills.config]]` enables or disables by `name` or `path` |
| Custom prompts | `~/.codex/prompts/*.md` | Markdown | user | [D][3P] | Deprecated in favour of skills; reported removed in recent versions |
| Exec-policy rules | `rules/*.rules` in each config layer, for example `~/.codex/rules/default.rules` | Starlark `prefix_rule(...)` | per layer | [D][O] | Approvals in the UI append rules here |
| Subagents | `~/.codex/agents/*.toml`, `<proj>/.codex/agents/*.toml` | TOML (`name`, `description`, `developer_instructions`, `model`, ...) | user / project | [D] | `name`, `description` and `developer_instructions` are required; every other key is a setting of Codex's own |
| Hooks | `hooks.json` at system, `~/.codex/`, `<proj>/.codex/` (trusted) and plugin level; or inline `[hooks]` | JSON / TOML | all | [D] | See 5.2 |
| MCP | `[mcp_servers.<id>]` in user and project `config.toml`; plugin `.mcp.json` | TOML / JSON | user / project / plugin | [D][O] | See 5.2 |
| MCP OAuth | OS keyring, or a file; observed `~/.codex/secrets/` with a lock folder | encrypted | user | [O] | Deny list |
| Plugins | `~/.codex/plugins/cache/<marketplace>/<plugin>/<version>/` with `plugin.json` at its root (`.codex-plugin/plugin.json` in older ones) | JSON | user | [D][O] | Enabled state: `[plugins."name@marketplace"] enabled` in `config.toml` |
| Sessions (rollouts) | `~/.codex/sessions/YYYY/MM/DD/rollout-<YYYY-MM-DDThh-mm-ss>-<uuid>.jsonl` | JSONL | per session | [D][O] | See 5.3. An `archived_sessions/` folder is community-reported [3P] |
| State indexes | `state_5.sqlite`, `thread_history_1.sqlite`, `logs_2.sqlite`, `memories_1.sqlite`, `goals_1.sqlite`, `queue_1.sqlite` | SQLite (WAL) | user | [O] | Numeric suffixes are schema versions. Internal; prefer the app server |
| Text indexes | `session_index.jsonl` (`id`, `thread_name`, `updated_at`), `history.jsonl` (`session_id`, `ts`, `text`) | JSONL | user | [O] | agentropy names a session by the last `thread_name` given for its id; an empty one leaves it named by its first prompt |
| Open threads | `thread-writer-locks/<id>.lock`, `.coordination.lock` | empty files | user | [O] | While Codex (the CLI or the desktop app) has a thread open it holds a lock on `<id>.lock`, released when it ends. The files stay behind, so agentropy tests the lock, as for `agy`: a session whose lock is held is shown as open, is not resumed again, and is not deleted. A thread Codex writes over several files shares one id, so each of them shows as open |
| Logs | `~/.codex/log/` (`log_dir`), `logs_2.sqlite` | text / SQLite | user | [D][O] | |
| Desktop app state | `~/.codex/.codex-global-state.json`, `~/.codex/sqlite/codex-dev.db`; Windows also `%LOCALAPPDATA%\OpenAI\Codex\` | JSON / SQLite | user | [O] | Undocumented |
| Auth | `~/.codex/auth.json` or OS keyring | JSON | user | [D][O] | Controlled by `cli_auth_credentials_store`. Deny list |

### 5.2 Shapes

- **Relocation:** `CODEX_HOME` moves the root [D]. `CODEX_SQLITE_HOME` or the `sqlite_home` setting moves the databases [D][S].
- **`config.toml` tables [D]:**
  - `[mcp_servers.<id>]`: `command`, `args`, `env`, `cwd`, `url`, `enabled`, `enabled_tools`, `disabled_tools`, `required`, `startup_timeout_sec`, `tool_timeout_sec`, `bearer_token_env_var`, `http_headers`, `auth`, `oauth.*`, `tools.<t>.approval_mode`
  - `[projects."<path>"]`: `trust_level` (`trusted` or `untrusted`)
  - `[plugins."name@marketplace"]`: `enabled`
  - `[marketplaces.<n>]`: `source`, `source_type`, `ref`, `sparse_paths`
  - `[[skills.config]]`, `[skills.bundled]`, `[agents]`, `[hooks]`
  - `[features]`: `memories`, `hooks`, `multi_agent`, `remote_plugin`
  - `history.persistence`, `history.max_bytes`, `project_doc_fallback_filenames`, `project_doc_max_bytes`
- **Hook events (14) [D]:** `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreCompact`, `PostCompact`, `UserPromptSubmit`, `SubagentStart`, `SubagentStop`, `Stop`, `PreModelRequest`, `PostModelRequest`, `Interrupt`, `SessionStart`, `SessionEnd`. Each hook must be trusted, recorded by hash; where the trust record is stored is undocumented.
- **Editing TOML:** use a format-preserving editor so comments and key order survive.

### 5.3 Sessions

- **File names [O]:** `rollout-<time>-<threadId>[_<rolloutId>].jsonl`. Old sessions can be compressed (`.jsonl.zst`); `archived_sessions/` holds the ones put aside.
- **Envelope [O]:** `{timestamp, type, payload}`, with optional `ordinal` and `metadata`.
- **Two forms in one file format [O].** Older files hold what was sent to the model and what came back: `response_item` with payload type `message` (roles `user`, `assistant`, `developer`), `reasoning`, `function_call` / `function_call_output`, `custom_tool_call` / `custom_tool_call_output`, joined by `call_id`. A user message can be context Codex added itself; that text starts with a tag such as `<environment_context>`. Newer files also say what happened as items: `event_msg` with payload type `item_completed`, carrying `started_at_ms`, `completed_at_ms` and an `item` of type `UserMessage`, `AgentMessage`, `Reasoning`, `CommandExecution` (`command`, `aggregated_output`, `exit_code`), `McpToolCall` (`server`, `tool`, `arguments`, `result`), `FileChange`, `Extension` (web search), `ImageView`, `ContextCompaction`, `Plan`. One tool call of the model can be several items. Where a file has items, they are what the user saw.
- **Turns [O]:** `event_msg` `task_started`, `task_complete` (`duration_ms`), `turn_aborted` (`reason`). Token use: `event_msg` `token_count` (`info.last_token_usage`) and `token_usage_record` (`usage`); `input_tokens` includes `cached_input_tokens`.
- **Record types [O]:** `session_meta` (payload has `cwd`, `runtime_workspace_roots`, `originator`, `cli_version`, `source`, `model_provider`, ...), `turn_context`, `response_item`, `event_msg`, `token_usage_record`, `compacted`, `world_state`, `retained_context`.
- **Session-to-project mapping rule:** the `cwd` in `session_meta` (also `threads.cwd` in the state database). No hashing.
- **Enumerating projects:** distinct `cwd` values across rollouts or `threads`; the `projects` and `project_roots` tables; `[projects.*]` keys in `config.toml`; desktop `local-projects`.
- **State database [O]:** `threads(id, rollout_path, cwd, title, archived, git_branch, git_origin_url, source, model, ...)`, `projects`, `project_roots`, `thread_spawn_edges` (parent to child subagent threads). The rollout files are the source of truth; the index is rebuilt from them [3P].

### 5.4 Running instances, commands, safety

- **Official API [D]:** `codex app-server` speaks JSON-RPC over stdio (websocket is experimental). Methods: `thread/list` (filters `cwd`, `archived`, `sourceKinds`, `searchTerm`, cursor), `thread/read`, `thread/resume`, `thread/fork`, `thread/archive`, `thread/unarchive`, `thread/name/set`, `skills/list`, `hooks/list`, `mcpServerStatus/list`, `config/read`, `model/list`, `plugin/list` (still under development). Schemas via `codex app-server generate-json-schema` or `generate-ts`. This is the best official read API of any tool covered here.
- **Running instances (heuristic) [O]:** `thread-writer-locks/<threadId>.lock`, `.sqlite-maintenance.lock`, SQLite `-wal` and `-shm` files, and the `codex` processes.
- **Write safety:** never write the SQLite files. Project config applies only in trusted projects.
- **Stability:** medium to low. Custom prompts were deprecated, skills moved to `.agents/skills`, hooks went from a feature flag to on by default, and database files carry version numbers.

### 5.5 Deny list

`auth.json`, `secrets/*`, `.credentials.json`, sandbox secret files, `mcp_servers.*.env` and header values (mask), and the dictation and transcription history files.

---

## 6. Cursor (notes)

A provider is feasible later. Not a current target.

| Data kind | Path(s) | Format | Evidence |
|---|---|---|---|
| MCP | `~/.cursor/mcp.json`, `<proj>/.cursor/mcp.json` (`mcpServers`) | JSON | [D] |
| Rules | `<proj>/.cursor/rules/*.mdc` with frontmatter; `~/.cursor/rules`; also reads `AGENTS.md` and `CLAUDE.md` | Markdown | [D] (from search excerpts) |
| Skills | `.cursor/skills`, `.agents/skills`, `~/.cursor/skills`, `~/.agents/skills`, plus `.claude` and `.codex` folders for compatibility | SKILL.md | [D] (from search excerpts) |
| Agent transcripts | `~/.cursor/projects/<path-slug>/agent-transcripts/<uuid>/*.jsonl` (`role`, `message.content`) | JSONL | [O], undocumented |
| Chat history | `<userData>/User/globalStorage/state.vscdb`, table `cursorDiskKV`, key prefixes `composerData:`, `bubbleId:`, `agentKv:`, `checkpointId:`, `codeBlockDiff:` | SQLite key-value | [O], internal |
| Other | `~/.cursor/plans/`, `~/.cursor/plugins/`, `~/.cursor/skills-cursor/` | files | [O] |

Prefer the JSONL transcripts over the SQLite key-value store. The `state.vscdb` file can be very large (about 1.9 GB observed).

## 7. ChatGPT desktop (notes)

Not feasible beyond detecting the install. History lives in the cloud; the macOS app's local cache has been encrypted since July 2024 [3P]; there are no user-managed config or history files. The Codex desktop app is a separate product and uses `~/.codex` (section 5).

---

## 8. Cross-tool comparison

| Concept | Claude Code | Gemini CLI | Antigravity | Codex | Cursor |
|---|---|---|---|---|---|
| Settings | JSON, 5 levels + `~/.claude.json` | JSON, 4 file layers + env | JSON (CLI `settings.json`, `config/config.json`, `projects/*.json`) + protobuf + `state.vscdb` | TOML layers + profiles + `requirements.toml` | VS Code JSON + SQLite |
| Projects | Path keys in `~/.claude.json`; lossy-encoded transcript folders | `projects.json` path → slug | Project JSON files covering several folders | `cwd` per thread; app has `projects` tables | Path slug + `workspaceStorage` |
| Sessions | JSONL per encoded cwd | JSONL per project, needs replay (legacy JSON) | SQLite + protobuf `.db`, unreadable legacy `.pb`, JSONL transcripts, FTS index (CLI) | Date-filed JSONL + SQLite index | SQLite key-value + JSONL transcripts |
| Memory / rules | CLAUDE.md hierarchy, `rules/`, auto memory | GEMINI.md hierarchy (scans down), `@` imports | AGENTS.md / GEMINI.md upward only, `rules/*.md` with `trigger` | AGENTS(.override).md root → cwd | `.mdc` rules, AGENTS.md |
| Skills | `~/.claude/skills`, `.claude/skills`, plugin | `.gemini/skills`, `.agents/skills`, `~/.gemini/skills`, `~/.agents/skills` | `.agents/skills`, `~/.gemini/config/skills` (+ CLI and IDE extras) | `.agents/skills`, `~/.agents/skills`, `/etc/codex/skills` | `.cursor`, `.agents`, compatibility folders |
| Commands | `commands/*.md` (legacy form of skills) | TOML `commands/` | Converted to skills; workflows deprecated | Prompts deprecated in favour of skills | Not verified |
| Subagents | `agents/*.md` + YAML | `agents/*.md` + YAML | `agents/*.md` or `<n>/agent.md` + YAML | `agents/*.toml` | Not verified |
| Hooks | Settings `hooks` key, 33 events | Settings `hooks` key, 11 events, ms timeouts | `hooks.json`, 6 events, s timeouts | `hooks.json` or `[hooks]`, 14 events, trusted by hash | `hooks.json` (paths not verified) |
| MCP | `~/.claude.json`, `.mcp.json` (`mcpServers`) | settings.json `mcpServers` (`url`, `httpUrl`) | `mcp_config.json` (`serverUrl`) | `config.toml` `[mcp_servers]` | `mcp.json` |
| Plugins / extensions | `plugins/` + `.claude-plugin/plugin.json` | `extensions/` + `gemini-extension.json` | `plugins/` + `plugin.json` | `.codex-plugin/plugin.json` + marketplaces | `plugins/` |
| Official machine-readable API | `claude plugin list --json`, `claude agents --json` | Prompt output only | `agy plugin list --json`; prompt output | `codex app-server` JSON-RPC | None |
| Running-instance signal | Official command + pid registry | Process scan only | Process scan, index status, lock files | Lock folders, processes | Process scan |
| Layout stability | Config stable; transcripts unstable | Sunset | Lowest | Medium to low | Internal |

**What the provider abstraction must absorb**

- **Config format:** JSON, TOML, Markdown with frontmatter, SQLite, protobuf.
- **Session layout:** by encoded path, by slug, by date with `cwd` inside, or flat by UUID with a separate index.
- **Project model:** a path key, a path-to-slug registry, a multi-folder project object, or a `cwd` string.
- **Hook event names differ in every tool.**
- **Capability flags needed per tool:** sessions readable (full, partial, none); projects explicit or derived from cwd; commands deprecated; hooks schema variant.

---

## 9. Shared files with several readers

An item on disk can be consumed by more than one tool. The inventory must merge such items by path and list every consumer.

| File or folder | Read by | Evidence |
|---|---|---|
| `~/.gemini/GEMINI.md` | Gemini CLI, all Antigravity surfaces | [D] |
| `~/.gemini/skills/` | Gemini CLI, Antigravity CLI | [D] |
| `~/.agents/skills/` | Gemini CLI, Codex, Cursor (not listed in the Antigravity docs) | [D] |
| `<proj>/.agents/skills/` | Gemini CLI, Antigravity, Codex, Cursor | [D] |
| `AGENTS.md` | Codex, Antigravity, Cursor; Claude Code when no CLAUDE.md exists; Gemini CLI if `context.fileName` includes it | [D] |
| `CLAUDE.md` | Claude Code; Cursor reads it for compatibility | [D] |
| `~/.claude/projects/` transcripts | Claude Code CLI and the Claude desktop Code tab | [D][O] |
| `~/.claude/plugins/`, `~/.gemini/extensions/` | Their own tool; Antigravity can import from both | [D] |

**Scope pitfalls**

- When the working directory is the home folder, `~/.agents/` acts as a workspace `.agents/` for Antigravity and Gemini CLI. Classify scope from the consumer's point of view.
- A `~/.agents/rules/` folder can exist (written by third-party skill installers) but is not a documented global location for any of these tools [O].
- Emerging shared standards: AGENTS.md, Agent Skills (`SKILL.md` with `name` and `description`), a near-common MCP JSON shape, and Claude-style plugin and marketplace layouts.

---

## 10. Not possible, undocumented or conflicting

### Not possible

- Reading Antigravity legacy `conversations/*.pb` and `implicit/*.pb` offline.
- Managing ChatGPT desktop data locally.
- Managing standard Claude desktop chat history locally (no local store found).
- Reversing Gemini CLI legacy `tmp/<sha256>` folder names without guessing candidate paths.
- Decoding a Claude Code transcript folder name back to a path.
- Connecting to Claude Code's per-session messaging pipe or socket.

### Undocumented by the vendor

| Tool | Item |
|---|---|
| Claude Code | The transcript record schema (officially internal); all but twelve keys of `~/.claude.json`; the `sessions/<pid>.json` field list and `.key` files; `daemon/` and `jobs/` internals (officially unstable); `agent-<id>.meta.json`, `custom-title.json`; the MCP log location; managed skill and agent paths on Windows and macOS; how outside edits to `~/.claude.json` are handled; non-ASCII handling and the hash in folder-name encoding |
| Claude desktop | The `Claude-Data` location on Windows; the desktop-extension install folder; where first-party local Cowork transcripts live; the Linux data folder |
| Gemini CLI | Where hook fingerprints are stored; the `trustedFolders.json` schema; the `/resume save` file path; the exact directory of `extension-enablement.json`; any JSON output for listing commands; any running-instance marker |
| Antigravity | Everything about conversation storage, format and retention; the `presence/` semantics; the CLI secrets-file path; the managed settings location; App and IDE settings files; macOS and Linux user-data paths; the protobuf schemas; any official JSON listing for conversations, skills or MCP |
| Codex | Where hook trust is stored; the Windows system `config.toml`; the SQLite schemas; the desktop app's state files |
| Cursor | The chat-history key-value schema and the transcript folder |

### Conflicting

| Topic | Conflict | Position taken here |
|---|---|---|
| Claude desktop paths on Windows | Docs say `%APPDATA%\Claude`; the observed MSIX build uses `%LOCALAPPDATA%\Claude-Data\` | Probe all candidates |
| Claude desktop chat storage | A marketing page says chats sync with the account; no page states whether a local copy exists | Treat as not manageable locally |
| `claude agents` coverage | One doc reading lists interactive and background sessions; another describes background sessions | Verify at implementation time; fall back to the session registry |
| Gemini CLI project folders | Docs say `<project_hash>`; source uses a slug | Support both |
| Gemini CLI folder-trust default | Two doc pages disagree | Read the effective setting, do not assume |
| Gemini CLI `save_memory` target | Older behaviour appended to `~/.gemini/GEMINI.md`; current docs do not describe it | Do not rely on a fixed header |
| Antigravity plugin install path | Docs say `~/.gemini/config/plugins`; one search snippet said `~/.gemini/antigravity-cli/plugins` | Use the documented path; probe the other |
| Antigravity `user_settings.pb` | A community guide says it is encrypted; it was plain protobuf on the observed machine | Treat as opaque |
| Antigravity announced files | A changelog announced `antigravity-cli/cache/projects.json`; the file was absent | Do not depend on it |
| Codex archived sessions | `archived_sessions/` is described by the community, not confirmed in the docs | Probe, do not assume |

---

## 11. Sources

### Claude Code

- https://code.claude.com/docs/en/claude-directory
- https://code.claude.com/docs/en/settings
- https://code.claude.com/docs/en/settings-reference
- https://code.claude.com/docs/en/managed-settings
- https://code.claude.com/docs/en/env-vars
- https://code.claude.com/docs/en/memory
- https://code.claude.com/docs/en/skills
- https://code.claude.com/docs/en/sub-agents
- https://code.claude.com/docs/en/hooks
- https://code.claude.com/docs/en/mcp
- https://code.claude.com/docs/en/managed-mcp
- https://code.claude.com/docs/en/plugins/loading
- https://code.claude.com/docs/en/plugins/install
- https://code.claude.com/docs/en/plugins/manifest-reference
- https://code.claude.com/docs/en/plugins/cli-reference
- https://code.claude.com/docs/en/sessions
- https://code.claude.com/docs/en/checkpointing
- https://code.claude.com/docs/en/data-usage
- https://code.claude.com/docs/en/authentication
- https://code.claude.com/docs/en/agent-view
- https://code.claude.com/docs/en/cross-session-messaging
- https://code.claude.com/docs/en/cli-reference
- https://code.claude.com/docs/en/commands
- https://code.claude.com/docs/en/debug-your-config
- https://code.claude.com/docs/en/errors
- https://code.claude.com/docs/en/setup
- https://code.claude.com/docs/en/statusline
- https://code.claude.com/docs/en/keybindings
- https://code.claude.com/docs/en/vs-code
- https://code.claude.com/docs/en/jetbrains
- https://code.claude.com/docs/en/agent-sdk/sessions
- https://code.claude.com/docs/en/agent-sdk/typescript

### Claude desktop

- https://code.claude.com/docs/en/desktop
- https://code.claude.com/docs/en/desktop-linux
- https://claude.com/docs/third-party/claude-desktop/data-storage
- https://claude.com/docs/cowork/hipaa-setup
- https://claude.com/docs/connectors/building/mcpb.md
- https://claude.com/download
- https://support.claude.com/en/articles/13455879-cowork-for-team-and-enterprise-plans
- https://support.claude.com/en/articles/16761823-claude-cowork-and-chat-are-one-claude
- https://modelcontextprotocol.io/docs/develop/connect-local-servers
- Third-party: https://github.com/anthropics/claude-code/issues/25579 · https://github.com/anthropics/claude-code/issues/26073 · https://github.com/anthropics/claude-code/issues/29373 · https://github.com/anthropics/claude-code/issues/68484

### Gemini CLI

- https://developers.googleblog.com/en/an-important-update-transitioning-gemini-cli-to-antigravity-cli/
- https://geminicli.com/docs/reference/configuration/
- https://geminicli.com/docs/cli/session-management/
- https://geminicli.com/docs/cli/cli-reference/
- https://geminicli.com/docs/cli/gemini-md/
- https://geminicli.com/docs/cli/skills/
- https://geminicli.com/docs/cli/custom-commands/
- https://geminicli.com/docs/core/subagents/
- https://geminicli.com/docs/hooks/
- https://geminicli.com/docs/reference/policy-engine/
- https://geminicli.com/docs/extensions/reference/
- https://geminicli.com/docs/cli/checkpointing/
- https://geminicli.com/docs/tools/memory/
- https://geminicli.com/docs/cli/auto-memory/
- https://geminicli.com/docs/tools/mcp-server/
- https://geminicli.com/docs/cli/trusted-folders/
- https://geminicli.com/docs/ide-integration/
- Source: https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/config/storage.ts
- Source: https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/config/projectRegistry.ts
- Source: https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/services/chatRecordingService.ts
- Source: https://github.com/google-gemini/gemini-cli/blob/main/packages/cli/src/config/extensions/extensionEnablement.ts
- Source: https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/ide/ide-connection-utils.ts
- Source: https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/utils/paths.ts
- Source: https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/services/keychainService.ts
- https://github.com/google-gemini/gemini-cli/pull/23749

### Antigravity

- https://antigravity.google/docs/getting-started
- https://antigravity.google/docs/customization-discovery/
- https://antigravity.google/docs/settings/
- https://antigravity.google/docs/rules
- https://antigravity.google/docs/skills
- https://antigravity.google/docs/mcp
- https://antigravity.google/docs/hooks
- https://antigravity.google/docs/plugins
- https://antigravity.google/docs/build-plugins/
- https://antigravity.google/docs/subagents
- https://antigravity.google/docs/sidecars/
- https://antigravity.google/docs/projects
- https://antigravity.google/docs/permissions
- https://antigravity.google/docs/artifacts
- https://antigravity.google/docs/enterprise/
- https://antigravity.google/docs/cli/conversations
- https://antigravity.google/docs/cli/commands/resume
- https://antigravity.google/docs/cli/reference
- https://antigravity.google/docs/cli/using
- https://antigravity.google/docs/cli/troubleshooting
- https://antigravity.google/docs/cli/gcli-migration
- https://antigravity.google/docs/ide/workflows
- https://antigravity.google/docs/migration/workflows-to-skills
- https://github.com/google-antigravity/antigravity-cli (changelog)
- Third-party: https://github.com/ag-donald/Antigravity-Database-Manager · https://github.com/Arlowen/antigravity-decryptor · https://github.com/arashz/antigravity_decryptor · https://github.com/mjacobs/agy-reader · https://kerrick.blog/posts/2026/a-power-user-guide-for-google-antigravity/ · https://discuss.ai.google.dev/t/how-can-we-read-conversations-that-weve-had-with-our-antigravity-assistants-from-other-programs/134342

### Codex

- https://learn.chatgpt.com/docs/config-file/config-reference
- https://learn.chatgpt.com/docs/config-file/config-basic
- https://learn.chatgpt.com/docs/agent-configuration/agents-md
- https://learn.chatgpt.com/docs/build-skills
- https://learn.chatgpt.com/docs/app-server
- https://learn.chatgpt.com/docs/hooks
- https://learn.chatgpt.com/docs/customization/memories.md
- https://learn.chatgpt.com/docs/enterprise/managed-configuration.md
- https://learn.chatgpt.com/docs/environments/network-file-systems.md
- https://developers.openai.com/codex/subagents
- https://developers.openai.com/codex/rules
- https://developers.openai.com/codex/custom-prompts
- https://developers.openai.com/codex/auth
- https://github.com/openai/codex/tree/main/docs
- Source: https://github.com/openai/codex/blob/main/codex-rs/state/src/lib.rs
- Third-party: https://codex.danielvaughan.com/2026/03/30/codex-cli-thread-search-session-management

### Cursor and ChatGPT

- https://cursor.com/docs/mcp
- https://cursor.com/docs/rules
- https://cursor.com/docs/skills
- https://www.ghacks.net/2024/07/08/chatgpts-macos-app-was-storing-chats-in-plain-text-but-it-has-been-patched/
