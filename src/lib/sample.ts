// Sample data for developing the UI in a plain browser (`npm run dev`).
// It is loaded only in development and only outside the desktop window; the
// real app always reads from the Rust core. Nothing here is real.

import type {
  Body,
  CatalogCompanionFile,
  CatalogDetail,
  CatalogItem,
  CatalogKind,
  CatalogSearchResult,
  Change,
  DuplicateSkillGroup,
  Entity,
  Inventory,
  Kind,
  McpEditDraft,
  PendingPlan,
  Receipt,
  RestoreReport,
  Scope,
  SkillDiff,
  SkillExtraFile,
  Status,
  TrashEntry,
} from "./api";
import type { Edge } from "./bindings/Edge";
import type { ToolCommand } from "./bindings/ToolCommand";

const HOME = "C:\\Users\\sample";
const NOW = Date.UTC(2026, 10, 19, 12, 0);
const DAY = 86_400_000;

let serial = 0;

function entity(kind: Kind, name: string, extra: Partial<Entity> = {}): Entity {
  serial += 1;
  return {
    id: `${kind}:sample${serial.toString().padStart(4, "0")}`,
    provider: "claude",
    kind,
    scope: "user",
    name,
    description: null,
    source: { path: `${HOME}\\.claude\\${kind}\\${name}`, pointer: null },
    project: null,
    consumers: ["claude-code", "claude-desktop"],
    status: "active",
    sizeBytes: 1024 * (1 + (serial % 37)),
    modifiedMs: NOW - (serial % 60) * DAY,
    sensitive: false,
    attrs: {},
    ...extra,
  };
}

const PROJECTS = ["storefront", "billing-api", "docs-site", "ml-notebooks", "infra", "old-prototype"];
// Sessions are spread unevenly, as on a real machine: a third belong to the first project.
const SPREAD = [0, 1, 0, 2, 3, 0, 1, 4, 5, 0, 2, 1];

