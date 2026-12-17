import { describe, expect, it } from "vitest";
import antigravity from "../../docs/logo/tools/antigravity.svg?raw";
import claude from "../../docs/logo/tools/claude.svg?raw";
import codex from "../../docs/logo/tools/codex.svg?raw";
import type { Entity, Inventory, Kind, ProviderReport } from "./api";
import { MARK, markOf, TOOL_MARKS, UNKNOWN_MARK } from "./toolIcons";
import { findInTool, installedTools, keepersOf, memoryFileOf, placeFor, readBy, scopeInventory, scopeProblem, sharesOf, toolsForCatalog, toolsOf, toolsThatTake, toolWord, whyNot } from "./tools";

type Places = Partial<Record<Kind, [user: string | null, project: string | null]>>;

/** A tool as the core reports it. `noCreate` are kinds it takes no new items of; `places` where it writes the others. */
function report(id: string, name: string, surfaces: string[], installed: boolean, noCreate: Kind[] = [], places: Places = {}): ProviderReport {
  const kinds = [...new Set<Kind>([...noCreate, ...(Object.keys(places) as Kind[]), "project", "session"])];
  return {
    info: { id, name, surfaces: surfaces.map((surface) => ({ id: surface, name: surface })), docsUrl: "" },
    detection: { surfaces: surfaces.map((surface) => ({ surface, installed, version: null, roots: [], notes: [] })) },
    capabilities: {
      kinds: kinds.map((kind) => {
        const [userPlace, projectPlace] = places[kind] ?? [null, null];
        return {
          kind,
          read: { support: "yes" },
          create: noCreate.includes(kind) ? { support: "no", reason: `${name} has none of these.` } : { support: "yes" },
          edit: { support: "yes" },
          delete: { support: "yes" },
          ...(userPlace ? { userPlace } : {}),
          ...(projectPlace ? { projectPlace } : {}),
        };
      }),
      hookEvents: [],
      hookHandlers: [],
    },
  };
}

function entity(id: string, kind: Kind, provider: string, consumers: string[], project: string | null = null, attrs: Record<string, unknown> = {}): Entity {
  return {
    id,
    provider,
    kind,
    scope: project === null ? "user" : "project",
    name: id,
    description: null,
    source: { path: `C:\\home\\${id}\\SKILL.md`, pointer: null },
    project,
    consumers,
    status: "active",
    sizeBytes: kind === "project" ? Number(attrs.transcriptBytes) || 0 : 1,
    modifiedMs: null,
    sensitive: false,
    attrs,
  };
}

const share = (sessions: number, transcriptBytes: number, lastActivity: string | null) => ({ sessions, transcriptBytes, lastActivity });

const entities: Entity[] = [
  // One folder three tools worked in: Claude listed it first, and it carries what each keeps of it.
  entity("app", "project", "claude", ["claude-code", "codex", "antigravity"], "c:/work/app", {
    sessions: 26,
    transcriptBytes: 6800,
    lastActivity: "2026-11-20T10:00:00Z",
    autoMemory: true,
    byTool: { claude: share(24, 6000, "2026-11-20T10:00:00Z"), codex: share(1, 500, "2026-11-12T09:00:00Z"), antigravity: share(1, 300, "2026-11-10T09:00:00Z") },
  }),
  entity("lib", "project", "codex", ["codex"], "c:/work/lib", {
    sessions: 1,
    transcriptBytes: 40,
    lastActivity: "2026-11-01T09:00:00Z",
    byTool: { codex: share(1, 40, "2026-11-01T09:00:00Z") },
  }),
  // A project only Claude Code worked in, which holds a skill Codex reads.
  entity("web", "project", "claude", ["claude-code"], "c:/work/web", { sessions: 3, transcriptBytes: 90, lastActivity: null, byTool: { claude: share(3, 90, null) } }),
  entity("claude-skill", "skill", "claude", ["claude-code", "claude-desktop"]),
  // Read by two tools, listed by the one that found it first.
  entity("shared-skill", "skill", "codex", ["codex", "antigravity"], "c:/work/app"),
  entity("codex-in-web", "skill", "codex", ["codex"], "c:/work/web"),
  entity("codex-session", "session", "codex", ["codex"], "c:/work/lib"),
  entity("no-readers", "setting", "antigravity", []),
];

