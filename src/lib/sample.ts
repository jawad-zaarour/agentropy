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
import type { HookHandlerType } from "./bindings/HookHandlerType";
import type { HookInput } from "./bindings/HookInput";
import type { SessionPage } from "./bindings/SessionPage";
import type { SessionTurn } from "./bindings/SessionTurn";
import type { ToolCommand } from "./bindings/ToolCommand";
import { MASK, maskArgs, maskUrl, unmaskArgs, unmaskUrl } from "./mask";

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
const SESSIONS = 64;
/** The project whose folder is gone was last used months ago: days before NOW. */
const LONG_AGO = [96.3, 99.1, 103.4, 110.2, 118.5];

/**
 * How many days before NOW each recent session was last active, newest first.
 * Work comes in bursts on weekdays, rarely at a weekend, and thins out further
 * back, as on a real machine.
 */
function sessionAges(count: number): number[] {
  const ages: number[] = [];
  for (let day = 0; ages.length < count; day += 1) {
    const weekday = new Date(NOW - day * DAY).getUTCDay();
    const weekend = weekday === 0 || weekday === 6;
    const busy = [3, 1, 2, 5, 0, 2, 4, 1, 0, 3][day % 10];
    const sessions = weekend ? Number(day % 14 === 5) : day < 28 ? busy : day % 3 === 0 ? Math.min(busy, 2) : 0;
    for (let nth = 0; nth < sessions && ages.length < count; nth += 1) {
      ages.push(day + nth * 0.11);
    }
  }
  return ages;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

/** The other tools of the preview, by provider: the program that reads their files, and the folder they keep them in. */
const OTHER_TOOLS: Record<string, { surface: string; name: string; folder: string }> = {
  codex: { surface: "codex", name: "Codex", folder: ".codex" },
  antigravity: { surface: "antigravity", name: "Antigravity", folder: ".gemini\\config" },
};

/**
 * A few things of Codex and Antigravity, so the preview shows what
 * a machine with several tools looks like: items of each, some that two of
 * them read, and a project they all work in.
 */
function addOtherTools(items: Entity[], projectKey: (name: string) => string): void {
  const app = projectKey("storefront");
  const appFolder = "C:\\work\\storefront";
  const of = (provider: string, kind: Kind, name: string, path: string, extra: Partial<Entity> = {}) =>
    items.push(entity(kind, name, { provider, consumers: [OTHER_TOOLS[provider].surface], source: { path, pointer: null }, ...extra }));
  // What the scan says each is resumed with: agy resumes only its own conversations, not the editor's.
  const resumeWith = (provider: string, id: string, from: string): Record<string, string> => {
    if (provider === "codex") {
      return { resumeCommand: `codex resume ${id} -C .` };
    }
    return from === "Antigravity CLI" ? { resumeCommand: `agy --conversation ${id}` } : {};
  };
  const session = (provider: string, name: string, path: string, daysAgo: number, from: string) => {
    const last = NOW - daysAgo * DAY;
    const sessionId = `${provider}-sample-${daysAgo}`;
    of(provider, "session", name, path, {
      scope: "project",
      project: app,
      sizeBytes: 480_000,
      modifiedMs: last,
      attrs: {
        sessionId,
        cwd: appFolder,
        started: new Date(last - 2_400_000).toISOString(),
        lastActivity: new Date(last).toISOString(),
        userMessages: 4,
        assistantMessages: 11,
        startedFrom: from,
        ...resumeWith(provider, sessionId, from),
      },
    });
  };

  // Codex.
  of("codex", "skill", "release-notes", `${HOME}\\.agents\\skills\\release-notes\\SKILL.md`, {
    description: "Writes release notes from the merged pull requests. Use before a release.",
    attrs: { folder: `${HOME}\\.agents\\skills\\release-notes`, files: 2 },
  });
  of("codex", "skill", "db-migrations", `${appFolder}\\.agents\\skills\\db-migrations\\SKILL.md`, {
    scope: "project",
    project: app,
    description: "Writes and checks database migrations for this project.",
    consumers: ["codex", "antigravity"],
    attrs: { folder: `${appFolder}\\.agents\\skills\\db-migrations`, files: 3 },
  });
  of("codex", "agent", "planner", `${HOME}\\.codex\\agents\\planner.toml`, { description: "Plans the work before it starts." });
  of("codex", "memory", "AGENTS.md", `${appFolder}\\AGENTS.md`, { scope: "project", project: app, consumers: ["codex", "antigravity", "claude-code"] });
  of("codex", "mcp-server", "docs", `${HOME}\\.codex\\config.toml`, {
    description: "npx -y docs-server",
    sizeBytes: 0,
    source: { path: `${HOME}\\.codex\\config.toml`, pointer: "/mcp_servers/docs" },
    attrs: { transport: "stdio", command: "npx", args: ["-y", "docs-server"], envNames: ["DOCS_TOKEN"], headerNames: [] },
  });
  of("codex", "hook", "PreToolUse [shell]", `${HOME}\\.codex\\hooks.json`, {
    description: "python3 guard.py",
    sizeBytes: 0,
    source: { path: `${HOME}\\.codex\\hooks.json`, pointer: "/hooks/PreToolUse/0/hooks/0" },
    attrs: { event: "PreToolUse", matcher: "shell", type: "command", action: "python3 guard.py", timeout: 10 },
  });
  session("codex", "Add a test for the parser", `${HOME}\\.codex\\sessions\\2026\\11\\18\\rollout-sample-one.jsonl`, 1.2, "Codex Desktop");
  session("codex", "Why is the build slow?", `${HOME}\\.codex\\sessions\\2026\\11\\15\\rollout-sample-two.jsonl`, 4.4, "codex_cli_rs");

  // Antigravity.
  of("antigravity", "skill", "changelog", `${HOME}\\.gemini\\skills\\changelog\\SKILL.md`, {
    description: "Keeps CHANGELOG.md in step with what was merged.",
    attrs: { folder: `${HOME}\\.gemini\\skills\\changelog`, files: 1 },
  });
  of("antigravity", "memory", "GEMINI.md", `${HOME}\\.gemini\\GEMINI.md`);
  of("antigravity", "skill", "ui-review", `${HOME}\\.gemini\\config\\skills\\ui-review\\SKILL.md`, {
    description: "Reviews a screen against the design system.",
    attrs: { folder: `${HOME}\\.gemini\\config\\skills\\ui-review`, files: 4 },
  });
  of("antigravity", "memory", "rules/tests.md", `${appFolder}\\.agents\\rules\\tests.md`, { scope: "project", project: app, description: "Rule", attrs: { rule: true, trigger: "model_decision" } });
  of("antigravity", "mcp-server", "browser", `${HOME}\\.gemini\\config\\mcp_config.json`, {
    description: "npx -y browser-server",
    sizeBytes: 0,
    source: { path: `${HOME}\\.gemini\\config\\mcp_config.json`, pointer: "/mcpServers/browser" },
    attrs: { transport: "stdio", command: "npx", args: ["-y", "browser-server"], envNames: [], headerNames: [] },
  });
  session("antigravity", "Run the linter", `${HOME}\\.gemini\\antigravity-ide\\brain\\sample-one\\.system_generated\\logs\\transcript.jsonl`, 0.4, "Antigravity IDE");
  session("antigravity", "Review the checkout flow", `${HOME}\\.gemini\\antigravity-cli\\brain\\sample-two\\.system_generated\\logs\\transcript.jsonl`, 2.1, "Antigravity CLI");

  // Every project says what each tool keeps of it, as the core sets it down.
  for (const project of items.filter((item) => item.kind === "project")) {
    project.attrs.byTool = {
      claude: { sessions: Number(project.attrs.sessions) || 0, transcriptBytes: Number(project.attrs.transcriptBytes) || 0, lastActivity: project.attrs.lastActivity ?? null },
    };
  }
  // The project all of them work in counts their sessions too.
  const project = items.find((item) => item.kind === "project" && item.project === app);
  if (project) {
    project.consumers = [...project.consumers, "codex", "antigravity"];
    for (const provider of ["codex", "antigravity"]) {
      const theirs = items.filter((item) => item.kind === "session" && item.provider === provider && item.project === app);
      const bytes = theirs.reduce((sum, session) => sum + session.sizeBytes, 0);
      (project.attrs.byTool as Record<string, unknown>)[provider] = {
        sessions: theirs.length,
        transcriptBytes: bytes,
        lastActivity: theirs.map((session) => String(session.attrs.lastActivity)).sort().pop() ?? null,
      };
      project.attrs.sessions = (Number(project.attrs.sessions) || 0) + theirs.length;
      project.attrs.transcriptBytes = (Number(project.attrs.transcriptBytes) || 0) + bytes;
      project.sizeBytes += bytes;
    }
  }
}

/** Where each tool of the preview writes a new item: for every project, and inside one. */
const SAMPLE_PLACES: Record<string, Partial<Record<Kind, [user: string | null, project: string | null]>>> = {
  codex: {
    skill: ["~/.agents/skills", ".agents/skills"],
    agent: ["~/.codex/agents", ".codex/agents"],
    memory: ["~/.codex/AGENTS.md", "AGENTS.md"],
    hook: ["~/.codex/hooks.json", ".codex/hooks.json"],
    "mcp-server": ["~/.codex/config.toml", null],
  },
  antigravity: {
    skill: ["~/.gemini/config/skills", ".agents/skills"],
    agent: ["~/.gemini/config/agents", ".agents/agents"],
    memory: ["~/.gemini/GEMINI.md", "AGENTS.md"],
    hook: ["~/.gemini/config/hooks.json", ".agents/hooks.json"],
    "mcp-server": ["~/.gemini/config/mcp_config.json", ".agents/mcp_config.json"],
  },
};

/** What a tool of the preview says it is, and what it can do. */
function otherToolReport(provider: string, docsUrl: string, noCreate: Kind[], hookEvents: string[]): Inventory["providers"][number] {
  const tool = OTHER_TOOLS[provider];
  const yes = { support: "yes" as const };
  const no = (reason: string) => ({ support: "no" as const, reason });
  const kinds: Kind[] = ["project", "session", "memory", "skill", "command", "agent", "hook", "mcp-server", "plugin", "setting"];
  const files: Kind[] = ["memory", "skill", "command", "agent", "hook", "mcp-server"];
  return {
    info: { id: provider, name: tool.name, surfaces: [{ id: tool.surface, name: tool.name }], docsUrl },
    detection: { surfaces: [{ surface: tool.surface, installed: true, version: null, roots: [`${HOME}\\${tool.folder}`], notes: [] }] },
    capabilities: {
      kinds: kinds.map((kind) => {
        const [userPlace, projectPlace] = SAMPLE_PLACES[provider]?.[kind] ?? [null, null];
        return {
          kind,
          read: yes,
          create: files.includes(kind) && !noCreate.includes(kind) ? yes : no(`${tool.name} has none of these.`),
          edit: files.includes(kind) ? yes : no("Not editable for this item kind."),
          delete: files.includes(kind) || kind === "session" || kind === "project" ? yes : no(`This is removed in ${tool.name} itself.`),
          ...(userPlace ? { userPlace } : {}),
          ...(projectPlace ? { projectPlace } : {}),
        };
      }),
      hookEvents,
      hookHandlers: ["command"],
    },
  };
}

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
        // Size, session count and last activity are filled in from the sessions below.
        sizeBytes: 0,
        modifiedMs: null,
        attrs: {
          path: `C:\\work\\${name}`,
          folderExists: !gone,
          knownFrom: ["state", "transcripts"],
          sessions: 0,
          transcriptBytes: 0,
          lastActivity: null,
          autoMemory: index % 2 === 0,
        },
      }),
    );
  });

  const titles = ["Fix the login redirect", "Add CSV export", "Refactor the price rules", "Investigate flaky test", "Write the migration", "Review the PR"];
  const recent = sessionAges(SESSIONS);
  let recentUsed = 0;
  let longAgoUsed = 0;
  for (let i = 0; i < SESSIONS; i += 1) {
    const project = PROJECTS[SPREAD[i % SPREAD.length]];
    const age = project === "old-prototype" ? LONG_AGO[longAgoUsed++ % LONG_AGO.length] : recent[recentUsed++];
    const lastActive = NOW - age * DAY;
    // Most sessions last under four hours; a few are picked up again the next day.
    const minutes = 20 + ((i * 53) % 200) + (i % 9 === 4 ? 26 * 60 : 0);
    items.push(
      entity("session", `${titles[i % titles.length]} #${i + 1}`, {
        scope: "project",
        project: projectKey(project),
        source: { path: `${HOME}\\.claude\\projects\\C--work-${project}\\${i.toString(16).padStart(8, "0")}.jsonl`, pointer: null },
        sizeBytes: 220_000 + i * 97_531,
        modifiedMs: lastActive,
        attrs: {
          sessionId: `${i.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`,
          cwd: `C:\\work\\${project}`,
          resumeCommand: `claude --resume ${i.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`,
          started: new Date(lastActive - minutes * 60_000).toISOString(),
          lastActivity: new Date(lastActive).toISOString(),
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

  // A project is what its sessions add up to: how many, how large, and when the last one ended.
  for (const item of items) {
    if (item.kind === "project") {
      const sessions = items.filter((other) => other.kind === "session" && other.project === item.project);
      const bytes = sessions.reduce((sum, session) => sum + session.sizeBytes, 0);
      const last = sessions.reduce((latest, session) => Math.max(latest, session.modifiedMs ?? 0), 0);
      item.sizeBytes = bytes;
      item.attrs.sessions = sessions.length;
      item.attrs.transcriptBytes = bytes;
      item.attrs.lastActivity = last > 0 ? new Date(last).toISOString() : null;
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
  const skillFolder = (name: string, project: string | null) =>
    project === null ? `${HOME}\\.claude\\skills\\${name}` : `C:\\work\\${project}\\.claude\\skills\\${name}`;
  // A skill's size follows from its content, so identical copies weigh the same wherever they are.
  const skillBytes = (name: string, description: string) => 1024 * (2 + ((name.length * 7 + description.length) % 9));
  const addSkill = (name: string, scope: Scope, description: string, project: string | null) => {
    const folder = skillFolder(name, project);
    items.push(
      entity("skill", name, {
        scope,
        description,
        project: project === null ? null : projectKey(project),
        source: { path: `${folder}\\SKILL.md`, pointer: null },
        sizeBytes: skillBytes(name, description),
        attrs: { folder, files: 3, ...(scope === "plugin" ? { plugin: "design@official" } : {}) },
      }),
    );
  };
  for (const [name, scope, description] of skills) {
    addSkill(name, scope, description, scope === "project" ? "storefront" : null);
  }
  // The same skill copied into a second project, and a same-name skill that has drifted.
  addSkill("api-conventions", "project", "House rules for REST endpoints in this repo.", "billing-api");
  addSkill("deploy-checklist", "project", "Pre-deployment checks for the infrastructure repo.", "infra");

  items.push(entity("memory", "CLAUDE.md", { description: null, source: { path: `${HOME}\\.claude\\CLAUDE.md`, pointer: null } }));
  for (const project of PROJECTS.slice(0, 4)) {
    items.push(entity("memory", "CLAUDE.md", { scope: "project", project: projectKey(project), source: { path: `C:\\work\\${project}\\CLAUDE.md`, pointer: null } }));
    items.push(entity("memory", "MEMORY.md", { scope: "project", project: projectKey(project), description: "Auto memory written by Claude Code", attrs: { auto: true } }));
  }

  items.push(entity("command", "git:commit", { description: "Write a commit message for the staged changes." }));
  items.push(entity("agent", "reviewer", { description: "Reviews code changes before a commit.", attrs: { model: "sonnet" } }));
  items.push(entity("agent", "researcher", { scope: "project", project: projectKey("docs-site"), description: "Finds and summarises sources." }));

  items.push(entity("hook", "PreToolUse [Bash]", { description: "node scripts/check-command.js", sizeBytes: 0, source: { path: `${HOME}\\.claude\\settings.json`, pointer: "/hooks/PreToolUse/0/hooks/0" }, attrs: { event: "PreToolUse", matcher: "Bash", type: "command", action: "node scripts/check-command.js" } }));
  items.push(entity("hook", "Stop", { scope: "project", project: projectKey("storefront"), description: "npm run lint", sizeBytes: 0, source: { path: "C:\\work\\storefront\\.claude\\settings.json", pointer: "/hooks/Stop/0/hooks/0" }, attrs: { event: "Stop", matcher: "", type: "command", action: "npm run lint" } }));

  const servers: [string, Scope, Status, string][] = [
    ["filesystem", "user", "active", "npx -y @modelcontextprotocol/server-filesystem C:\\work"],
    ["postgres", "project-local", "active", "uvx postgres-mcp"],
    ["search", "project", "active", "https://mcp.example.invalid/search"],
    ["legacy-db", "project-local", "disabled", "node legacy-db.js"],
  ];
  // Where Claude Code keeps a server depends on its scope: the project's own
  // `.mcp.json` when it is shared, otherwise `~/.claude.json` (under the project's entry for Local).
  const serverSource = (name: string, scope: Scope) =>
    scope === "project"
      ? { path: "C:\\work\\billing-api\\.mcp.json", pointer: `/mcpServers/${name}` }
      : { path: `${HOME}\\.claude.json`, pointer: scope === "user" ? `/mcpServers/${name}` : `/projects/C:~1work~1billing-api/mcpServers/${name}` };
  for (const [name, scope, status, description] of servers) {
    items.push(
      entity("mcp-server", name, {
        scope,
        status,
        description,
        sizeBytes: 0,
        project: scope === "user" ? null : projectKey("billing-api"),
        source: serverSource(name, scope),
        attrs: { transport: description.startsWith("http") ? "http" : "stdio", envNames: name === "postgres" ? ["DATABASE_URL"] : [], headerNames: [] },
      }),
    );
  }

  items.push(entity("plugin", "design", { description: "Design tools: Figma import and diagrams.", sizeBytes: 31_400_000, attrs: { pluginId: "design@official", marketplace: "official", version: "2.4.0", files: 412, installScope: "user" } }));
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

  addOtherTools(items, projectKey);

  return [...items, ...created].map((item) => {
    const edit = edits.get(item.id);
    return edit ? { ...item, ...edit } : item;
  });
}

/** Items made by a pretend create, install or copy, so those flows can be followed to the end in a browser. */
let created: Entity[] = [];
/** What a pretend edit changed about an item that stays where it is (a hook), by item id. */
const edits = new Map<string, Partial<Entity>>();
/** What a hook runs "on disk", secrets included, when that differs from what the lists show. */
const hookActions = new Map<string, string>();

/** What a sample server holds "on disk", secrets included. The edit form is given the masked form, as in the app. */
interface ServerOnDisk {
  command: string | null;
  args: string[];
  url: string | null;
  env: string[];
  headers: string[];
}

const SERVERS_ON_DISK: Record<string, ServerOnDisk> = {
  filesystem: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\work"], url: null, env: [], headers: [] },
  postgres: { command: "uvx", args: ["postgres-mcp", "--api-key", "sample-key-1234"], url: null, env: ["DATABASE_URL"], headers: [] },
  search: { command: null, args: [], url: "https://mcp.example.invalid/search?key=sample-key", env: [], headers: [] },
  "legacy-db": { command: "node", args: ["legacy-db.js"], url: null, env: [], headers: [] },
};
/** Servers added or edited in this session, by item id. */
const savedServers = new Map<string, ServerOnDisk>();

function serverOnDisk(item: Entity | undefined): ServerOnDisk {
  return (
    (item && (savedServers.get(item.id) ?? SERVERS_ON_DISK[item.name])) ?? {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem"],
      url: null,
      env: ["API_TOKEN"],
      headers: [],
    }
  );
}

/** An address as the lists show it: without the user, the query and the fragment. */
function shownAddress(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, "$1").replace(/[?#].*$/, "");
}

const HIDDEN_GONE = `A hidden value (${MASK}) has nothing behind it on disk any more. Type the real value in its place.`;
/** What the editor saved, and what a created item contains, by item id. */
const bodies = new Map<string, string>();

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
/** What each change took out of the inventory, by trash entry id. Restoring the entry brings it back. */
const hidden = new Map<string, Hidden[]>();
/**
 * Entries that cannot be put back yet, with the reason the core gives. A copy
 * kept before a file was replaced is one: the file is still there, and
 * restoring never overwrites.
 */
const blocked = new Map<string, string>();
const STILL_THERE = "something already exists at this path";
/** For an entry that holds an earlier text of a file: whose text, and what it says. */
const keptText = new Map<string, { entityId: string; text: string }>();
let trash: TrashEntry[] = [];
let trashSerial = 0;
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
  /** Set when the copy is of a file that stays where it is, so restoring it is refused. */
  staysInPlace?: boolean;
} | null = null;
let planSerial = 0;

function isHidden(item: Entity): boolean {
  for (const entries of hidden.values()) {
    for (const entry of entries) {
      if (entry.entityId === item.id || (entry.projectKey !== undefined && entry.projectKey === item.project)) {
        return true;
      }
    }
  }
  return false;
}

interface Kept {
  original: string;
  bytes: number;
  files: number;
  undo?: ToolCommand;
}

/** Add an entry to the pretend trash, the way the core does for every copy it keeps. */
function keepInTrash(summary: string, kept: Kept[]): TrashEntry {
  const createdMs = Date.now();
  trashSerial += 1;
  const entry: TrashEntry = {
    id: `${createdMs}-sample${trashSerial}`,
    summary,
    provider: "claude",
    createdMs,
    expiresMs: createdMs + 30 * DAY,
    bytes: kept.reduce((sum, item) => sum + item.bytes, 0),
    files: kept.reduce((sum, item) => sum + item.files, 0),
    items: kept.map((item, index) => ({ original: item.original, stored: `items/${index}/kept`, bytes: item.bytes, files: item.files, undo: item.undo ?? null })),
    completed: true,
  };
  trash = [entry, ...trash];
  return entry;
}

function receiptFor(entry: TrashEntry, toolOutput = ""): Receipt {
  return { trashId: entry.id, keptBytes: entry.bytes, keptFiles: entry.files, toolOutput };
}

export function sampleInventory(): Inventory {
  const entities = withSwitches(buildEntities().filter((item) => !isHidden(item)));
  const kinds: Kind[] = ["project", "session", "memory", "skill", "command", "agent", "hook", "mcp-server", "plugin", "setting"];
  // The transcripts folder holds what the projects hold, no more and no less.
  const sessions = entities.filter((item) => item.kind === "session");
  const transcriptBytes = sessions.reduce((sum, session) => sum + session.sizeBytes, 0);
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
        capabilities: { kinds: [], hookEvents: [], hookHandlers: ["command", "http", "prompt", "agent"] },
      },
      otherToolReport("codex", "https://developers.openai.com/codex", ["command"], ["PreToolUse", "PostToolUse", "UserPromptSubmit", "Stop", "SessionStart", "SessionEnd", "PreCompact"]),
      otherToolReport("antigravity", "https://antigravity.google/docs", ["command"], ["PreToolUse", "PostToolUse", "PreInvocation", "PostInvocation", "SessionStart", "Stop"]),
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
      { surface: "claude-code", label: "projects", path: `${HOME}\\.claude\\projects`, bytes: transcriptBytes, files: 16 + sessions.length * 4 },
      { surface: "claude-desktop", label: "Cache", path: `${HOME}\\AppData\\Local\\Claude-Data\\claude_sample\\Cache`, bytes: 283 * 1_048_576, files: 1248 },
      { surface: "claude-code", label: "plugins", path: `${HOME}\\.claude\\plugins`, bytes: 87 * 1_048_576, files: 2386 },
      { surface: "claude-code", label: "file-history", path: `${HOME}\\.claude\\file-history`, bytes: 41 * 1_048_576, files: 2361 },
      { surface: "claude-code", label: "skills", path: `${HOME}\\.claude\\skills`, bytes: 9 * 1_048_576, files: 481 },
      { surface: "claude-code", label: "(loose files)", path: `${HOME}\\.claude`, bytes: 2_100_000, files: 11 },
      { surface: "codex", label: "sessions", path: `${HOME}\\.codex\\sessions`, bytes: 64 * 1_048_576, files: 212 },
      { surface: "codex", label: "plugins", path: `${HOME}\\.codex\\plugins`, bytes: 22 * 1_048_576, files: 640 },
      { surface: "antigravity", label: "antigravity-ide", path: `${HOME}\\.gemini\\antigravity-ide`, bytes: 148 * 1_048_576, files: 1820 },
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

export function samplePlanDelete(id: string, provider: string | null = null): PendingPlan {
  const project = buildEntities().find((item) => item.id === id);
  // Another tool's records of a project are its sessions there.
  if (project?.kind === "project" && provider !== null && provider !== "claude") {
    const theirs = buildEntities().filter((item) => item.kind === "session" && item.provider === provider && item.project === project.project && !isHidden(item));
    if (theirs.length === 0) {
      throw new Error(`${OTHER_TOOLS[provider]?.name ?? "This tool"} keeps no sessions of this project.`);
    }
    return samplePlanDeleteMany(theirs.map((session) => session.id));
  }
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
    pending = { planId: `plan-${planSerial}`, hide: { entityId: project.id }, summary, original: path, bytes: 256, files: 1, output: "", staysInPlace: true };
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
  const sessionCount = Number(project.attrs.sessions) || 0;
  planSerial += 1;
  pending = {
    planId: `plan-${planSerial}`,
    hide: { projectKey: project.project },
    summary: `Delete Claude Code's records of ${project.name}`,
    original: `${HOME}\\.claude\\projects\\C--work-${project.name}`,
    bytes: project.sizeBytes,
    files: sessionCount * 4 + 2,
    output: `Purged 2 items for ${path}.`,
  };
  return {
    planId: pending.planId,
    plan: {
      summary: `Delete Claude Code's records of ${project.name}`,
      steps: [
        `Keep a copy of ${sessionCount} session(s) and their notes (${megabytes(project.sizeBytes)}) in agentropy's trash for 30 days.`,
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

// ---- several deletions in one plan, and the plugin switch --------------------

let pendingMany: { planId: string; summary: string; hides: Hidden[]; kept: Kept[] } | null = null;
let pendingSwitch: { planId: string; pluginId: string; enabled: boolean; summary: string } | null = null;
/** Plugins switched in this preview session, by plugin id. */
const switched = new Map<string, boolean>();

const KIND_WORD: Partial<Record<Kind, [one: string, many: string]>> = {
  session: ["session", "sessions"],
  skill: ["skill", "skills"],
  memory: ["memory file", "memory files"],
  agent: ["subagent", "subagents"],
  hook: ["hook", "hooks"],
  "mcp-server": ["MCP server", "MCP servers"],
  project: ["project", "projects"],
};

/** Why the pretend core leaves an item out of a joined plan, like the real one does. */
function leftOutReason(item: Entity): string | null {
  if (item.scope === "plugin") {
    return `it comes with the plugin ${String(item.attrs.plugin ?? "")}, so it cannot be removed on its own.`;
  }
  if (item.attrs.syncedFromAccount === true) {
    return "it is synced from your claude.ai account.";
  }
  if (item.attrs.openNow === true) {
    return "a Claude Code session is open in it. Close it, rescan, and try again.";
  }
  if (item.kind === "hook") {
    return "removing a hook rewrites a settings file, so it is removed on its own.";
  }
  if (item.kind === "project" && item.name === "billing-api") {
    return "it asks for a typed confirmation, so it is removed on its own.";
  }
  if (item.kind === "project" && item.name === "storefront") {
    return "a Claude Code session is open in this project (process 4242).";
  }
  if (!KIND_WORD[item.kind]) {
    return "this kind of item cannot be deleted in this version yet.";
  }
  return null;
}

function samplePlanDeleteMany(ids: string[]): PendingPlan {
  const all = buildEntities().filter((item) => !isHidden(item));
  const chosen = [...new Set(ids)].flatMap((id) => all.filter((item) => item.id === id));
  const taken: Entity[] = [];
  const leftOut: string[] = [];
  for (const item of chosen) {
    const reason = leftOutReason(item);
    const [one] = KIND_WORD[item.kind] ?? ["item"];
    if (reason === null) {
      taken.push(item);
    } else {
      leftOut.push(`The ${one} ${item.name} is left out: ${reason}`);
    }
  }
  if (taken.length === 0) {
    throw new Error(`None of the selected items can be removed. ${leftOut.join(" ")}`.trim());
  }
  const kinds = new Set(taken.map((item) => item.kind));
  const words = kinds.size === 1 ? KIND_WORD[taken[0].kind] : undefined;
  const what = words ? `${taken.length} ${taken.length === 1 ? words[0] : words[1]}` : `${taken.length} items`;
  const bytes = taken.reduce((sum, item) => sum + item.sizeBytes, 0);
  planSerial += 1;
  pendingMany = {
    planId: `plan-${planSerial}`,
    summary: `Delete ${what}`,
    hides: taken.map((item) => (item.kind === "project" && item.project ? { projectKey: item.project } : { entityId: item.id })),
    kept: taken.map((item) => ({ original: String(item.attrs.folder ?? item.source.path), bytes: item.sizeBytes, files: 1 })),
  };
  return {
    planId: pendingMany.planId,
    plan: {
      summary: pendingMany.summary,
      steps: [
        ...taken.map((item) => `Delete ${(KIND_WORD[item.kind] ?? ["item"])[0]} ${item.name}`),
        `What is removed (${megabytes(bytes)}) is kept in one entry of agentropy's trash for 30 days, and can be put back from there.`,
      ],
      ops: taken.map((item) => ({ op: "trash" as const, path: String(item.attrs.folder ?? item.source.path) })),
      warnings:
        leftOut.length === 0
          ? []
          : [`${leftOut.length} of the selected items stay where they are. The reasons follow.`, ...leftOut],
      toolPreview: null,
      reversible: true,
      confirmWord: null,
    },
  };
}

function samplePlanSwitch(entityId: string, enabled: boolean): PendingPlan {
  const plugin = buildEntities().find((item) => item.id === entityId);
  if (!plugin || plugin.kind !== "plugin") {
    throw new Error("Only plugins can be switched on and off here in this version.");
  }
  const pluginId = String(plugin.attrs.pluginId ?? plugin.name);
  const path = `${HOME}\\.claude\\settings.json`;
  const summary = `Switch plugin ${plugin.name} ${enabled ? "on" : "off"}`;
  planSerial += 1;
  pendingSwitch = { planId: `plan-${planSerial}`, pluginId, enabled, summary };
  return {
    planId: pendingSwitch.planId,
    plan: {
      summary,
      steps: [
        `Keep a backup of ${path} in agentropy's trash for 30 days.`,
        `Set enabledPlugins["${pluginId}"] to ${enabled} in ${path}. The plugin stays installed.`,
      ],
      ops: [
        { op: "backup", path },
        { op: "write", path, before_hash: "sample-hash", after: `{\n  "enabledPlugins": {\n    "${pluginId}": ${enabled}\n  }\n}\n` },
      ],
      warnings: [
        enabled
          ? "Claude Code loads the plugin's skills, subagents, commands, hooks and MCP servers again."
          : "Claude Code stops loading the plugin's skills, subagents, commands, hooks and MCP servers.",
        "A session that is already open keeps what it loaded until you run /reload-plugins in it or start a new one.",
        "A project's own settings (.claude/settings.json, .claude/settings.local.json) come before this file: if one of them names this plugin, it decides for that project.",
      ],
      toolPreview: null,
      reversible: true,
      confirmWord: null,
    },
  };
}

/** The pretend inventory with the switches of this session applied. */
function withSwitches(items: Entity[]): Entity[] {
  if (switched.size === 0) {
    return items;
  }
  return items.map((item) => {
    const pluginId = item.kind === "plugin" ? item.attrs.pluginId : item.scope === "plugin" ? item.attrs.plugin : undefined;
    const enabled = typeof pluginId === "string" ? switched.get(pluginId) : undefined;
    if (enabled === undefined || item.status === "broken") {
      return item;
    }
    return { ...item, status: enabled ? "active" : "disabled" };
  });
}

export function sampleApplyPlan(planId: string): Receipt {
  if (pendingMany && pendingMany.planId === planId) {
    const { summary, hides, kept } = pendingMany;
    pendingMany = null;
    const entry = keepInTrash(summary, kept);
    hidden.set(entry.id, hides);
    return receiptFor(entry);
  }
  if (pendingSwitch && pendingSwitch.planId === planId) {
    const { pluginId, enabled, summary } = pendingSwitch;
    pendingSwitch = null;
    switched.set(pluginId, enabled);
    const entry = keepInTrash(summary, [{ original: `${HOME}\\.claude\\settings.json`, bytes: 412, files: 1 }]);
    blocked.set(entry.id, STILL_THERE);
    return receiptFor(entry);
  }
  if (pendingChange && pendingChange.planId === planId) {
    return applySampleChange();
  }
  if (!pending || pending.planId !== planId) {
    throw new Error("This plan is out of date. Start the action again.");
  }
  const { hide, summary, original, bytes, files, output, undo, staysInPlace } = pending;
  pending = null;
  const entry = keepInTrash(summary, [{ original, bytes, files, undo }]);
  hidden.set(entry.id, [hide]);
  if (staysInPlace) {
    blocked.set(entry.id, STILL_THERE);
  }
  return receiptFor(entry, output);
}

export function sampleListTrash(): TrashEntry[] {
  return trash;
}

/** Put an entry back, as the core does: what was moved returns, and nothing that exists is overwritten. */
export function sampleRestoreTrash(id: string, replace = false): RestoreReport {
  const entry = trash.find((item) => item.id === id);
  if (!entry) {
    throw new Error("this trash entry does not exist any more");
  }
  const reason = blocked.get(id);
  if (reason !== undefined && !replace) {
    return { restored: [], skipped: entry.items.map((item) => ({ path: item.original, reason })), replacedTrashId: null };
  }
  trash = trash.filter((item) => item.id !== id);
  hidden.delete(id);
  blocked.delete(id);
  const earlier = keptText.get(id);
  keptText.delete(id);
  // With `replace`, what was in the way is kept in the trash in its turn.
  let replacedTrashId: string | null = null;
  if (reason !== undefined) {
    const aside = keepInTrash(
      `Replaced when putting back: ${entry.summary}`,
      entry.items.map((item) => ({ original: item.original, bytes: item.bytes, files: item.files })),
    );
    blocked.set(aside.id, STILL_THERE);
    replacedTrashId = aside.id;
    if (earlier) {
      // A save is undone: the earlier text returns, and the text it replaces
      // is what the new entry holds.
      keptText.set(aside.id, { entityId: earlier.entityId, text: sampleBody(earlier.entityId).text });
      bodies.set(earlier.entityId, earlier.text);
    }
  }
  return { restored: entry.items.map((item) => item.original), skipped: [], replacedTrashId };
}

/** Remove an entry for good. What it took out of the inventory stays out. */
export function sampleDeleteTrash(id: string): void {
  trash = trash.filter((item) => item.id !== id);
  blocked.delete(id);
  keptText.delete(id);
}

export function sampleBody(id: string): Body {
  const item = buildEntities().find((entity) => entity.id === id);
  if (item?.sensitive) {
    throw new Error("This item is sensitive, so its content is not shown.");
  }
  if (id.startsWith("session:")) {
    throw new Error("Conversations are not shown here yet. Size, dates and message counts are listed above.");
  }
  if (id.startsWith("project:") || id.startsWith("plugin:")) {
    throw new Error("This item is a folder. Select one of the items inside it to see its content.");
  }
  if (id.startsWith("mcp-server:") || id.startsWith("hook:") || id.startsWith("setting:")) {
    return {
      text: bodies.get(id) ?? JSON.stringify({ command: "uvx", args: ["postgres-mcp"], env: { DATABASE_URL: "••••••" } }, null, 2),
      language: "json",
      truncated: false,
      masked: true,
      contentHash: null,
      editable: false,
      readonlyReason: null,
    };
  }
  const editable = item?.scope !== "plugin" && item?.scope !== "managed" && item?.scope !== "builtin";
  const text =
    bodies.get(id) ??
    [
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
    ].join("\n");
  return {
    text,
    language: "markdown",
    truncated: false,
    masked: false,
    contentHash: editable ? `sample-hash-${text.length}` : null,
    editable,
    readonlyReason: editable ? null : "Plugin files are read-only. Copy to a project or to Global to customise.",
  };
}

let createdSerial = 0;

/** Where a pretend change writes, in the shape the real core reports. */
function sampleHome(scope: Scope, project: string | null): string {
  if (scope === "user" || project === null) {
    return `${HOME}\\.claude`;
  }
  return `${project.replace(/^c:\/work\//, "C:\\work\\")}\\.claude`;
}

/** The item a pretend change would add to the inventory, with its content. Null when it adds none. */
function draftOf(change: Change): { item: Entity; text: string | null; path: string } | null {
  createdSerial += 1;
  const make = (kind: Kind, name: string, scope: Scope, project: string | null, path: string, extra: Partial<Entity> = {}): Entity => ({
    id: `${kind}:created${createdSerial.toString().padStart(4, "0")}`,
    provider: "claude",
    kind,
    scope,
    name,
    description: null,
    source: { path, pointer: null },
    project,
    consumers: ["claude-code"],
    status: "active",
    sizeBytes: 0,
    modifiedMs: Date.now(),
    sensitive: false,
    attrs: {},
    ...extra,
  });
  const describe = (text: string) => /^description:\s*"?(.*?)"?\s*$/m.exec(text)?.[1] ?? null;

  switch (change.change) {
    case "install-plugin": {
      const [name, marketplace = ""] = change.pluginId.split("@");
      const listed = SAMPLE_PLUGINS.find((plugin) => plugin.id === `plugin:claude:${change.pluginId}`);
      const version = listed?.version ?? "1.0.0";
      const folder = [HOME, ".claude", "plugins", "cache", marketplace, name, version].join("\\");
      const projectPath = change.scope === "user" || change.project === null ? null : sampleHome(change.scope, change.project).replace(/\\\.claude$/, "");
      return {
        path: folder,
        text: null,
        item: make("plugin", name, "user", null, folder, {
          description: listed?.description ?? null,
          sizeBytes: 1_240_000,
          source: { path: folder, pointer: change.pluginId },
          attrs: {
            pluginId: change.pluginId,
            marketplace,
            version,
            files: 14,
            installScope: change.scope === "user" ? "user" : change.scope === "project" ? "project" : "local",
            ...(projectPath ? { projectPath } : {}),
          },
        }),
      };
    }
    case "create-skill": {
      const folder = `${sampleHome(change.scope, change.project)}\\skills\\${change.slug}`;
      const path = `${folder}\\SKILL.md`;
      return {
        path: folder,
        text: change.content,
        item: make("skill", change.slug, change.scope, change.project, path, {
          description: describe(change.content),
          sizeBytes: change.content.length + change.extraFiles.reduce((sum, file) => sum + file.content.length, 0),
          attrs: { folder, files: 1 + change.extraFiles.length },
        }),
      };
    }
    case "create-agent": {
      const path = `${sampleHome(change.scope, change.project)}\\agents\\${change.slug}.md`;
      return {
        path,
        text: change.content,
        item: make("agent", change.slug, change.scope, change.project, path, { description: describe(change.content), sizeBytes: change.content.length }),
      };
    }
    case "create-rule": {
      const home = sampleHome(change.scope, change.project);
      const file =
        change.target === "modular-rule"
          ? `${home}\\rules\\${change.relativeName.replace(/\.md$/i, "")}.md`
          : `${change.scope === "user" ? home : home.replace(/\\\.claude$/, "")}\\${change.target === "claude-local-md" ? "CLAUDE.local.md" : "CLAUDE.md"}`;
      return {
        path: file,
        text: change.content,
        item: make("memory", file.split("\\").pop() ?? "rule.md", change.scope, change.project, file, {
          sizeBytes: change.content.length,
          attrs: change.target === "modular-rule" ? { rule: true } : {},
        }),
      };
    }
    case "create-hook": {
      const { input } = change;
      const file = `${sampleHome(input.scope, input.project)}\\${input.scope === "project-local" ? "settings.local.json" : "settings.json"}`;
      // As in the app: the lists show a webhook's address without what could be a secret.
      const shown = input.handlerType === "http" ? shownAddress(input.action) : input.action;
      const item = make("hook", input.matcher ? `${input.event} [${input.matcher}]` : input.event, input.scope, input.project, file, {
        description: shown,
        source: { path: file, pointer: `/hooks/${input.event}/0/hooks/0` },
        attrs: { event: input.event, matcher: input.matcher, type: input.handlerType, action: shown, ...(input.timeout ? { timeout: input.timeout } : {}) },
      });
      hookActions.set(item.id, input.action);
      return { path: file, text: null, item };
    }
    case "upsert-mcp": {
      const { input } = change;
      const file = input.scope === "project" ? `${sampleHome(input.scope, input.project).replace(/\\\.claude$/, "")}\\.mcp.json` : `${HOME}\\.claude.json`;
      const line = input.transport === "stdio" ? [input.command, ...input.args].join(" ") : (input.url ?? "");
      return {
        path: file,
        text: null,
        item: make("mcp-server", input.name, input.scope, input.project, file, {
          description: line,
          source: { path: file, pointer: `/mcpServers/${input.name}` },
          attrs: { transport: input.transport, envNames: input.env.map((entry) => entry.key), headerNames: input.headers.map((entry) => entry.key) },
        }),
      };
    }
    case "copy-item": {
      const source = buildEntities().find((entity) => entity.id === change.entityId);
      if (!source) {
        return null;
      }
      const name = change.newName ?? source.name;
      const file = source.source.path.split("\\").pop() ?? name;
      const path = `${sampleHome(change.targetScope, change.targetProject)}\\${source.kind}s\\${name}\\${file}`;
      return {
        path,
        text: bodies.get(source.id) ?? null,
        item: make(source.kind, name, change.targetScope, change.targetProject, path, {
          description: source.description,
          sizeBytes: source.sizeBytes,
          attrs: { ...source.attrs },
        }),
      };
    }
    default:
      return null;
  }
}

/** A change waiting to be applied in the browser preview. */
let pendingChange: {
  planId: string;
  change: Change;
  draft: ReturnType<typeof draftOf>;
  /** For a server: what it will hold on disk, hidden values put back. */
  server?: ServerOnDisk;
  /** For an edited hook: its new label, and what it will run on disk. */
  hook?: { id: string; label: string; action: string };
} | null = null;

export function samplePlanChange(change: Change): PendingPlan {
  if (change.change === "delete") {
    return change.entityIds.length === 1 ? samplePlanDelete(change.entityIds[0]) : samplePlanDeleteMany(change.entityIds);
  }
  if (change.change === "set-enabled") {
    return samplePlanSwitch(change.entityId, change.enabled);
  }
  planSerial += 1;
  const planId = `sample-plan-${planSerial}`;
  const draft = draftOf(change);
  // For another tool, the new item is that tool's: listed under it, in its own folder.
  const forTool =
    change.change === "copy-item"
      ? change.targetProvider
      : change.change === "create-hook" || change.change === "upsert-mcp"
        ? change.input.provider
        : "provider" in change
          ? change.provider
          : null;
  const other = forTool ? OTHER_TOOLS[forTool] : undefined;
  if (draft && forTool && other) {
    draft.path = draft.path.replace("\\.claude", `\\${other.folder}`);
    draft.item = { ...draft.item, provider: forTool, consumers: [other.surface], source: { ...draft.item.source, path: draft.item.source.path.replace("\\.claude", `\\${other.folder}`) } };
  }
  pendingChange = { planId, change, draft };
  pending = null;

  if (change.change === "install-plugin" && draft) {
    const { installScope, projectPath } = draft.item.attrs;
    const already = buildEntities().some(
      (entity) =>
        !isHidden(entity) &&
        entity.kind === "plugin" &&
        entity.attrs.pluginId === change.pluginId &&
        (entity.attrs.installScope ?? "user") === installScope &&
        (entity.attrs.projectPath ?? null) === (projectPath ?? null),
    );
    if (already) {
      throw new Error(`The plugin ${draft.item.name} is already installed there.`);
    }
    const where = typeof projectPath === "string" ? `for the project in ${projectPath}` : "for every project on this machine";
    return {
      planId,
      plan: {
        summary: `Install plugin ${draft.item.name}`,
        steps: [
          `Ask Claude Code to install ${draft.item.name} from the marketplace ${String(draft.item.attrs.marketplace)}, ${where}.`,
          "Claude Code downloads the plugin into its own folder (~/.claude/plugins) and switches it on.",
          "agentropy writes none of these files itself.",
        ],
        ops: [
          {
            op: "run-tool" as const,
            program: "claude",
            args: ["plugin", "install", change.pluginId, "--scope", String(installScope)],
            cwd: typeof projectPath === "string" ? projectPath : null,
          },
        ],
        warnings: [
          "Plugins can run code on your computer, with access to your files and shell. Make sure you trust a plugin before installing it. Anthropic does not control what a plugin contains and cannot verify that it works as intended or that it will not change.",
          "This is the browser preview with sample data. Nothing is installed.",
        ],
        toolPreview: null,
        reversible: true,
        confirmWord: null,
      },
    };
  }

  if (change.change === "promote-skill") {
    const all = buildEntities().filter((entity) => !isHidden(entity));
    const source = all.find((entity) => entity.id === change.sourceEntityId);
    const copies = all.filter((entity) => change.duplicateEntityIds.includes(entity.id));
    const global = `${HOME}\\.claude\\skills\\${source?.name ?? "skill"}`;
    const inGlobal = all.some((entity) => entity.kind === "skill" && entity.scope === "user" && entity.name === source?.name);
    return {
      planId,
      plan: {
        summary: `Fold ${source?.name ?? "skill"} into Global`,
        steps: [
          inGlobal ? `Global already has this skill at ${global}.` : `Copy the skill to ${global}, where every project sees it.`,
          `Move ${copies.length} project cop${copies.length === 1 ? "y" : "ies"} to agentropy's trash for 30 days.`,
        ],
        ops: [
          ...(inGlobal ? [] : [{ op: "copy-tree" as const, from: String(source?.attrs.folder ?? ""), to: global }]),
          ...copies.map((copy) => ({ op: "trash" as const, path: String(copy.attrs.folder ?? copy.source.path) })),
        ],
        warnings: ["Projects under version control show the removed copy as a change."],
        toolPreview: null,
        reversible: true,
        confirmWord: null,
      },
    };
  }

  if (change.change === "update-hook") {
    const { input } = change;
    const hook = buildEntities().find((entity) => entity.id === change.entityId && entity.kind === "hook" && !isHidden(entity));
    if (!hook) {
      throw new Error("This item is no longer in the inventory. Rescan and try again.");
    }
    // The same refusals as the core, so the dialog can be tried against them.
    const before = sampleGetHookEditDraft(hook.id);
    if (input.scope !== hook.scope || input.project !== hook.project) {
      throw new Error("An edit keeps a hook in its settings file. To put it in another place, use Copy to… and then remove this one.");
    }
    const event = input.event.trim();
    const matcher = input.matcher.trim();
    const typed = input.action.trim();
    if (typed === "") {
      throw new Error("Hook command, URL, or prompt cannot be empty.");
    }
    if (input.handlerType === "http" && !/^https?:\/\//.test(typed)) {
      throw new Error("HTTP hook URL must start with http:// or https://.");
    }
    const onDisk = hookActions.get(hook.id) ?? String(hook.attrs.action ?? "");
    const action = input.handlerType === "http" ? unmaskUrl(typed, before.handlerType === "http" ? onDisk : null) : typed;
    if (action === null) {
      throw new Error("The address still holds a hidden value with nothing behind it on disk. Type the real value in its place.");
    }
    const timeout = input.timeout !== null && input.timeout > 0 ? input.timeout : null;
    if (event === before.event && matcher === before.matcher && input.handlerType === before.handlerType && typed === before.action && timeout === before.timeout) {
      throw new Error("Nothing was changed.");
    }
    const label = matcher ? `${event} [${matcher}]` : event;
    const file = hook.source.path;
    pendingChange = { planId, change, draft: null, hook: { id: hook.id, label, action } };
    return {
      planId,
      plan: {
        summary: `Update hook ${label}`,
        steps: [`Keep a backup of ${file} in agentropy's trash for 30 days.`, `Change hook '${hook.name}' in ${file}. It will run: ${typed.slice(0, 200)}`],
        ops: [
          { op: "backup" as const, path: file },
          { op: "write" as const, path: file, before_hash: "sample", after: "" },
        ],
        warnings: [
          "Hooks execute shell commands or requests automatically; review the command carefully before applying.",
          "This is the browser preview with sample data. Nothing is written to disk.",
        ],
        toolPreview: null,
        reversible: true,
        confirmWord: null,
      },
    };
  }

  if (change.change === "upsert-mcp") {
    const { input } = change;
    const source = input.sourceEntityId === null ? undefined : buildEntities().find((entity) => entity.id === input.sourceEntityId);
    // As in the core: an edit changes a server where it is, and a hidden value goes back as it is on disk.
    if (source && (source.name !== input.name || source.scope !== input.scope || source.project !== input.project)) {
      throw new Error(
        "An edit keeps a server where it is and under its name. To put it in another place or under another name, use Copy to… and then remove this one.",
      );
    }
    const before = source ? serverOnDisk(source) : null;
    const args = unmaskArgs(input.args, before?.args ?? []);
    const url = input.url === null ? null : unmaskUrl(input.url, before?.url ?? null);
    if (args === null || (input.url !== null && url === null)) {
      throw new Error(HIDDEN_GONE);
    }
    pendingChange.server = {
      command: input.command,
      args,
      url,
      env: input.env.map((entry) => entry.key),
      headers: input.headers.map((entry) => entry.key),
    };
  }

  const where = draft?.path ?? "the selected location";
  const viaTool = change.change === "upsert-mcp";
  const replacing = ("overwrite" in change && change.overwrite) || (viaTool && change.input.sourceEntityId !== null);
  // The scripts a hook's command runs go where the hook looks for them, as in the core.
  const scripts =
    change.change === "create-hook"
      ? change.files.map((file) => {
          const atHome = file.path.startsWith("~/");
          if (!atHome && change.input.scope === "user") {
            throw new Error(
              `This hook keeps a file in the project folder (${file.path}), so it can only be installed into a project. As a Global hook it would look for that file in every project.`,
            );
          }
          const root = atHome ? HOME : sampleHome(change.input.scope, change.input.project).replace(/\\\.claude$/, "");
          return { path: `${root}\\${file.path.replace(/^~\//, "").replace(/\//g, "\\")}`, content: file.content };
        })
      : [];
  return {
    planId,
    plan: {
      summary: `Sample plan (${change.change})`,
      steps: [
        ...(replacing ? ["Keep the current version in agentropy's trash for 30 days."] : []),
        viaTool ? `Ask Claude Code to add the server to ${where}.` : `Write ${where}.`,
        ...(change.change === "create-skill" && change.extraFiles.length > 0 ? [`Write ${change.extraFiles.length} file(s) that come with the skill.`] : []),
        ...scripts.map((script) => `Write the hook's file ${script.path}, as it was downloaded.`),
        "Nothing else is changed.",
      ],
      ops: [
        ...(replacing ? [{ op: "backup" as const, path: where }] : []),
        ...(viaTool
          ? [{ op: "run-tool" as const, program: "claude", args: ["mcp", "add-json", change.input.name, "{…}"], cwd: null }]
          : [{ op: "write" as const, path: where, before_hash: null, after: "" }]),
        ...(change.change === "create-skill"
          ? change.extraFiles.map((file) => ({ op: "write" as const, path: `${where}\\${file.relativePath.replace(/\//g, "\\")}`, before_hash: null, after: "" }))
          : []),
        ...scripts.map((script) => ({ op: "write" as const, path: script.path, before_hash: null, after: script.content })),
      ],
      warnings: [
        ...(scripts.length > 0
          ? ["This hook runs a file that is written with it. Its content is under Files involved: read it before you agree. It runs on your machine, with your permissions."]
          : []),
        "This is the browser preview with sample data. Nothing is written to disk.",
      ],
      toolPreview: null,
      reversible: true,
      confirmWord: null,
    },
  };
}

/** Carry out a pretend create, copy or promotion: the inventory changes, the disk does not. */
function applySampleChange(): Receipt {
  const { change, draft, server: pendingServer, hook: pendingHook } = pendingChange!;
  pendingChange = null;
  if (change.change === "promote-skill") {
    const all = buildEntities().filter((entity) => !isHidden(entity));
    const source = all.find((entity) => entity.id === change.sourceEntityId);
    const copies = all.filter((entity) => change.duplicateEntityIds.includes(entity.id));
    // The project copies go to the trash, each with its real size, and can be put back from there.
    const entry = keepInTrash(
      `Promote skill ${source?.name ?? "skill"} to global and remove ${copies.length} duplicate(s)`,
      copies.map((copy) => ({ original: String(copy.attrs.folder ?? copy.source.path), bytes: copy.sizeBytes, files: Number(copy.attrs.files) || 1 })),
    );
    hidden.set(
      entry.id,
      copies.map((copy) => ({ entityId: copy.id })),
    );
    if (source && !all.some((entity) => entity.kind === "skill" && entity.scope === "user" && entity.name === source.name)) {
      const folder = `${HOME}\\.claude\\skills\\${source.name}`;
      created = [
        ...created,
        { ...source, id: `skill:promoted${planSerial}`, scope: "user", project: null, source: { path: `${folder}\\SKILL.md`, pointer: null }, attrs: { folder, files: 3 } },
      ];
    }
    return receiptFor(entry);
  }
  if (change.change === "update-hook" && pendingHook) {
    const { input } = change;
    const old = buildEntities().find((entity) => entity.id === pendingHook.id);
    const shown = input.handlerType === "http" ? shownAddress(pendingHook.action) : pendingHook.action;
    // The timeout is set again below, or left out when the form has none.
    const kept = Object.fromEntries(Object.entries((old?.attrs ?? {}) as Record<string, unknown>).filter(([key]) => key !== "timeout"));
    hookActions.set(pendingHook.id, pendingHook.action);
    edits.set(pendingHook.id, {
      name: pendingHook.label,
      description: shown,
      attrs: {
        ...kept,
        event: input.event.trim(),
        matcher: input.matcher.trim(),
        type: input.handlerType,
        action: shown,
        ...(input.timeout !== null && input.timeout > 0 ? { timeout: input.timeout } : {}),
      },
    });
    // The settings file as it was is kept. It cannot be restored over the file that is there now.
    const entry = keepInTrash(`Update hook ${pendingHook.label}`, [{ original: old?.source.path ?? "settings.json", bytes: 612, files: 1 }]);
    blocked.set(entry.id, STILL_THERE);
    return receiptFor(entry);
  }
  if (!draft) {
    return { trashId: null, keptBytes: 0, keptFiles: 0, toolOutput: "" };
  }
  if (change.change === "install-plugin") {
    // One more install of the plugin: nothing is replaced, so nothing is kept.
    created = [...created, draft.item];
    return {
      trashId: null,
      keptBytes: 0,
      keptFiles: 0,
      toolOutput: `Successfully installed plugin: ${change.pluginId} (scope: ${String(draft.item.attrs.installScope)})`,
    };
  }
  if (pendingServer) {
    savedServers.set(draft.item.id, pendingServer);
  }
  // Replacing: the item that was there gives way to the new one, and a copy of it is kept.
  const sameSlot = (item: Entity) =>
    item.provider === draft.item.provider && item.kind === draft.item.kind && item.name === draft.item.name && item.scope === draft.item.scope && item.project === draft.item.project;
  const edited = change.change === "upsert-mcp" ? change.input.sourceEntityId : null;
  const replaced = buildEntities().filter((item) => !isHidden(item) && (item.id === edited || sameSlot(item)));
  created = [...created.filter((item) => !replaced.includes(item)), draft.item];
  if (draft.text !== null) {
    bodies.set(draft.item.id, draft.text);
  }
  if (replaced.length === 0) {
    return { trashId: null, keptBytes: 0, keptFiles: 0, toolOutput: "" };
  }
  const server = draft.item.kind === "mcp-server";
  const entry = keepInTrash(
    `Update ${server ? "MCP server " : ""}${draft.item.name}`,
    replaced.map((old) =>
      server
        ? {
            original: `MCP server ${old.name} (in ${old.source.path})`,
            bytes: 148,
            files: 1,
            undo: { program: `${HOME}\\.local\\bin\\claude.exe`, args: ["mcp", "add-json", old.name, "{value}"], cwd: null },
          }
        : { original: draft.path, bytes: Math.max(old.sizeBytes, 1), files: Number(old.attrs.files) || 1 },
    ),
  );
  // What was replaced is gone from the inventory, and its copy cannot go back over the new version.
  hidden.set(
    entry.id,
    replaced.map((old) => ({ entityId: old.id })),
  );
  blocked.set(entry.id, server ? "a server with this name already exists" : STILL_THERE);
  return receiptFor(entry);
}

export function sampleSaveMarkdown(entityId: string, newText: string): Receipt {
  const item = buildEntities().find((entity) => entity.id === entityId);
  const before = sampleBody(entityId).text;
  bodies.set(entityId, newText);
  // The version before the save is kept. A plain restore does not put it over
  // the file that is there now; a restore that replaces does.
  const entry = keepInTrash(`Edit ${item?.kind ?? "file"} ${item?.name ?? ""}`.trim(), [
    { original: item?.source.path ?? entityId, bytes: Math.max(before.length, 1), files: 1 },
  ]);
  blocked.set(entry.id, STILL_THERE);
  keptText.set(entry.id, { entityId, text: before });
  return receiptFor(entry);
}

/** Skills that share a name across places. Identical content for one name; drifted content for the other. */
const IDENTICAL_COPIES = new Set(["api-conventions"]);

export function sampleFindDuplicateSkills(): DuplicateSkillGroup[] {
  const all = sampleInventory().entities;
  const projectName = (key: string | null) => all.find((entity) => entity.kind === "project" && entity.project === key)?.name ?? null;
  const byName = new Map<string, Entity[]>();
  for (const skill of all) {
    if (skill.kind === "skill" && (skill.scope === "user" || skill.scope === "project")) {
      byName.set(skill.name, [...(byName.get(skill.name) ?? []), skill]);
    }
  }
  return [...byName.entries()]
    .filter(([, members]) => members.length > 1)
    .map(([name, members]) => {
      const exact = IDENTICAL_COPIES.has(name);
      const global = members.find((member) => member.scope === "user") ?? null;
      // Global first: it is the copy that stays.
      const ordered = [...members].sort((a, b) => Number(b.scope === "user") - Number(a.scope === "user"));
      return {
        id: `dup:${name}`,
        skillName: name,
        slug: name,
        kind: exact ? ("exact" as const) : ("name-conflict" as const),
        hasGlobal: global !== null,
        globalEntityId: global?.id ?? null,
        globalMatches: exact && global !== null,
        wastedBytes: exact ? ordered.slice(1).reduce((sum, member) => sum + member.sizeBytes, 0) : 0,
        members: ordered.map((member) => ({
          entityId: member.id,
          name: member.name,
          scope: member.scope,
          project: member.project,
          projectName: projectName(member.project),
          sourcePath: String(member.attrs.folder ?? member.source.path),
          sizeBytes: member.sizeBytes,
          contentHash: exact ? "sample-same" : `sample-${member.id}`,
        })),
        previewText: sampleBody(ordered[0].id).text,
      };
    });
}

export function sampleDiffSkills(leftId: string, rightId: string): SkillDiff {
  const all = buildEntities();
  const label = (id: string) => {
    const item = all.find((entity) => entity.id === id);
    return item ? String(item.attrs.folder ?? item.source.path) : id;
  };
  return {
    leftId,
    rightId,
    leftLabel: label(leftId),
    rightLabel: label(rightId),
    identical: false,
    diffLines: [
      "  # deploy-checklist",
      "  ",
      "  1. Read the request and the files it names.",
      "- 2. Run the storefront smoke tests.",
      "+ 2. Run terraform plan and read the diff.",
      "+ 3. Check the on-call calendar before applying.",
      "  4. Report what changed, most important first.",
    ],
  };
}

export function sampleGetMcpEditDraft(id: string): McpEditDraft {
  const item = buildEntities().find((e) => e.id === id);
  const disk = serverOnDisk(item);
  // What reaches the form is masked the way the core masks it: a key in the arguments, the secret parts of an address.
  return {
    entityId: id,
    name: item?.name ?? "sample-mcp",
    scope: item?.scope ?? "user",
    project: item?.project ?? null,
    transport: disk.url === null ? "stdio" : item?.attrs.transport === "sse" ? "sse" : "http",
    command: disk.command,
    args: maskArgs(disk.args),
    url: disk.url === null ? null : maskUrl(disk.url),
    envKeys: disk.env.map((key) => ({ key, maskedPreview: MASK })),
    headerKeys: disk.headers.map((key) => ({ key, maskedPreview: MASK })),
  };
}

const EDITABLE_HANDLERS: HookHandlerType[] = ["command", "http", "prompt", "agent"];

/** What the edit form of a hook starts from, with the refusals the core makes. */
export function sampleGetHookEditDraft(id: string): HookInput {
  const hook = buildEntities().find((entity) => entity.id === id && entity.kind === "hook");
  if (!hook) {
    throw new Error("This hook is no longer in the inventory. Rescan and try again.");
  }
  if (hook.scope === "plugin") {
    throw new Error(`This hook comes with the plugin ${String(hook.attrs.plugin ?? "a plugin")} and cannot be changed on its own.`);
  }
  if (hook.scope === "managed" || hook.scope === "builtin") {
    throw new Error("Managed and built-in hooks cannot be changed here.");
  }
  const type = String(hook.attrs.type ?? "command") as HookHandlerType;
  if (!EDITABLE_HANDLERS.includes(type)) {
    throw new Error(`This hook uses the handler type '${type}', which cannot be edited here yet. Edit it in its settings file.`);
  }
  const action = hookActions.get(id) ?? String(hook.attrs.action ?? hook.description ?? "");
  return {
    scope: hook.scope,
    project: hook.project,
    event: String(hook.attrs.event ?? ""),
    matcher: String(hook.attrs.matcher ?? ""),
    handlerType: type,
    action: type === "http" ? maskUrl(action) : action,
    timeout: typeof hook.attrs.timeout === "number" ? hook.attrs.timeout : null,
  };
}

const TEMPLATES = "davila7/claude-code-templates";
const TEMPLATES_RAW = `https://raw.githubusercontent.com/${TEMPLATES}/main/cli-tool/components`;
const TEMPLATES_WEB = `https://github.com/${TEMPLATES}/blob/main/cli-tool/components`;

function registryItem(kind: Exclude<CatalogKind, "plugin">, path: string, description: string, installs: number): CatalogItem {
  const folder = { skill: "skills", agent: "agents", hook: "hooks" }[kind];
  const slug = (path.split("/").pop() ?? path).replace(/\.(md|json)$/, "");
  const file = kind === "skill" ? `${path}/SKILL.md` : path;
  return {
    id: `aitmpl:${folder}:${path}`,
    kind,
    name: slug,
    slug,
    description,
    author: TEMPLATES,
    category: path.split("/")[0],
    installs,
    tags: ["aitmpl"],
    source: "web-registry",
    sourceUrl: `${TEMPLATES_WEB}/${folder}/${file}`,
    downloadUrl: `${TEMPLATES_RAW}/${folder}/${file}`,
    content: null,
    hookPreset: null,
    provider: "claude",
    version: null,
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
    provider: "claude",
    version: null,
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
    provider: "claude",
    version: null,
  },
  registryItem("skill", "development/code-review", "Reviews a diff for bugs, risky changes and missing tests, most serious first.", 18420),
  registryItem("skill", "development/react-patterns", "React 19 component, hook and state patterns with accessibility checks.", 9120),
  registryItem("skill", "development/typescript-strict", "Tightens TypeScript: no implicit any, exhaustive unions, typed errors.", 7340),
  registryItem("skill", "database/postgres-tuning", "Reads EXPLAIN plans and proposes indexes for slow PostgreSQL queries.", 5210),
  registryItem("skill", "devops/docker-compose", "Writes and reviews Dockerfiles and docker-compose stacks.", 4460),
  registryItem("skill", "security/dependency-audit", "Audits dependencies for known vulnerabilities and risky licences.", 3980),
  registryItem("skill", "documentation/release-notes", "Drafts release notes from merged pull requests.", 2870),
  registryItem("agent", "programming-languages/java-architect.md", "Enterprise Java 21+, Spring Boot 3, clean architecture, and JVM performance specialist.", 652),
  registryItem("agent", "quality/code-reviewer.md", "Reviews changes for correctness, security and maintainability before a commit.", 4310),
  registryItem("agent", "security/security-auditor.md", "Audits authentication, input handling and secrets for security problems.", 2950),
  registryItem("agent", "programming-languages/python-pro.md", "Idiomatic, typed Python 3.12 with async patterns and pytest.", 2210),
  registryItem("agent", "performance/performance-engineer.md", "Profiles and removes bottlenecks in web and backend code.", 1480),
  registryItem("agent", "frontend/frontend-developer.md", "Builds accessible React interfaces and reviews layout and state.", 1320),
  registryItem("hook", "automation/build-on-change.json", "Automatically runs Maven, Gradle, Cargo, or npm build checks when source files change.", 907),
  registryItem("hook", "formatting/format-on-edit.json", "Runs the project's formatter on every file Claude edits or writes.", 3140),
  registryItem("hook", "testing/test-before-stop.json", "Runs the test suite before Claude finishes, so it cannot stop on a red build.", 2260),
  registryItem("hook", "git/protect-main.json", "Blocks git pushes and force pushes to the main branch.", 1870),
  registryItem("hook", "notifications/desktop-notification.json", "Shows a desktop notification when Claude needs your attention.", 1190),
];

/** A plugin as Claude Code lists it. `design` is the one the sample machine has installed. */
function samplePlugin(name: string, marketplace: string, version: string, installs: number, description: string): CatalogItem {
  const repo = marketplace === "official" ? "anthropics/claude-plugins-official" : `example/${name}`;
  const commit = "0123456789abcdef0123456789abcdef01234567";
  return {
    id: `plugin:claude:${name}@${marketplace}`,
    kind: "plugin",
    name,
    slug: name,
    description,
    author: marketplace,
    category: "",
    installs,
    tags: [],
    source: "marketplace",
    sourceUrl: `https://github.com/${repo}/tree/${commit}`,
    downloadUrl: `https://raw.githubusercontent.com/${repo}/${commit}/`,
    content: null,
    hookPreset: null,
    provider: "claude",
    version,
  };
}

const SAMPLE_PLUGINS: CatalogItem[] = [
  samplePlugin("superpowers", "official", "7.0.2", 91240, "Core skills library for Claude Code: TDD, debugging, collaboration patterns, and proven techniques."),
  samplePlugin("frontend-design", "official", "1.1.1", 54310, "Frontend design skill for UI and UX implementation."),
  samplePlugin("design", "official", "2.4.0", 38800, "Design tools: Figma import and diagrams."),
  samplePlugin("code-review", "official", "3.2.0", 30120, "Reviews a pull request with several agents and scores what they find."),
  samplePlugin("github", "official", "1.4.0", 27650, "Official GitHub MCP server for repository management: issues, pull requests and code search."),
  samplePlugin("security-guidance", "official", "1.0.3", 12480, "Warns about risky patterns while files are edited, with a hook that checks each change."),
  samplePlugin("postgres-toolkit", "community", "0.9.0", 4210, "Reads EXPLAIN plans and proposes indexes, with an MCP server for a local database."),
  samplePlugin("release-helper", "community", "0.4.2", 860, "Drafts release notes and tags a version from merged pull requests."),
];

export function sampleSearchCatalog(kind: CatalogKind, query: string, includeGithub: boolean): CatalogSearchResult {
  const q = query.trim().toLowerCase();
  if (!q) {
    return { items: [], onlineError: null, complete: true };
  }
  // Every word typed has to be somewhere in the entry, as in the app.
  const words = q.split(/[^a-z0-9+#]+/).filter(Boolean);
  const items = [...SAMPLE_CATALOG, ...SAMPLE_PLUGINS].filter((item) => {
    if (item.kind !== kind) return false;
    if (!includeGithub && item.source === "github") return false;
    const text = `${item.name} ${item.slug} ${item.description} ${item.author} ${item.category}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return { items, onlineError: null, complete: true };
}

/** The most installed registry entries of a kind, as the catalog lists them before a search. */
export function samplePopularCatalog(kind: CatalogKind): CatalogSearchResult {
  if (kind === "plugin") {
    return { items: SAMPLE_PLUGINS, onlineError: null, complete: true };
  }
  const items = SAMPLE_CATALOG.filter((item) => item.kind === kind && item.tags.includes("aitmpl")).sort(
    (a, b) => (b.installs ?? 0) - (a.installs ?? 0),
  );
  return { items, onlineError: null, complete: true };
}

const SAMPLE_HOOK_COMMANDS: Record<string, { event: string; matcher: string; action: string; timeout: number | null }> = {
  "build-on-change": { event: "PostToolUse", matcher: "Edit|Write", action: "mvn compile -q", timeout: 30 },
  "format-on-edit": { event: "PostToolUse", matcher: "Edit|Write", action: "npx prettier --write \"$CLAUDE_FILE_PATHS\"", timeout: 20 },
  "test-before-stop": { event: "Stop", matcher: "", action: "npm test --silent", timeout: 120 },
  "protect-main": { event: "PreToolUse", matcher: "Bash", action: "node .claude/hooks/protect-main.js", timeout: 5 },
  "desktop-notification": { event: "Notification", matcher: "", action: "notify-send 'Claude Code' 'Needs your attention'", timeout: null },
};

/** The script a sample hook's command runs, as the catalog would list it beside the entry. */
const SAMPLE_HOOK_SCRIPT = /(?:^|\s)(\.claude\/hooks\/[\w.-]+)/;

export function sampleFetchCatalogDetail(item: CatalogItem): CatalogDetail {
  if (item.kind === "plugin") {
    const runsHook = item.slug === "security-guidance";
    const startsServer = item.slug === "github" || item.slug === "postgres-toolkit";
    return {
      content: [
        `# ${item.name}`,
        "",
        item.description,
        "",
        "## What it adds",
        "",
        "- Skills that Claude loads when a task calls for them.",
        runsHook ? "- A hook that checks each edit." : "- A subagent for the longer jobs.",
        ...(startsServer ? ["- An MCP server."] : []),
        "",
        "_Sample text shown in the browser preview. The real README comes from the plugin's repository._",
        "",
      ].join("\n"),
      description: item.description,
      sourceUrl: item.sourceUrl,
      hookPreset: null,
      companionFiles: [],
      hookFiles: [],
      hookNotes: [],
      plugin: {
        pluginId: item.id.replace(/^plugin:claude:/, ""),
        marketplace: item.author,
        version: item.version,
        commit: "0123456789abcdef0123456789abcdef01234567",
        author: item.author === "official" ? "Anthropic" : "Example Author",
        homepage: null,
        license: "MIT",
        hooks: runsHook ? ["PreToolUse [Edit|Write]: python3 ${CLAUDE_PLUGIN_ROOT}/hooks/security_reminder.py"] : [],
        mcpServers: startsServer ? [`${item.slug}: npx -y ${item.slug}-mcp`] : [],
        inspected: true,
        notes: [],
      },
    };
  }
  if (item.kind === "hook") {
    const preset = SAMPLE_HOOK_COMMANDS[item.slug] ?? SAMPLE_HOOK_COMMANDS["build-on-change"];
    const script = SAMPLE_HOOK_SCRIPT.exec(preset.action)?.[1];
    const folder = (item.downloadUrl ?? "").replace(/[^/]*$/, "");
    return {
      content: JSON.stringify(
        { hooks: { [preset.event]: [{ ...(preset.matcher ? { matcher: preset.matcher } : {}), hooks: [{ type: "command", command: preset.action }] }] } },
        null,
        2,
      ),
      description: item.description,
      sourceUrl: item.sourceUrl,
      hookPreset: { scope: "user", project: null, handlerType: "command", ...preset },
      companionFiles: [],
      // A hook whose command runs a script brings the script along.
      hookFiles: script ? [{ relativePath: script, downloadUrl: `${folder}${script.split("/").pop()}`, sizeBytes: 412, executable: true }] : [],
      hookNotes: [],
      plugin: null,
    };
  }
  const base = (item.downloadUrl ?? "").replace(/\/SKILL\.md$/, "");
  const companionFiles: CatalogCompanionFile[] =
    item.kind === "skill"
      ? [
          { relativePath: "references/checklist.md", downloadUrl: `${base}/references/checklist.md`, sizeBytes: 9174 },
          { relativePath: "references/examples.md", downloadUrl: `${base}/references/examples.md`, sizeBytes: 6013 },
        ]
      : [];
  return {
    content: [
      "---",
      `name: ${item.slug}`,
      `description: "${item.description}"`,
      "---",
      "",
      `# ${item.name}`,
      "",
      item.description,
      "",
      "## When to use",
      "",
      "- The task matches the description above.",
      "- You want the same steps followed every time.",
      "",
      "## Steps",
      "",
      "1. Read the files the request names.",
      "2. Apply the checks in `references/checklist.md`.",
      "3. Report findings, most important first.",
      "",
      "```sh",
      "npm test",
      "```",
      "",
      `_Sample text shown in the browser preview. The real entry comes from ${item.author}._`,
      "",
    ].join("\n"),
    description: item.description,
    sourceUrl: item.sourceUrl,
    hookPreset: null,
    companionFiles,
    hookFiles: [],
    hookNotes: [],
    plugin: null,
  };
}

export function sampleFetchCompanionPreview(downloadUrl: string): string {
  if (/\/hooks\/.*\.(js|py|sh)$/.test(downloadUrl)) {
    const name = downloadUrl.split("/").pop() ?? "hook";
    return [
      "#!/usr/bin/env node",
      `// ${name}: sample script, shown in the browser preview.`,
      'const input = JSON.parse(require("fs").readFileSync(0, "utf8"));',
      'const command = input.tool_input?.command ?? "";',
      "if (/git\\s+push\\b.*\\bmain\\b/.test(command)) {",
      '  console.error("Pushing to main is blocked.");',
      "  process.exit(2);",
      "}",
      "",
    ].join("\n");
  }
  const file = downloadUrl.split("/").slice(-2).join("/");
  return `# ${file}\n\nSample content for \`${file}\`, shown in the browser preview.\n\n- First check\n- Second check\n`;
}

export function sampleFetchSkillCompanions(files: CatalogCompanionFile[]): SkillExtraFile[] {
  return files.map((f) => ({ relativePath: f.relativePath, content: sampleFetchCompanionPreview(f.downloadUrl) }));
}

/** One entry of a sample conversation. */
function turn(role: SessionTurn["role"], text: string, at: number, extra: Partial<SessionTurn> = {}): SessionTurn {
  return {
    role,
    label: null,
    text,
    omitted: 0,
    result: null,
    resultOmitted: 0,
    failed: false,
    timestamp: new Date(at).toISOString(),
    ended: null,
    durationMs: null,
    tokens: null,
    ...extra,
  };
}

/** A sample tool call: how long Claude wrote the call, how long the tool ran, and what came back. */
interface SampleTool {
  label: string;
  text: string;
  result: string;
  writeMs: number;
  runMs: number;
  failed?: boolean;
  resultOmitted?: number;
}

/**
 * A made-up conversation for a sample session: short and long answers, tools
 * that run side by side, one that fails, a notice from a background task, a
 * compaction and an answer that was interrupted. Every entry has its time, so
 * the timeline can be tried in the preview.
 */
function sampleConversation(session: Entity): SessionTurn[] {
  const cwd = String(session.attrs.cwd ?? "C:\\work\\app");
  const started = Date.parse(String(session.attrs.started ?? "")) || NOW - DAY;
  const topic = session.name.replace(/ #\d+$/, "");
  const second = 1000;
  const minute = 60 * second;

  const out: SessionTurn[] = [];
  let clock = started;
  let openedAt = started;
  const used = (output: number) => ({ input: 4, output, cacheRead: 42_000 + out.length * 850, cacheWrite: 1_150 });
  const you = (text: string, afterMs: number) => {
    clock += afterMs;
    openedAt = clock;
    out.push(turn("user", text, clock));
  };
  const think = (ms: number) => {
    clock += ms;
    out.push(turn("note", "", clock, { label: "Thinking", durationMs: Math.round(ms * 0.7) }));
  };
  const say = (text: string, ms: number, output: number) => {
    clock += ms;
    out.push(turn("assistant", text, clock, { tokens: used(output) }));
  };
  const note = (label: string, text: string, ms = 0) => {
    clock += ms;
    out.push(turn("note", text, clock, { label }));
  };
  /** Tools called in one response: they are written one after the other, and run side by side. */
  const run = (...tools: SampleTool[]) => {
    const entries = tools.map((tool) => {
      clock += tool.writeMs;
      return { tool, called: clock };
    });
    let last = clock;
    entries.forEach(({ tool, called }, index) => {
      const ended = Math.max(called, clock) + tool.runMs;
      last = Math.max(last, ended);
      out.push(
        turn("tool", tool.text, called, {
          label: tool.label,
          result: tool.result,
          resultOmitted: tool.resultOmitted ?? 0,
          failed: tool.failed ?? false,
          ended: new Date(ended).toISOString(),
          tokens: index === entries.length - 1 ? used(120 + tool.writeMs / 20) : null,
        }),
      );
    });
    clock = last;
  };
  const done = () => {
    clock += 40;
    out.push(turn("done", "", clock, { durationMs: clock - openedAt }));
  };

  you(`${topic}. Start by finding where it goes wrong.`, 0);
  think(4 * second);
  say("I will look at the code that handles this first, then run the tests to see what fails.", 5 * second, 46);
  run({
    label: "Grep",
    text: "handle|process · path: src",
    result: "src\\service.ts:42:  export async function handle(request: Request) {\nsrc\\service.ts:88:  function process(items: Item[]) {",
    writeMs: 800,
    runMs: 400,
  });
  run({
    label: "Read",
    text: `${cwd}\\src\\service.ts`,
    result: 'import { db } from "./db";\nimport { log } from "./log";\n\nexport async function handle(request: Request) {\n  const items = await db.query(request.filter);',
    resultOmitted: 3_214,
    writeMs: 600,
    runMs: 200,
  });
  run({
    label: "Bash",
    text: "npm test -- service · description: Run the service tests",
    result: "FAIL  src/service.test.ts\n  ✕ keeps the order of items (12 ms)\n\nTests: 1 failed, 14 passed, 15 total",
    failed: true,
    writeMs: 1_200,
    runMs: 17 * second,
  });
  think(6 * second);
  say(
    "The test that fails is about ordering. `process` sorts the items by id, but the caller expects them in the order they arrived.\n\nTwo ways to fix it:\n\n1. Stop sorting in `process` and sort where a sorted list is needed.\n2. Keep the sort and carry the original position along.\n\nThe first is smaller and matches what the test describes. Shall I go ahead with it?",
    14 * second,
    412,
  );
  done();

  you("Yes, the first one. Keep the change small.", 3 * minute);
  run({ label: "Edit", text: `${cwd}\\src\\service.ts`, result: "The file was updated: 1 line removed.", writeMs: 9 * second, runMs: 120 });
  run({
    label: "WebFetch",
    text: "https://••••••@registry.example.invalid/api/items?token=••••••",
    result: '{"items": 3, "order": "as received"}',
    writeMs: second,
    runMs: 2_400,
  });
  run(
    {
      label: "Bash",
      text: "npm test -- service · description: Run the service tests",
      result: "PASS  src/service.test.ts\n\nTests: 15 passed, 15 total",
      writeMs: 900,
      runMs: 21 * second,
    },
    { label: "Grep", text: "sort\\( · path: src", result: "No matches found", writeMs: 700, runMs: 300 },
  );
  note("Note added by Claude Code", "Keep answers short. The user prefers plain words.");
  say("Done. `process` no longer sorts, and all 15 tests pass. Nothing else was changed.", 4 * second, 58);
  done();

  you("/compact", 5 * minute);
  note("Compaction", "The conversation up to here was summarised to make room.", 5 * second);
  note("Summary of the earlier conversation", `Earlier: ${topic.toLowerCase()}. The cause was a sort in process(); it was removed and the tests pass.`, second);

  you("Now check every caller of process() and make sure none of them relied on the sort.", 2 * minute);
  think(7 * second);
  say("I will go through the callers one by one.", 3 * second, 31);
  const callers = ["orders", "invoices", "reports", "exports", "search", "feed", "digest", "audit", "billing", "sync", "queue", "archive"];
  callers.forEach((caller, index) => {
    run(
      {
        label: "Read",
        text: `${cwd}\\src\\${caller}.ts`,
        result: `import { process } from "./service";\n\nexport function ${caller}(items: Item[]) {\n  return process(items).map(render);`,
        resultOmitted: 900 + index * 140,
        writeMs: 700,
        runMs: 150 + index * 20,
      },
      { label: "Grep", text: `${caller}\\( · path: src`, result: `src\\${caller}.ts:3\nsrc\\app.ts:${40 + index}`, writeMs: 500, runMs: 250 },
    );
    if (index === 6) {
      think(9 * second);
    }
  });
  run({
    label: "Bash",
    text: "npm run typecheck · description: Check the types",
    result: "src/reports.ts(18,7): error TS2345: Argument of type 'Item[]' is not assignable to parameter of type 'Sorted<Item>'.",
    failed: true,
    writeMs: 900,
    runMs: 38 * second,
  });
  run({ label: "Edit", text: `${cwd}\\src\\reports.ts`, result: "The file was updated: 1 line added.", writeMs: 6 * second, runMs: 110 });
  run({ label: "Bash", text: "npm run typecheck · description: Check the types", result: "No errors.", writeMs: 800, runMs: 36 * second });
  think(5 * second);
  say(
    "Twelve callers use `process`. Eleven do not care about the order. `reports` did: it handed the list to a function that wants it sorted, so it now sorts there itself. The types check again.",
    11 * second,
    164,
  );
  done();

  clock += 2 * minute;
  openedAt = clock;
  out.push(turn("notice", 'Agent "review" finished', clock, { label: "Background task" }));
  think(3 * second);
  say("The background review found nothing new. It agrees that `reports` was the only caller that relied on the sort.", 4 * second, 52);
  done();

  you("Thanks. Write a line for the changelog.", 90 * second);
  say("Fixed: items keep the order they arrived in.", 2_300, 19);
  done();

  you("Also update the README section about ordering.", 4 * minute);
  think(4 * second);
  run({
    label: "Read",
    text: `${cwd}\\README.md`,
    result: "# App\n\n## Ordering\n\nItems are always returned sorted by id.",
    resultOmitted: 2_050,
    writeMs: 600,
    runMs: 180,
  });
  note("Interrupted", "[Request interrupted by user]", 8 * second);

  return out;
}

/** The entries of a sample session, and how many bytes of its made-up transcript one entry stands for. */
function sampleEntries(id: string): { entries: SessionTurn[]; unit: number; totalBytes: number } {
  const session = buildEntities().find((item) => item.id === id && item.kind === "session");
  if (!session) {
    throw new Error("This session is no longer in the inventory. Rescan and try again.");
  }
  const entries = sampleConversation(session);
  const totalBytes = Math.max(session.sizeBytes, entries.length);
  return { entries, unit: Math.floor(totalBytes / entries.length), totalBytes };
}

function samplePage(entries: SessionTurn[], from: number, to: number, unit: number, totalBytes: number): SessionPage {
  const turns = entries.slice(from, to);
  return {
    turns,
    offset: from * unit,
    nextOffset: to < entries.length ? to * unit : null,
    totalBytes,
    masked: turns.some((entry) => entry.text.includes(MASK)),
    skippedLines: 0,
  };
}

/** How many entries a sample page holds when the conversation is read from its start. */
const SAMPLE_PAGE = 14;

/** One page of a sample conversation, read forward from `offset`. */
export function sampleReadSession(id: string, offset: number): SessionPage {
  const { entries, unit, totalBytes } = sampleEntries(id);
  const from = Math.min(entries.length, Math.ceil(Math.max(0, offset) / unit));
  return samplePage(entries, from, Math.min(entries.length, from + SAMPLE_PAGE), unit, totalBytes);
}

/**
 * The page of a sample conversation that ends at `before`, or at its end. As
 * in the app it holds whole answers: it starts where a prompt does, and only
 * a long answer is cut.
 */
export function sampleReadSessionBefore(id: string, before: number | null): SessionPage {
  const { entries, unit, totalBytes } = sampleEntries(id);
  const to = before === null ? entries.length : Math.min(entries.length, Math.max(0, Math.floor(before / unit)));
  let from = to;
  while (from > 0) {
    from -= 1;
    const taken = to - from;
    const opens = entries[from].role === "user" || entries[from].role === "notice";
    if ((opens && taken >= 8) || taken >= 30) {
      break;
    }
  }
  return samplePage(entries, from, to, unit, totalBytes);
}