function buildEntities(): Entity[] {
  serial = 0;
  const items: Entity[] = [];
  const projectKey = (name: string) => `c:/work/${name}`;

  PROJECTS.forEach((name, index) => {
    const gone = name === "old-prototype";
    items.push(
      entity("project", name, {
        scope: "project",
        project: projectKey(name),
        description: `C:\\work\\${name}`,
        source: { path: `C:\\work\\${name}`, pointer: null },
        status: gone ? "orphaned" : "active",
        sizeBytes: (index + 1) * 18_500_000,
        modifiedMs: null,
        attrs: {
          path: `C:\\work\\${name}`,
          folderExists: !gone,
          knownFrom: ["state", "transcripts"],
          sessions: 4 + index * 3,
          transcriptBytes: (index + 1) * 18_500_000,
          lastActivity: new Date(NOW - index * 3 * DAY).toISOString(),
          autoMemory: index % 2 === 0,
        },
      }),
    );
  });

  const titles = ["Fix the login redirect", "Add CSV export", "Refactor the price rules", "Investigate flaky test", "Write the migration", "Review the PR"];
  for (let i = 0; i < 64; i += 1) {
    const project = PROJECTS[SPREAD[i % SPREAD.length]];
    items.push(
      entity("session", `${titles[i % titles.length]} #${i + 1}`, {
        scope: "project",
        project: projectKey(project),
        source: { path: `${HOME}\\.claude\\projects\\C--work-${project}\\${i.toString(16).padStart(8, "0")}.jsonl`, pointer: null },
        sizeBytes: 220_000 + i * 97_531,
        modifiedMs: NOW - i * 0.6 * DAY,
        attrs: {
          sessionId: `${i.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`,
          cwd: `C:\\work\\${project}`,
          userMessages: 6 + (i % 20),
          assistantMessages: 9 + (i % 31),
          records: 120 + i * 7,
          startedFrom: i % 4 === 0 ? "claude-desktop" : "cli",
          stillBeingWritten: i === 0,
          gitBranch: i % 3 === 0 ? "main" : "feature/work",
        },
      }),
    );
  }

  for (const item of items) {
    if (item.kind === "project") {
      item.attrs.sessions = items.filter((other) => other.kind === "session" && other.project === item.project).length;
    }
  }

  const skills: [string, Scope, string][] = [
    ["code-review", "user", "Reviews a diff for bugs and risky changes."],
    ["release-notes", "user", "Drafts release notes from merged pull requests."],
    ["sql-tuning", "user", "Explains query plans and suggests indexes."],
    ["test-writer", "user", "Writes unit tests for the selected function."],
    ["api-conventions", "project", "House rules for REST endpoints in this repo."],
    ["deploy-checklist", "project", "Pre-deployment checks for the storefront."],
    ["figma-to-code", "plugin", "Turns a Figma frame into components."],
    ["diagram", "plugin", "Draws architecture diagrams."],
  ];
  for (const [name, scope, description] of skills) {
    items.push(
      entity("skill", name, {
        scope,
        description,
        project: scope === "project" ? projectKey("storefront") : null,
        source: { path: `${HOME}\\.claude\\skills\\${name}\\SKILL.md`, pointer: null },
        attrs: { folder: `${HOME}\\.claude\\skills\\${name}`, files: 3, ...(scope === "plugin" ? { plugin: "design@official" } : {}) },
      }),
    );
  }

  items.push(entity("memory", "CLAUDE.md", { description: null, source: { path: `${HOME}\\.claude\\CLAUDE.md`, pointer: null } }));
  for (const project of PROJECTS.slice(0, 4)) {
    items.push(entity("memory", "CLAUDE.md", { scope: "project", project: projectKey(project), source: { path: `C:\\work\\${project}\\CLAUDE.md`, pointer: null } }));
    items.push(entity("memory", "MEMORY.md", { scope: "project", project: projectKey(project), description: "Auto memory written by Claude Code", attrs: { auto: true } }));
  }

  items.push(entity("command", "git:commit", { description: "Write a commit message for the staged changes." }));
  items.push(entity("agent", "reviewer", { description: "Reviews code changes before a commit.", attrs: { model: "sonnet" } }));
  items.push(entity("agent", "researcher", { scope: "project", project: projectKey("docs-site"), description: "Finds and summarises sources." }));

  items.push(entity("hook", "PreToolUse [Bash]", { description: "node scripts/check-command.js", sizeBytes: 0, source: { path: `${HOME}\\.claude\\settings.json`, pointer: "/hooks/PreToolUse/0/hooks/0" }, attrs: { event: "PreToolUse", matcher: "Bash", type: "command", action: "node scripts/check-command.js" } }));
  items.push(entity("hook", "Stop", { scope: "project", project: projectKey("storefront"), description: "npm run lint", sizeBytes: 0, attrs: { event: "Stop", matcher: "", type: "command", action: "npm run lint" } }));

  const servers: [string, Scope, Status, string][] = [
    ["filesystem", "user", "active", "npx -y @modelcontextprotocol/server-filesystem C:\\work"],
    ["postgres", "project-local", "active", "uvx postgres-mcp"],
    ["search", "project", "active", "https://mcp.example.invalid/search"],
    ["legacy-db", "project-local", "disabled", "node legacy-db.js"],
  ];
  for (const [name, scope, status, description] of servers) {
    items.push(
      entity("mcp-server", name, {
        scope,
        status,
        description,
        sizeBytes: 0,
        project: scope === "user" ? null : projectKey("billing-api"),
        source: { path: `${HOME}\\.claude.json`, pointer: `/mcpServers/${name}` },
        attrs: { transport: description.startsWith("http") ? "http" : "stdio", envNames: name === "postgres" ? ["DATABASE_URL"] : [], headerNames: [] },
      }),
    );
  }

  items.push(entity("plugin", "design", { description: "Design tools: Figma import and diagrams.", sizeBytes: 31_400_000, attrs: { pluginId: "design@official", marketplace: "official", version: "2.4.0", files: 412 } }));
  items.push(entity("plugin", "old-linter", { status: "broken", description: null, sizeBytes: 0, attrs: { pluginId: "old-linter@community", marketplace: "community", version: "0.3.1", files: 0 } }));

  items.push(entity("setting", "settings.json", { source: { path: `${HOME}\\.claude\\settings.json`, pointer: null }, attrs: { keys: ["model", "enabledPlugins", "hooks", "theme"] } }));
  items.push(entity("setting", ".claude.json", { sensitive: true, sizeBytes: 219_000, description: "Global state written by Claude Code: account, MCP servers, per-project state.", source: { path: `${HOME}\\.claude.json`, pointer: null }, attrs: { keyCount: 95, projectEntries: 6 } }));

  // What each session used, the way the core reports it: a name, a count,
  // and the id of the local item when there is one.
  const idOf = (kind: Kind, name: string) => items.find((item) => item.kind === kind && item.name === name)?.id ?? null;
  const use = (kind: Kind, name: string, count: number, as: string = name) => ({ name: as, count, id: idOf(kind, name) });
  items
    .filter((item) => item.kind === "session")
    .forEach((session, i) => {
      const skills: unknown[] = [];
      const servers: unknown[] = [];
      const agents: unknown[] = [];
      const plugins: unknown[] = [];
      if (i % 2 === 0) skills.push(use("skill", "code-review", 3 + (i % 7)));
      if (i % 3 === 0) skills.push(use("skill", "test-writer", 1 + (i % 4)));
      if (session.project === projectKey("storefront")) skills.push(use("skill", "deploy-checklist", 2));
      if (i % 6 === 1) {
        skills.push(use("skill", "figma-to-code", 12, "design:figma-to-code"));
        plugins.push(use("plugin", "design", 12));
      }
      if (i % 8 === 3) skills.push({ name: "pdf", count: 2, id: null });
      if (i % 2 === 1) servers.push(use("mcp-server", "filesystem", 20 + i));
      if (session.project === projectKey("billing-api")) servers.push(use("mcp-server", "postgres", 9 + (i % 5)));
      if (i % 5 === 0) servers.push({ name: "claude.ai Gmail", count: 3, id: null });
      if (i % 4 === 0) agents.push(use("agent", "reviewer", 1));
      if (i % 3 === 1) agents.push({ name: "Explore", count: 2, id: null, builtIn: true });
      const lists = { usedSkills: skills, usedMcpServers: servers, usedAgents: agents, usedPlugins: plugins };
      for (const [key, list] of Object.entries(lists)) {
        if (list.length > 0) {
          session.attrs[key] = list;
        }
      }
    });

  return items;
}