const inventory: Inventory = {
  providers: [
    report("claude", "Claude", ["claude-code", "claude-desktop"], true),
    report("codex", "Codex", ["codex"], true, ["command"], { skill: ["~/.agents/skills", ".agents/skills"], "mcp-server": ["~/.codex/config.toml", null], memory: ["~/.codex/AGENTS.md", "AGENTS.md"] }),
    report("antigravity", "Antigravity", ["antigravity"], true, ["command"], { skill: ["~/.gemini/config/skills", ".agents/skills"] }),
    report("another", "Another", ["another"], false),
  ],
  entities,
  edges: [
    { from: "app", to: "shared-skill", rel: "contains" },
    { from: "lib", to: "codex-session", rel: "contains" },
    { from: "app", to: "claude-skill", rel: "uses" },
  ],
  diagnostics: [
    { level: "info", provider: "claude", message: "a", path: null },
    { level: "warn", provider: "codex", message: "b", path: null },
  ],
  disk: [
    { surface: "claude-code", label: "projects", path: "x", bytes: 1, files: 1 },
    { surface: "codex", label: "sessions", path: "y", bytes: 2, files: 1 },
  ],
  counts: (["project", "session", "skill", "setting"] as Kind[]).map((kind) => ({ kind, count: entities.filter((item) => item.kind === kind).length })),
  scannedAtMs: 0,
  durationMs: 0,
  readOnly: true,
};