/** The relations the core would report for these items. */
function buildEdges(entities: Entity[]): Edge[] {
  const edges: Edge[] = [];
  const projects = new Map(entities.filter((item) => item.kind === "project").map((item) => [item.project, item.id]));
  const plugins = new Map(entities.filter((item) => item.kind === "plugin").map((item) => [item.attrs.pluginId, item.id]));
  for (const item of entities) {
    const project = item.kind === "project" ? undefined : projects.get(item.project);
    if (project) {
      edges.push({ from: project, to: item.id, rel: "contains" });
    }
    const plugin = plugins.get(item.attrs.plugin);
    if (plugin) {
      edges.push({ from: plugin, to: item.id, rel: "provides" });
    }
    for (const key of ["usedSkills", "usedMcpServers", "usedAgents", "usedPlugins"]) {
      const list = item.attrs[key];
      for (const used of Array.isArray(list) ? (list as { id: string | null }[]) : []) {
        if (used.id !== null) {
          edges.push({ from: item.id, to: used.id, rel: "uses" });
        }
      }
    }
  }
  return edges;
}

// Session-only state, so the delete and restore flows can be tried in a browser.
let editing = false;
/** What a pretend delete hides: a whole project (by key) or one item (by id). */
interface Hidden {
  projectKey?: string;
  entityId?: string;
}
const hidden = new Map<string, Hidden>();
let trash: TrashEntry[] = [];
let pending: {
  planId: string;
  hide: Hidden;
  summary: string;
  original: string;
  bytes: number;
  files: number;
  output: string;
  /** Set when the kept copy is a value that the tool puts back. */
  undo?: ToolCommand;
} | null = null;
let planSerial = 0;

function isHidden(item: Entity): boolean {
  for (const entry of hidden.values()) {
    if (entry.entityId === item.id || (entry.projectKey !== undefined && entry.projectKey === item.project)) {
      return true;
    }
  }
  return false;
}

export function sampleInventory(): Inventory {
  const entities = buildEntities().filter((item) => !isHidden(item));
  const kinds: Kind[] = ["project", "session", "memory", "skill", "command", "agent", "hook", "mcp-server", "plugin", "setting"];
  return {
    providers: [
      {
        info: {
          id: "claude",
          name: "Claude",
          surfaces: [
            { id: "claude-code", name: "Claude Code" },
            { id: "claude-desktop", name: "Claude desktop" },
          ],
          docsUrl: "https://code.claude.com/docs/en/claude-directory",
        },
        detection: {
          surfaces: [
            { surface: "claude-code", installed: true, version: null, roots: [`${HOME}\\.claude`, `${HOME}\\.claude.json`], notes: [] },
            {
              surface: "claude-desktop",
              installed: true,
              version: null,
              roots: [`${HOME}\\AppData\\Local\\Claude-Data\\claude_sample`],
              notes: ["Chat conversations are kept with your account, not in local files, so they are not listed."],
            },
          ],
        },
        capabilities: { kinds: [] },
      },
    ],
    entities,
    edges: buildEdges(entities),
    diagnostics: [
      { level: "info", provider: "claude", message: "3 transcript record(s) of unrecognised type were skipped (future-record). The transcript format is internal to Claude Code and changes between versions.", path: null },
      { level: "warn", provider: "claude", message: "Plugin old-linter@community is recorded as installed but its folder is missing.", path: null },
    ],
    disk: [
      { surface: "claude-desktop", label: "vm_bundles", path: `${HOME}\\AppData\\Local\\Claude-Data\\claude_sample\\vm_bundles`, bytes: 9_651 * 1_048_576, files: 16 },
      { surface: "claude-code", label: "cli versions (~/.local/share/claude)", path: `${HOME}\\.local\\share\\claude`, bytes: 1_084 * 1_048_576, files: 3 },
      { surface: "claude-code", label: "projects", path: `${HOME}\\.claude\\projects`, bytes: 473 * 1_048_576, files: 272 },
      { surface: "claude-desktop", label: "Cache", path: `${HOME}\\AppData\\Local\\Claude-Data\\claude_sample\\Cache`, bytes: 283 * 1_048_576, files: 1248 },
      { surface: "claude-code", label: "plugins", path: `${HOME}\\.claude\\plugins`, bytes: 87 * 1_048_576, files: 2386 },
      { surface: "claude-code", label: "file-history", path: `${HOME}\\.claude\\file-history`, bytes: 41 * 1_048_576, files: 2361 },
      { surface: "claude-code", label: "skills", path: `${HOME}\\.claude\\skills`, bytes: 9 * 1_048_576, files: 481 },
      { surface: "claude-code", label: "(loose files)", path: `${HOME}\\.claude`, bytes: 2_100_000, files: 11 },
    ],
    counts: kinds.map((kind) => ({ kind, count: entities.filter((item) => item.kind === kind).length })),
    scannedAtMs: NOW,
    durationMs: 1284,
    readOnly: !editing,
  };
}

export function sampleSetEditing(enabled: boolean): boolean {
  editing = enabled;
  return enabled;
}

function samplePlanDeleteSession(session: Entity): PendingPlan {
  if (session.attrs.stillBeingWritten === true) {
    throw new Error("This session is open in Claude Code right now (process 4242). Close it, rescan, and try again.");
  }
  const sessionId = String(session.attrs.sessionId);
  const transcript = session.source.path;
  const summary = `Delete session ${session.name}`;
  planSerial += 1;
  pending = {
    planId: `plan-${planSerial}`,
    hide: { entityId: session.id },
    summary,
    original: transcript,
    bytes: session.sizeBytes,
    files: 9,
    output: "",
  };
  return {
    planId: pending.planId,
    plan: {
      summary,
      steps: [
        `Move the conversation and its files (9 file(s), ${(session.sizeBytes / 1_048_576).toFixed(1)} MB) to agentropy's trash for 30 days.`,
        "Nothing else is changed. Your project files are not touched.",
      ],
      ops: [
        { op: "trash", path: transcript },
        { op: "trash", path: transcript.replace(/\.jsonl$/, "") },
        { op: "trash", path: `${HOME}\\.claude\\file-history\\${sessionId}` },
      ],
      warnings: [
        "Until you restore it, this session cannot be resumed or rewound in Claude Code.",
        "Prompts you typed in this session stay in Claude Code's prompt recall (history.jsonl).",
        ...(session.attrs.startedFrom === "claude-desktop"
          ? ["This session was started in the Claude desktop app. It may stay in that app's list, but will no longer open there."]
          : []),
      ],
      toolPreview: null,
      reversible: true,
      confirmWord: null,
    },
  };
}

const VERSION_CONTROL = "If the project is under version control, the removal shows up there as a change.";