describe("the tools on the machine", () => {
  const tools = installedTools(inventory);
  const [claudeTool, codexTool, agyTool] = tools;
  const byId = (id: string) => entities.find((item) => item.id === id)!;

  it("are the installed ones only, in the order the core lists them", () => {
    expect(tools.map((tool) => tool.id)).toEqual(["claude", "codex", "antigravity"]);
    expect(claudeTool.surfaces).toEqual(["claude-code", "claude-desktop"]);
    expect(installedTools(null)).toEqual([]);
  });

  it("read an item when one of their programs does, whoever listed it first", () => {
    expect(toolsOf(byId("shared-skill"), tools).map((tool) => tool.id)).toEqual(["codex", "antigravity"]);
    expect(readBy(byId("claude-skill"), codexTool)).toBe(false);
    // An item nobody is named for belongs to the tool that listed it.
    expect(readBy(byId("no-readers"), agyTool)).toBe(true);
    expect(readBy(byId("no-readers"), codexTool)).toBe(false);
  });

  it("see their own items, the projects those are in, and what THEY keep of each project", () => {
    const seen = scopeInventory(inventory, codexTool);
    // `web` is there too: Claude Code found it, and Codex keeps a skill in it.
    expect(seen.entities.map((item) => item.id)).toEqual(["app", "lib", "web", "shared-skill", "codex-in-web", "codex-session"]);
    const app = seen.entities[0];
    // Codex's one session there, not the 26 of every tool, and nothing only Claude Code records.
    expect({ sessions: app.attrs.sessions, bytes: app.sizeBytes, last: app.attrs.lastActivity, memory: app.attrs.autoMemory }).toEqual({
      sessions: 1,
      bytes: 500,
      last: "2026-11-12T09:00:00Z",
      memory: undefined,
    });
    // A project it keeps something in, but has never worked in, has no sessions of its own.
    const web = seen.entities[2];
    expect({ sessions: web.attrs.sessions, bytes: web.sizeBytes }).toEqual({ sessions: 0, bytes: 0 });
    expect(seen.edges).toEqual([
      { from: "app", to: "shared-skill", rel: "contains" },
      { from: "lib", to: "codex-session", rel: "contains" },
    ]);
    expect(seen.diagnostics.map((note) => note.message)).toEqual(["b"]);
    expect(seen.disk.map((entry) => entry.label)).toEqual(["sessions"]);
    expect(Object.fromEntries(seen.counts.map((entry) => [entry.kind, entry.count]))).toEqual({ project: 3, session: 1, skill: 2, setting: 0 });

    // Claude keeps its own numbers, and what only it records.
    const forClaude = scopeInventory(inventory, claudeTool);
    expect(forClaude.entities.map((item) => item.id)).toEqual(["app", "web", "claude-skill"]);
    expect({ sessions: forClaude.entities[0].attrs.sessions, memory: forClaude.entities[0].attrs.autoMemory }).toEqual({ sessions: 24, memory: true });
    expect(scopeInventory(inventory, agyTool).entities.map((item) => item.id)).toEqual(["app", "shared-skill", "no-readers"]);
    // With no tool chosen, nothing is left out and nothing is copied.
    expect(scopeInventory(inventory, null)).toBe(inventory);
    // The inventory itself is never changed by narrowing it.
    expect(byId("app").attrs.sessions).toBe(26);
  });

  it("know what each keeps of a project, and whose records can be removed", () => {
    expect(sharesOf(byId("app")).codex).toEqual({ sessions: 1, transcriptBytes: 500, lastActivity: "2026-11-12T09:00:00Z" });
    expect(sharesOf(byId("claude-skill"))).toEqual({});
    expect(keepersOf(byId("app"), tools).map((tool) => tool.id)).toEqual(["claude", "codex", "antigravity"]);
    expect(keepersOf(byId("lib"), tools).map((tool) => tool.id)).toEqual(["codex"]);
    // Codex reads a skill in `web`, but keeps no sessions of it: it has no records to remove.
    expect(keepersOf(byId("web"), tools).map((tool) => tool.id)).toEqual(["claude"]);
    expect(keepersOf(byId("web"), [codexTool])).toEqual([]);
    // Antigravity keeps workspace records even with 0 sessions.
    const agyOnly: Entity = {
      ...byId("web"),
      id: "docs",
      provider: "antigravity",
      attrs: { byTool: { antigravity: { sessions: 0, transcriptBytes: 0, lastActivity: null } } },
    };
    expect(keepersOf(agyOnly, tools).map((tool) => tool.id)).toEqual(["antigravity"]);
  });

  it("say what they cannot do, and leave the rest to the core", () => {
    expect(whyNot(codexTool, "command", "create")).toBe("Codex has none of these.");
    expect(whyNot(codexTool, "command", "edit")).toBeNull();
    expect(whyNot(codexTool, "skill", "create")).toBeNull();
    expect(whyNot(null, "skill", "delete")).toBeNull();
    expect(toolsThatTake(tools, "command").map((tool) => tool.id)).toEqual(["claude"]);
    // A tool names where it writes. A scope it names no place for is one it does not have.
    expect(scopeProblem(codexTool, "mcp-server", "project")).toMatch(/one place/);
    expect(scopeProblem(codexTool, "mcp-server", "user")).toBeNull();
    expect(scopeProblem(codexTool, "skill", "project")).toBeNull();
    expect(scopeProblem(agyTool, "hook", "project-local")).toMatch(/Only Claude Code/);
    expect(scopeProblem(claudeTool, "hook", "project-local")).toBeNull();
    expect(scopeProblem(null, "hook", "project-local")).toBeNull();
  });

  it("say where a new item goes, in their own folders", () => {
    expect(placeFor(codexTool, "skill", "user", "notes")).toBe("~/.agents/skills/notes/");
    expect(placeFor(codexTool, "skill", "project")).toBe("<project>/.agents/skills/<name>/");
    expect(placeFor(agyTool, "skill", "user", "notes")).toBe("~/.gemini/config/skills/notes/");
    expect(placeFor(codexTool, "memory", "project")).toBe("<project>/AGENTS.md");
    expect(placeFor(codexTool, "mcp-server", "project")).toBeUndefined();
    // Claude Code's places are worded by the interface itself.
    expect(placeFor(claudeTool, "skill", "user")).toBeUndefined();
  });

  it("take from the catalog what fits them", () => {
    expect(toolsForCatalog(tools, "skill").map((tool) => tool.id)).toEqual(["claude", "codex", "antigravity"]);
    // Its hooks and plugins are Claude Code's.
    expect(toolsForCatalog(tools, "hook").map((tool) => tool.id)).toEqual(["claude"]);
    expect(toolsForCatalog(tools, "plugin").map((tool) => tool.id)).toEqual(["claude"]);
    expect(toolsForCatalog([codexTool, agyTool], "hook")).toEqual([]);
  });

  it("have their own words for things", () => {
    expect(toolWord(claudeTool)).toBe("Claude Code");
    expect(toolWord(codexTool)).toBe("Codex");
    expect(toolWord(null)).toBe("Claude Code");
    expect(memoryFileOf("codex", "user")).toBe("AGENTS.md");
    expect(memoryFileOf("antigravity", "user")).toBe("GEMINI.md");
    expect(memoryFileOf("antigravity", "project")).toBe("AGENTS.md");
    expect(memoryFileOf("something-new", "project")).toBe("CLAUDE.md");
  });

  it("find the item a new one of the same name would replace: what the tool reads, there", () => {
    const inApp = { scope: "project" as const, project: "c:/work/app" };
    // Listed under Codex, read by Antigravity too: it is in the way for both.
    expect(findInTool(entities, codexTool, "skill", "Shared-Skill", inApp)?.id).toBe("shared-skill");
    expect(findInTool(entities, agyTool, "skill", "shared-skill", inApp)?.id).toBe("shared-skill");
    expect(findInTool(entities, claudeTool, "skill", "shared-skill", inApp)).toBeNull();
    expect(findInTool(entities, codexTool, "skill", "shared-skill", { scope: "user", project: null })).toBeNull();
    expect(findInTool(entities, codexTool, "skill", "  ", inApp)).toBeNull();
  });
});