function samplePlanDeleteSkill(skill: Entity): PendingPlan {
  if (skill.scope === "plugin") {
    throw new Error(
      `This skill comes with the plugin ${String(skill.attrs.plugin)}, so it cannot be removed on its own. To stop using it, disable or uninstall the plugin in Claude Code (/plugin).`,
    );
  }
  const folder = String(skill.attrs.folder);
  const summary = `Delete skill ${skill.name}`;
  planSerial += 1;
  pending = { planId: `plan-${planSerial}`, hide: { entityId: skill.id }, summary, original: folder, bytes: skill.sizeBytes, files: 3, output: "" };
  return {
    planId: pending.planId,
    plan: {
      summary,
      steps: [
        `Move the skill (3 file(s), ${Math.ceil(skill.sizeBytes / 1024)} KB) to agentropy's trash for 30 days.`,
        "Claude Code stops offering this skill. Nothing else is changed.",
      ],
      ops: [{ op: "trash", path: folder }],
      warnings: [
        ...(skill.scope === "project" ? [`This skill is in your project folder (${folder}), not in Claude Code's own data. ${VERSION_CONTROL}`] : []),
        ...(skill.name === "code-review" ? ["32 session(s) on this machine used this skill. Their transcripts are not changed."] : []),
      ],
      toolPreview: null,
      reversible: true,
      confirmWord: null,
    },
  };
}

function samplePlanDeleteMemory(memory: Entity): PendingPlan {
  const path = memory.source.path;
  const summary = `Delete memory file ${memory.name}`;
  planSerial += 1;
  pending = { planId: `plan-${planSerial}`, hide: { entityId: memory.id }, summary, original: path, bytes: memory.sizeBytes, files: 1, output: "" };
  const warnings =
    memory.attrs.auto === true
      ? ["MEMORY.md is the index of this project's auto memory. The notes beside it stay, but Claude Code will not load them until an index exists again."]
      : memory.scope === "project"
        ? [`This file is in your project folder (${path}), not in Claude Code's own data. ${VERSION_CONTROL}`]
        : ["This is your personal CLAUDE.md. Its instructions apply in every project."];
  return {
    planId: pending.planId,
    plan: {
      summary,
      steps: [
        `Move ${memory.name} (${Math.ceil(memory.sizeBytes / 1024)} KB) to agentropy's trash for 30 days.`,
        "Claude Code no longer loads it when a session starts. Nothing else is changed.",
      ],
      ops: [{ op: "trash", path }],
      warnings: [...warnings, "Sessions that are already open keep the instructions they loaded when they started."],
      toolPreview: null,
      reversible: true,
      confirmWord: null,
    },
  };
}

function samplePlanRemoveServer(server: Entity): PendingPlan {
  const name = server.name;
  const scope = server.scope === "user" ? "user" : server.scope === "project" ? "project" : "local";
  const cwd = scope === "user" ? null : "C:\\work\\billing-api";
  const file = scope === "project" ? "C:\\work\\billing-api\\.mcp.json" : server.source.path;
  const program = `${HOME}\\.local\\bin\\claude.exe`;
  const summary = `Remove MCP server ${name}`;
  const undo: ToolCommand = { program, args: ["mcp", "add-json", "-s", scope, name, "{value}"], cwd };
  planSerial += 1;
  pending = {
    planId: `plan-${planSerial}`,
    hide: { entityId: server.id },
    summary,
    original: `MCP server ${name} (in ${file})`,
    bytes: 148,
    files: 1,
    output: `Removed MCP server ${name} from ${scope} config`,
    undo,
  };
  return {
    planId: pending.planId,
    plan: {
      summary,
      steps: [
        "Keep a copy of this server's definition in agentropy's trash for 30 days. The copy includes its secrets (environment values, headers) and stays on this machine.",
        `Ask Claude Code to remove the server: claude mcp remove ${name} -s ${scope}${cwd ? `, run in ${cwd}` : ""}.`,
        ...(scope === "project" ? [`This changes ${file} in your project folder.`] : []),
      ],
      ops: [
        { op: "keep-value", path: file, pointer: `/mcpServers/${name}`, name: `MCP server ${name}`, undo },
        { op: "run-tool", program, args: ["mcp", "remove", name, "-s", scope], cwd },
      ],
      warnings: [
        ...(scope === "project" ? [`.mcp.json is shared with everyone who works on this project. ${VERSION_CONTROL}`] : []),
        "Claude Code sessions that are already open keep the server until they are restarted.",
      ],
      toolPreview: null,
      reversible: true,
      confirmWord: null,
    },
  };
}

export function samplePlanDelete(id: string): PendingPlan {
  const project = buildEntities().find((item) => item.id === id);
  if (project?.kind === "session") {
    return samplePlanDeleteSession(project);
  }
  if (project?.kind === "skill") {
    return samplePlanDeleteSkill(project);
  }
  if (project?.kind === "memory") {
    return samplePlanDeleteMemory(project);
  }
  if (project?.kind === "mcp-server") {
    return samplePlanRemoveServer(project);
  }
  if (project?.kind === "hook") {
    const path = project.source.path;
    const summary = `Remove hook ${project.name}`;
    planSerial += 1;
    pending = { planId: `plan-${planSerial}`, hide: { entityId: project.id }, summary, original: path, bytes: 256, files: 1, output: "" };
    return {
      planId: pending.planId,
      plan: {
        summary,
        steps: [
          `Back up ${path} to agentropy's trash for 30 days.`,
          `Remove hook ${project.name} while preserving all other settings.`,
        ],
        ops: [{ op: "backup", path }, { op: "write", path, before_hash: "sample-hash", after: "{}" }],
        warnings: [],
        toolPreview: null,
        reversible: true,
        confirmWord: null,
      },
    };
  }
  if (!project || project.kind !== "project" || !project.project) {
    throw new Error("This kind of item cannot be deleted in this version yet.");
  }
  if (project.name === "storefront") {
    throw new Error("A Claude Code session is open in this project (process 4242). Close it, rescan, and try again.");
  }
  const path = project.source.path;
  const shared = project.name === "billing-api";
  planSerial += 1;
  pending = {
    planId: `plan-${planSerial}`,
    hide: { projectKey: project.project },
    summary: `Delete Claude Code's records of ${project.name}`,
    original: `${HOME}\\.claude\\projects\\C--work-${project.name}`,
    bytes: 38_797_312,
    files: 14,
    output: `Purged 2 items for ${path}.`,
  };
  return {
    planId: pending.planId,
    plan: {
      summary: `Delete Claude Code's records of ${project.name}`,
      steps: [
        `Keep a copy of ${String(project.attrs.sessions)} session(s) and their notes (37.0 MB) in agentropy's trash for 30 days.`,
        "Ask Claude Code to remove its records of this project: sessions, notes, prompt history and the entry in its project list.",
        `Your project folder (${path}) and the files in it are not touched.`,
      ],
      ops: [
        { op: "backup", path: `${HOME}\\.claude\\projects\\C--work-${project.name}` },
        { op: "run-tool", program: "claude", args: ["purge", path, "--yes"], cwd: null },
      ],
      warnings: [
        ...(shared
          ? [
              "This transcript folder is shared with another project: C:\\work\\billing\\api. Claude Code removes the whole folder, so 2 session(s) of that project are removed too. They are included in the trash copy.",
              "MCP servers set up only for this project are removed and are not kept in the trash: postgres, legacy-db.",
            ]
          : []),
        "The prompt history and the project-list entry cannot be restored from the trash.",
      ],
      toolPreview: [
        `Purge plan for ${path}:`,
        "",
        `  dir:    ${HOME}\\.claude\\projects\\C--work-${project.name}`,
        "           project transcripts (.jsonl) and memory/",
        `  config: projects["${path.replace(/\\/g, "/")}"]`,
        "           project entry in ~/.claude.json (trust, history, MCP servers)",
        "",
        "Dry run: 2 item(s) would be deleted.",
      ].join("\n"),
      reversible: true,
      confirmWord: shared ? project.name : null,
    },
  };
}

export function sampleApplyPlan(planId: string): Receipt {
  if (!pending || pending.planId !== planId) {
    throw new Error("This plan is out of date. Start the action again.");
  }
  const { hide, summary, original, bytes, files, output, undo } = pending;
  pending = null;
  const createdMs = Date.now();
  const id = `${createdMs}-sample${planSerial}`;
  hidden.set(id, hide);
  trash = [
    {
      id,
      summary,
      provider: "claude",
      createdMs,
      expiresMs: createdMs + 30 * DAY,
      bytes,
      files,
      items: [{ original, stored: "items/0/kept", bytes, files, undo: undo ?? null }],
      completed: true,
    },
    ...trash,
  ];
  return { trashId: id, keptBytes: bytes, keptFiles: files, toolOutput: output };
}

export function sampleListTrash(): TrashEntry[] {
  return trash;
}