describe("the marks of the tools", () => {
  const files: Record<string, string> = { claude, codex, antigravity };

  it("are drawn for every tool the core knows, each unlike the others", () => {
    expect(Object.keys(TOOL_MARKS).sort()).toEqual(Object.keys(files).sort());
    expect(new Set(Object.values(TOOL_MARKS).map((mark) => mark.shape)).size).toBe(Object.keys(TOOL_MARKS).length);
    // Each is path data and nothing else, on the square the app draws them on.
    for (const mark of [...Object.values(TOOL_MARKS), UNKNOWN_MARK]) {
      expect(mark.shape).toMatch(/^[MmLlHhVvCcSsQqTtAaZz0-9eE.,\- ]+$/);
    }
    expect(markOf("something-new")).toBe(UNKNOWN_MARK);
  });

  it.each(Object.keys(files))("%s is the same drawing in its file as in the app", (tool) => {
    const svg = files[tool];
    const mark = markOf(tool);
    expect(svg).toContain(`viewBox="0 0 ${MARK.size} ${MARK.size}"`);
    expect([...svg.matchAll(/<path d="([^"]+)"/g)].map((match) => match[1])).toEqual([mark.shape]);
    // One filled shape and nothing else that draws, runs or loads.
    expect(svg).not.toMatch(/<(script|image|use|foreignObject|style)\b|\son[a-z]+=|href=/i);
    // It takes the colour of the text around it, and says whose mark it is.
    expect(svg).toContain('fill="currentColor"');
    expect(svg).toContain(mark.shows);
    expect(mark.owner).not.toBe("");
    expect(svg).toContain(`a trademark of ${mark.owner}`);
  });
});