export function sampleRestoreTrash(id: string): RestoreReport {
  const entry = trash.find((item) => item.id === id);
  if (!entry) {
    throw new Error("this trash entry does not exist any more");
  }
  trash = trash.filter((item) => item.id !== id);
  hidden.delete(id);
  return { restored: entry.items.map((item) => item.original), skipped: [] };
}

export function sampleDeleteTrash(id: string): void {
  trash = trash.filter((item) => item.id !== id);
}

export function sampleBody(id: string): Body {
  const item = buildEntities().find((entity) => entity.id === id);
  if (item?.sensitive) {
    throw new Error("this item is sensitive, so its content is not shown");
  }
  if (id.startsWith("session:")) {
    throw new Error("The session reader arrives in v0.1. Size, dates and message counts are listed above.");
  }
  if (id.startsWith("project:") || id.startsWith("plugin:")) {
    throw new Error("This item is a folder. Select one of the items inside it to see its content.");
  }
  if (id.startsWith("mcp-server:") || id.startsWith("hook:") || id.startsWith("setting:")) {
    return {
      text: JSON.stringify({ command: "uvx", args: ["postgres-mcp"], env: { DATABASE_URL: "••••••" } }, null, 2),
      language: "json",
      truncated: false,
      masked: true,
      contentHash: null,
      editable: false,
      readonlyReason: null,
    };
  }
  const editable = item?.scope !== "plugin" && item?.scope !== "managed" && item?.scope !== "builtin";
  return {
    text: [
      "---",
      `name: ${item?.name ?? "sample"}`,
      `description: ${item?.description ?? "A sample item."}`,
      "---",
      "",
      `# ${item?.name ?? "Sample"}`,
      "",
      "1. Read the request and the files it names.",
      "2. Make the smallest change that solves it.",
      "3. Report what changed, most important first.",
    ].join("\n"),
    language: "markdown",
    truncated: false,
    masked: false,
    contentHash: editable ? "sample-hash-1" : null,
    editable,
    readonlyReason: editable ? null : "Plugin files are read-only. Copy to a project or user scope to customise.",
  };
}

export function samplePlanChange(change: Change): PendingPlan {
  planSerial += 1;
  return {
    planId: `sample-plan-${planSerial}`,
    plan: {
      summary: `Sample plan (${change.change})`,
      steps: ["Previewed in browser dev mode. Run inside Tauri desktop to apply to disk."],
      ops: [],
      warnings: [],
      toolPreview: null,
      reversible: true,
      confirmWord: null,
    },
  };
}

export function sampleSaveMarkdown(): Receipt {
  return { trashId: "sample-backup", keptBytes: 512, keptFiles: 1, toolOutput: "" };
}

export function sampleFindDuplicateSkills(): DuplicateSkillGroup[] {
  return [];
}

export function sampleDiffSkills(leftId: string, rightId: string): SkillDiff {
  return {
    leftId,
    rightId,
    leftLabel: leftId,
    rightLabel: rightId,
    identical: false,
    diffLines: ["- # Old", "+ # New"],
  };
}

export function sampleGetMcpEditDraft(id: string): McpEditDraft {
  const item = buildEntities().find((e) => e.id === id);
  return {
    entityId: id,
    name: item?.name ?? "sample-mcp",
    scope: item?.scope ?? "user",
    project: item?.project ?? null,
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem"],
    url: null,
    envKeys: [{ key: "API_TOKEN", maskedPreview: "••••••" }],
    headerKeys: [],
  };
}

const SAMPLE_CATALOG: CatalogItem[] = [
  {
    id: "skillssh:github/awesome-copilot:java-springboot",
    kind: "skill",
    name: "java-springboot",
    slug: "java-springboot",
    description: "Spring Boot 3.x and Java 21 best practices, REST controllers, JPA, and testing.",
    author: "github/awesome-copilot",
    category: "awesome-copilot",
    installs: 22185,
    tags: ["skills.sh"],
    source: "web-registry",
    sourceUrl: "https://github.com/github/awesome-copilot/blob/HEAD/skills/java-springboot/SKILL.md",
    downloadUrl: "https://raw.githubusercontent.com/github/awesome-copilot/HEAD/skills/java-springboot/SKILL.md",
    content: null,
    hookPreset: null,
  },
  {
    id: "gh:rrezartprebreza/spring-boot-skills:skills/spring-boot/SKILL.md",
    kind: "skill",
    name: "spring-boot-skills",
    slug: "spring-boot",
    description: "Production-grade Claude Code skills for Java & Spring Boot developers.",
    author: "rrezartprebreza/spring-boot-skills",
    category: "spring-boot",
    installs: 362,
    tags: ["github"],
    source: "github",
    sourceUrl: "https://github.com/rrezartprebreza/spring-boot-skills",
    downloadUrl: "https://raw.githubusercontent.com/rrezartprebreza/spring-boot-skills/HEAD/SKILL.md",
    content: null,
    hookPreset: null,
  },
  {
    id: "aitmpl:agents:programming-languages/java-architect.md",
    kind: "agent",
    name: "java-architect",
    slug: "java-architect",
    description: "Enterprise Java 21+, Spring Boot 3, clean architecture, and JVM performance specialist.",
    author: "davila7/claude-code-templates",
    category: "programming-languages",
    installs: 652,
    tags: ["aitmpl"],
    source: "web-registry",
    sourceUrl: "https://github.com/davila7/claude-code-templates/blob/main/cli-tool/components/agents/programming-languages/java-architect.md",
    downloadUrl: "https://raw.githubusercontent.com/davila7/claude-code-templates/main/cli-tool/components/agents/programming-languages/java-architect.md",
    content: null,
    hookPreset: null,
  },
  {
    id: "aitmpl:hooks:automation/build-on-change.json",
    kind: "hook",
    name: "build-on-change",
    slug: "build-on-change",
    description: "Automatically runs Maven, Gradle, Cargo, or npm build checks when source files change.",
    author: "davila7/claude-code-templates",
    category: "automation",
    installs: 907,
    tags: ["aitmpl"],
    source: "web-registry",
    sourceUrl: "https://github.com/davila7/claude-code-templates/blob/main/cli-tool/components/hooks/automation/build-on-change.json",
    downloadUrl: "https://raw.githubusercontent.com/davila7/claude-code-templates/main/cli-tool/components/hooks/automation/build-on-change.json",
    content: null,
    hookPreset: null,
  },
];

export function sampleSearchCatalog(
  kind: CatalogKind,
  query: string,
  includeGithub: boolean,
): CatalogSearchResult {
  const q = query.trim().toLowerCase();
  if (!q) {
    return { items: [], onlineError: null };
  }
  const items = SAMPLE_CATALOG.filter((item) => {
    if (item.kind !== kind) return false;
    if (!includeGithub && item.source === "github") return false;
    return (
      item.name.toLowerCase().includes(q) ||
      item.slug.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q) ||
      item.author.toLowerCase().includes(q)
    );
  });
  return { items, onlineError: null };
}

export function sampleFetchCatalogDetail(item: CatalogItem): CatalogDetail {
  if (item.kind === "hook") {
    return {
      content: JSON.stringify(
        { hooks: { PostToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: "mvn compile -q" }] }] } },
        null,
        2,
      ),
      description: item.description,
      sourceUrl: item.sourceUrl,
      hookPreset: {
        scope: "user",
        project: null,
        event: "PostToolUse",
        matcher: "Edit|Write",
        handlerType: "command",
        action: "mvn compile -q",
        timeout: 30,
      },
      companionFiles: [],
    };
  }
  const companionFiles: CatalogCompanionFile[] =
    item.kind === "skill"
      ? [
          {
            relativePath: "references/rest-api.md",
            downloadUrl: "https://raw.githubusercontent.com/github/awesome-copilot/HEAD/skills/java-springboot/references/rest-api.md",
            sizeBytes: 9174,
          },
          {
            relativePath: "references/data.md",
            downloadUrl: "https://raw.githubusercontent.com/github/awesome-copilot/HEAD/skills/java-springboot/references/data.md",
            sizeBytes: 6013,
          },
        ]
      : [];
  return {
    content: `---\nname: ${item.slug}\ndescription: "${item.description}"\n---\n\n# ${item.name}\n\nLoaded in browser sample mode from ${item.author}.\n`,
    description: item.description,
    sourceUrl: item.sourceUrl,
    hookPreset: null,
    companionFiles,
  };
}

export function sampleFetchCompanionPreview(downloadUrl: string): string {
  return `# Companion Reference\n\nPreviewed from \`${downloadUrl}\`.\n`;
}

export function sampleFetchSkillCompanions(files: CatalogCompanionFile[]): SkillExtraFile[] {
  return files.map((f) => ({
    relativePath: f.relativePath,
    content: `# ${f.relativePath}\n\nSample companion content.\n`,
  }));
}
