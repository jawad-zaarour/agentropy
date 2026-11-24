import { describe, expect, it } from "vitest";
import type { Entity, Inventory, Kind } from "../../lib/api";
import { sampleInventory } from "../../lib/sample";
import { usageByEntity } from "../../lib/usage";
import {
  buildIndex,
  childrenOf,
  findEntity,
  findJumpTarget,
  GROUP_LIMIT,
  initialExpanded,
  locateEntity,
  type MapIndex,
  type MapNode,
  nearestShowing,
  nextLimit,
  passesLens,
  pathTo,
  rootNode,
  usageOf,
  usageTally,
  visibleTree,
} from "./model";

let serial = 0;
function entity(kind: Kind, name: string, extra: Partial<Entity> = {}): Entity {
  serial += 1;
  return {
    id: `${kind}:${serial}`,
    provider: "claude",
    kind,
    scope: "user",
    name,
    description: null,
    source: { path: `C:\\x\\${name}`, pointer: null },
    project: null,
    consumers: ["claude-code"],
    status: "active",
    sizeBytes: 2048,
    modifiedMs: 1_000 + serial,
    sensitive: false,
    attrs: {},
    ...extra,
  };
}

/** A small machine: one project, two sessions, a plugin that provides a skill. */
function machine() {
  const app = "c:/work/app";
  const project = entity("project", "app", { scope: "project", project: app, attrs: { sessions: 2 } });
  const userSkill = entity("skill", "alpha");
  const projectSkill = entity("skill", "delta", { scope: "project", project: app });
  const plugin = entity("plugin", "demo");
  const pluginSkill = entity("skill", "paint", { scope: "plugin" });
  const server = entity("mcp-server", "search");
  const agent = entity("agent", "reviewer");
  const memory = entity("memory", "CLAUDE.md", { scope: "project", project: app });
  const lost = entity("session", "stray", { scope: "project", project: "c:/gone" });
  const older = entity("session", "First talk", {
    scope: "project",
    project: app,
    modifiedMs: 10,
    attrs: { usedSkills: [{ name: "alpha", count: 2, id: userSkill.id }] },
  });
  const newer = entity("session", "Second talk", {
    scope: "project",
    project: app,
    modifiedMs: 20,
    attrs: {
      usedSkills: [
        { name: "alpha", count: 5, id: userSkill.id },
        { name: "delta", count: 1, id: projectSkill.id },
        // Two names for one item are counted together.
        { name: "paint", count: 1, id: pluginSkill.id },
        { name: "demo:paint", count: 3, id: pluginSkill.id },
        { name: "pdf", count: 9, id: null },
      ],
      usedMcpServers: [
        { name: "search", count: 7, id: server.id },
        { name: "claude.ai Gmail", count: 1, id: null },
      ],
      usedAgents: [
        { name: "reviewer", count: 1, id: agent.id },
        { name: "Explore", count: 4, id: null, builtIn: true },
      ],
      usedPlugins: [{ name: "demo", count: 3, id: plugin.id }],
    },
  });
  const entities = [project, userSkill, projectSkill, plugin, pluginSkill, server, agent, memory, lost, older, newer];
  const inventory: Inventory = {
    providers: [
      {
        info: { id: "claude", name: "Claude", surfaces: [{ id: "claude-code", name: "Claude Code" }], docsUrl: "" },
        detection: { surfaces: [{ surface: "claude-code", installed: true, version: null, roots: [], notes: [] }] },
        capabilities: { kinds: [], hookEvents: [], hookHandlers: [] },
      },
    ],
    entities,
    edges: [{ from: plugin.id, to: pluginSkill.id, rel: "provides" }],
    diagnostics: [],
    disk: [],
    counts: [],
    scannedAtMs: 0,
    durationMs: 0,
    readOnly: true,
  };
  return { inventory, index: buildIndex(inventory), project, userSkill, projectSkill, plugin, pluginSkill, server, agent, older, newer, lost };
}

/** Walk down from a node by the labels of its children. */
function walk(index: MapIndex, from: MapNode, ...labels: string[]): MapNode {
  let current = from;
  for (const label of labels) {
    const next = childrenOf(index, current).find((child) => child.label === label);
    if (!next) {
      throw new Error(`no child "${label}" under "${current.label}"`);
    }
    current = next;
  }
  return current;
}

const labels = (nodes: MapNode[]) => nodes.map((node) => node.label);

describe("the map of a machine", () => {
  it("starts with the branches a machine has", () => {
    const { index } = machine();
    const root = rootNode(index, null);
    expect(root.label).toBe("This machine");
    expect(root.note).toBe("Claude Code");
    expect(labels(childrenOf(index, root))).toEqual(["Global", "Plugins", "Projects", "Not placed"]);
  });

  it("lists user items once, under Global", () => {
    const { index } = machine();
    const section = walk(index, rootNode(index, null), "Global");
    expect(labels(childrenOf(index, section))).toEqual(["Skills", "Subagents", "MCP servers"]);
    // The plugin's skill is not repeated here: it is listed under its plugin.
    expect(labels(childrenOf(index, walk(index, section, "Skills")))).toEqual(["alpha"]);
  });

  it("puts what a plugin provides under the plugin", () => {
    const { index } = machine();
    const plugin = walk(index, rootNode(index, null), "Plugins", "demo");
    expect(plugin.type).toBe("entity");
    expect(labels(childrenOf(index, plugin))).toEqual(["Skills", "Used in sessions"]);
    expect(labels(childrenOf(index, walk(index, plugin, "Skills")))).toEqual(["paint"]);
  });

  it("groups a project's own items and expands inherited global & plugin items", () => {
    const { index } = machine();
    const project = walk(index, rootNode(index, null), "Projects", "app");
    expect(project.note).toBe("2 sessions");
    const children = childrenOf(index, project);
    expect(labels(children)).toEqual(["Sessions", "Memory & rules", "Skills", "Inherited"]);
    expect(children[children.length - 1].type).toBe("group");
    const inherited = childrenOf(index, children[children.length - 1]);
    expect(inherited.every((n) => n.type === "ref")).toBe(true);
    // Newest session first.
    expect(labels(childrenOf(index, children[0]))).toEqual(["Second talk", "First talk"]);
  });

  it("shows what a session used, as links to the items", () => {
    const { index, userSkill, pluginSkill } = machine();
    const session = walk(index, rootNode(index, null), "Projects", "app", "Sessions", "Second talk");
    expect(labels(childrenOf(index, session))).toEqual(["Skills used", "MCP servers used", "Subagents used", "Plugins used"]);

    const skills = childrenOf(index, walk(index, session, "Skills used"));
    // Most used first; the two names of "paint" are one entry with both counts.
    expect(skills.map((node) => [node.label, node.type, node.note])).toEqual([
      ["pdf", "ghost", "not on this machine"],
      ["alpha", "ref", "×5"],
      ["paint", "ref", "×4"],
      ["delta", "ref", "×1"],
    ]);
    expect(skills[1].entityId).toBe(userSkill.id);
    expect(skills[2].entityId).toBe(pluginSkill.id);

    const agents = childrenOf(index, walk(index, session, "Subagents used"));
    expect(agents.map((node) => [node.label, node.type, node.note])).toEqual([
      ["Explore", "ghost", "built in"],
      ["reviewer", "ref", "×1"],
    ]);
  });

  it("lets a link be followed the other way", () => {
    const { index, plugin, project } = machine();
    const session = walk(index, rootNode(index, null), "Projects", "app", "Sessions", "Second talk");
    const alpha = walk(index, session, "Skills used", "alpha");
    expect(labels(childrenOf(index, alpha))).toEqual(["Used in sessions"]);
    const sessions = childrenOf(index, walk(index, alpha, "Used in sessions"));
    expect(sessions.map((node) => [node.label, node.type, node.note])).toEqual([
      ["Second talk", "ref", "×5"],
      ["First talk", "ref", "×2"],
    ]);
    // A linked session also says which project it belongs to.
    const linked = childrenOf(index, sessions[1]);
    expect(linked.map((node) => [node.label, node.note])).toEqual([
      ["Skills used", "1"],
      ["app", "lives here"],
    ]);
    expect(linked[1].entityId).toBe(project.id);

    // A plugin's skill points back at its plugin.
    const paint = childrenOf(index, walk(index, session, "Skills used", "paint"));
    expect(paint.map((node) => [node.label, node.note])).toEqual([
      ["Used in sessions", "1"],
      ["demo", "provides this"],
    ]);
    expect(paint[1].entityId).toBe(plugin.id);
  });

  it("keeps items it cannot place, instead of dropping them", () => {
    const { index } = machine();
    const other = walk(index, rootNode(index, null), "Not placed");
    expect(other.note).toBe("1 item");
    expect(labels(childrenOf(index, walk(index, other, "Sessions")))).toEqual(["stray"]);
  });

  it("can be centred on one item", () => {
    const { index, projectSkill } = machine();
    const root = rootNode(index, projectSkill.id);
    expect(root.type).toBe("root");
    expect(root.label).toBe("delta");
    expect(root.entityId).toBe(projectSkill.id);
    expect(childrenOf(index, root).map((node) => [node.label, node.note])).toEqual([
      ["Used in sessions", "1"],
      ["app", "lives here"],
    ]);
    // An id that no longer exists falls back to the whole machine.
    expect(rootNode(index, "skill:gone").label).toBe("This machine");
  });
});

describe("what is showing", () => {
  it("opens only the branches that were asked for", () => {
    const { index } = machine();
    const root = rootNode(index, null);
    const closed = visibleTree(index, root, new Set(), new Map());
    expect(closed.map((item) => item.node.label)).toEqual(["This machine"]);

    const first = visibleTree(index, root, initialExpanded(root), new Map());
    expect(first.map((item) => [item.depth, item.node.label])).toEqual([
      [0, "This machine"],
      [1, "Global"],
      [1, "Plugins"],
      [1, "Projects"],
      [2, "app"],
      [1, "Not placed"],
    ]);
    const projects = first[3];
    expect(projects.expanded).toBe(true);
    expect(projects.childIds).toEqual([first[4].node.id]);
    expect([projects.position, projects.setSize]).toEqual([3, 4]);
    expect(first[4].parentId).toBe(projects.node.id);
    expect(pathTo(first, first[4].node.id).map((item) => item.node.label)).toEqual(["This machine", "Projects", "app"]);
  });

  it("draws a long group in steps", () => {
    const { inventory } = machine();
    const many = Array.from({ length: GROUP_LIMIT + 30 }, (_, i) => entity("command", `cmd-${i}`));
    const index = buildIndex({ ...inventory, entities: [...inventory.entities, ...many] });
    const group = walk(index, rootNode(index, null), "Global", "Commands");
    expect(group.note).toBe(String(GROUP_LIMIT + 30));

    const first = childrenOf(index, group);
    expect(first).toHaveLength(GROUP_LIMIT + 1);
    expect(first[GROUP_LIMIT]).toMatchObject({ type: "more", label: "+30 more" });

    const second = childrenOf(index, group, nextLimit(undefined));
    expect(second[second.length - 1]).toMatchObject({ type: "more", label: "+6 more" });
    const third = childrenOf(index, group, nextLimit(nextLimit(undefined)));
    expect(third).toHaveLength(GROUP_LIMIT + 30);
    expect(third.every((node) => node.type === "entity")).toBe(true);
  });
});

describe("on the sample data", () => {
  const inventory = sampleInventory();
  const index = buildIndex(inventory);
  const root = rootNode(index, null);

  /** Open every branch down to items in their own place (links are not followed, they can loop). */
  function everything(): MapNode[] {
    const out: MapNode[] = [];
    const visit = (current: MapNode) => {
      out.push(current);
      if (current.type !== "ref") {
        childrenOf(index, current, Number.MAX_SAFE_INTEGER).forEach(visit);
      }
    };
    visit(root);
    return out;
  }

  it("shows every item exactly once in its own place", () => {
    const placed = everything()
      .filter((node) => node.type === "entity")
      .map((node) => node.entityId);
    expect(placed.slice().sort()).toEqual(inventory.entities.map((item) => item.id).sort());
  });

  it("gives every node its own id", () => {
    const ids = everything().map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("only links to items that exist", () => {
    for (const node of everything()) {
      if (node.entityId !== null) {
        expect(index.byId.has(node.entityId), node.id).toBe(true);
      }
    }
  });

  it("finds ancestor paths for jump queries", () => {
    const found = findJumpTarget(index, root, "code-review");
    expect(found).not.toBeNull();
    expect(found!.expandIds).toContain("root");
    expect(found!.targetId).toContain("e:");
  });

  it("opens exactly the branches that lead to any item", () => {
    for (const entity of inventory.entities) {
      const found = locateEntity(index, root, entity.id);
      expect(found, entity.id).not.toBeNull();
      const expanded = new Set(found!.expandIds);
      const limits = new Map(found!.groupId === null ? [] : [[found!.groupId, Number.MAX_SAFE_INTEGER] as const]);
      const drawn = visibleTree(index, root, expanded, limits);
      const node = drawn.find((item) => item.node.id === found!.targetId);
      expect(node?.node.entityId, entity.id).toBe(entity.id);
      expect(node?.node.type).toBe("entity");
    }
  });

  it("has no place for an item on a map centred on something else", () => {
    const skill = inventory.entities.find((entity) => entity.kind === "skill")!;
    expect(locateEntity(index, rootNode(index, skill.id), skill.id)).toBeNull();
    expect(locateEntity(index, root, "skill:gone")).toBeNull();
  });
});

describe("searching the map", () => {
  const inventory = sampleInventory();
  const index = buildIndex(inventory);

  it("prefers an exact name, then a name that starts with the words, then one that contains them", () => {
    expect(findEntity(index, "infra")?.kind).toBe("project");
    expect(findEntity(index, "code")?.name).toBe("code-review");
    // Something you configure comes before the many sessions that merely mention the word.
    expect(findEntity(index, "review")?.name).toBe("reviewer");
    expect(findEntity(index, "fix the login")?.kind).toBe("session");
  });

  it("falls back to descriptions, and gives up when nothing matches", () => {
    expect(findEntity(index, "query plans")?.name).toBe("sql-tuning");
    expect(findEntity(index, "zzz-nothing")).toBeNull();
    expect(findEntity(index, "   ")).toBeNull();
  });
});

describe("adding from the map", () => {
  const { index, project } = machine();
  const root = rootNode(index, null);

  it("offers Global on the Global branch and its groups", () => {
    const global = walk(index, root, "Global");
    expect(global.addTarget).toEqual({ scope: "user", project: null });
    expect(global.addKind).toBeNull();
    const skills = walk(index, global, "Skills");
    expect(skills.addTarget).toEqual({ scope: "user", project: null });
    expect(skills.addKind).toBe("skill");
  });

  it("offers the project on a project and on the groups it owns", () => {
    const node = walk(index, root, "Projects", "app");
    expect(node.addTarget).toEqual({ scope: "project", project: project.project });
    expect(walk(index, node, "Skills").addTarget).toEqual({ scope: "project", project: project.project });
    // Sessions cannot be created, so their group offers nothing.
    expect(walk(index, node, "Sessions").addTarget).toBeNull();
  });

  it("offers nothing on plugins, links, and the machine itself", () => {
    expect(root.addTarget).toBeNull();
    const plugin = walk(index, root, "Plugins", "demo");
    expect(plugin.addTarget).toBeNull();
    expect(walk(index, plugin, "Skills").addTarget).toBeNull();
    const session = walk(index, root, "Projects", "app", "Sessions", "Second talk");
    expect(walk(index, session, "Skills used", "alpha").addTarget).toBeNull();
  });

  it("offers nothing on a project whose folder is gone", () => {
    const sample = buildIndex(sampleInventory());
    const gone = walk(sample, rootNode(sample, null), "Projects", "old-prototype");
    expect(gone.addTarget).toBeNull();
  });
});

/**
 * The small machine, with items no transcript shows being used: a Global
 * skill, a project's subagent, and a plugin (`quiet`) with what it provides.
 * `kit` is a plugin with no mark of its own that provides a used skill.
 */
function lensMachine() {
  const base = machine();
  const app = "c:/work/app";
  const idleSkill = entity("skill", "beta");
  const idleAgent = entity("agent", "scribe", { scope: "project", project: app });
  const quiet = entity("plugin", "quiet");
  const hush = entity("skill", "hush", { scope: "plugin" });
  const tidy = entity("command", "tidy", { scope: "plugin" });
  const kit = entity("plugin", "kit");
  const weld = entity("skill", "weld", { scope: "plugin" });
  const third = entity("session", "Third talk", {
    scope: "project",
    project: app,
    modifiedMs: 30,
    attrs: { usedSkills: [{ name: "kit:weld", count: 2, id: weld.id }] },
  });
  const inventory: Inventory = {
    ...base.inventory,
    entities: [...base.inventory.entities, idleSkill, idleAgent, quiet, hush, tidy, kit, weld, third],
    edges: [
      ...base.inventory.edges,
      { from: quiet.id, to: hush.id, rel: "provides" },
      { from: quiet.id, to: tidy.id, rel: "provides" },
      { from: kit.id, to: weld.id, rel: "provides" },
    ],
  };
  return { ...base, inventory, index: buildIndex(inventory), idleSkill, idleAgent, quiet, hush, tidy, kit, weld };
}

describe("recorded use on the map", () => {
  it("writes on an item how much sessions used it, where the item lives", () => {
    const { index, userSkill, pluginSkill, plugin } = machine();
    const root = rootNode(index, null);
    // Two sessions used alpha: twice, then five times.
    expect(walk(index, root, "Global", "Skills", "alpha").usage).toEqual({ sessions: 2, uses: 7 });
    expect(walk(index, root, "Projects", "app", "Skills", "delta").usage).toEqual({ sessions: 1, uses: 1 });
    // Two names for one item in one session are one session, with both counts.
    expect(walk(index, root, "Plugins", "demo", "Skills", "paint").usage).toEqual({ sessions: 1, uses: 4 });
    expect(walk(index, root, "Plugins", "demo").usage).toEqual({ sessions: 1, uses: 3 });
    expect(usageOf(index, pluginSkill.id)).toEqual({ sessions: 1, uses: 4 });
    expect(usageOf(index, plugin.id)).toEqual({ sessions: 1, uses: 3 });
    // A map centred on the item says it too.
    expect(rootNode(index, userSkill.id).usage).toEqual({ sessions: 2, uses: 7 });
  });

  it("says nothing where use is not recorded, or where a note already says why a link is there", () => {
    const { index, idleSkill } = lensMachine();
    const root = rootNode(index, null);
    expect(walk(index, root, "Global", "Skills", "beta").usage).toBeNull();
    expect(usageOf(index, idleSkill.id)).toBeNull();
    // Memory files and sessions are not kinds whose use transcripts record.
    expect(walk(index, root, "Projects", "app", "Memory & rules", "CLAUDE.md").usage).toBeNull();
    expect(walk(index, root, "Projects", "app", "Sessions", "Second talk").usage).toBeNull();
    // A link keeps its own note: how often this one session used the item.
    const link = walk(index, root, "Projects", "app", "Sessions", "Second talk", "Skills used", "alpha");
    expect([link.type, link.note, link.usage]).toEqual(["ref", "×5", null]);
  });

  it("agrees with the counts the lists show", () => {
    const inventory = sampleInventory();
    const index = buildIndex(inventory);
    const listed = usageByEntity(inventory.entities);
    expect(listed.size).toBeGreaterThan(0);
    for (const item of inventory.entities) {
      expect(usageOf(index, item.id), item.id).toEqual(listed.get(item.id) ?? null);
    }
  });
});

describe("the usage lens", () => {
  const notes = (nodes: MapNode[]) => nodes.map((node) => [node.label, node.note]);

  it("leaves every count as it was when it shows all", () => {
    const { index } = lensMachine();
    const root = rootNode(index, null);
    expect(notes(childrenOf(index, walk(index, root, "Global"), GROUP_LIMIT, "all"))).toEqual([
      ["Skills", "2"],
      ["Subagents", "1"],
      ["MCP servers", "1"],
    ]);
    expect(childrenOf(index, root, GROUP_LIMIT, "all")).toEqual(childrenOf(index, root));
  });

  it("keeps the used items, and says how many of how many", () => {
    const { index } = lensMachine();
    const root = rootNode(index, null);
    const under = (parent: MapNode) => childrenOf(index, parent, GROUP_LIMIT, "used");
    const step = (parent: MapNode, label: string) => {
      const next = under(parent).find((child) => child.label === label);
      if (!next) {
        throw new Error(`no child "${label}" under "${parent.label}"`);
      }
      return next;
    };

    const global = step(root, "Global");
    expect(notes(under(global))).toEqual([
      ["Skills", "1 of 2"],
      ["Subagents", "1 of 1"],
      ["MCP servers", "1 of 1"],
    ]);
    expect(labels(under(step(global, "Skills")))).toEqual(["alpha"]);
    expect(step(global, "Skills").help).toContain("Showing 1 of 2: only skills with recorded use.");

    // A project keeps its sessions and memory; only the kinds whose use is recorded are narrowed.
    const project = step(step(root, "Projects"), "app");
    expect(notes(under(project))).toEqual([
      ["Sessions", "3"],
      ["Memory & rules", "1"],
      ["Skills", "1 of 1"],
      ["Subagents", "0 of 1"],
      ["Inherited", "5 of 7"],
    ]);
    // A group with nothing to show stays, closed, with its truthful count.
    expect(step(project, "Subagents").expandable).toBe(false);
    expect(under(step(project, "Subagents"))).toEqual([]);
    expect(step(root, "Projects").note).toBe("1");
  });

  it("keeps the items with no recorded use, and never calls them unused", () => {
    const { index } = lensMachine();
    const root = rootNode(index, null);
    const under = (parent: MapNode) => childrenOf(index, parent, GROUP_LIMIT, "unrecorded");
    const step = (parent: MapNode, label: string) => under(parent).find((child) => child.label === label)!;

    const skills = step(step(root, "Global"), "Skills");
    expect(skills.note).toBe("1 of 2");
    expect(labels(under(skills))).toEqual(["beta"]);
    expect(skills.help).toContain("only skills with no recorded use. Older transcripts carry no marks");
    expect(step(step(step(root, "Projects"), "app"), "Subagents").note).toBe("1 of 1");

    const everyWord = under(root)
      .flatMap((branch) => [branch, ...under(branch)])
      .map((node) => `${node.label} ${node.note} ${node.help}`)
      .join(" ");
    expect(everyWord).not.toMatch(/unused/i);
  });

  it("keeps a plugin for what it provides, so nothing that fits is out of reach", () => {
    const { index } = lensMachine();
    const root = rootNode(index, null);
    const plugins = (lens: "used" | "unrecorded") => childrenOf(index, root, GROUP_LIMIT, lens).find((node) => node.label === "Plugins")!;

    // `kit` has no mark of its own, but a session used the skill it provides.
    expect(plugins("used").note).toBe("2 of 3");
    expect(labels(childrenOf(index, plugins("used"), GROUP_LIMIT, "used"))).toEqual(["demo", "kit"]);
    const kitUsed = childrenOf(index, plugins("used"), GROUP_LIMIT, "used")[1];
    expect(notes(childrenOf(index, kitUsed, GROUP_LIMIT, "used"))).toEqual([["Skills", "1 of 1"]]);

    // With no recorded use: `kit` itself, and `quiet` with everything in it. `demo` and what it provides were used.
    expect(plugins("unrecorded").note).toBe("2 of 3");
    const shown = childrenOf(index, plugins("unrecorded"), GROUP_LIMIT, "unrecorded");
    expect(labels(shown)).toEqual(["kit", "quiet"]);
    const kitSkills = childrenOf(index, shown[0], GROUP_LIMIT, "unrecorded")[0];
    expect([kitSkills.note, kitSkills.expandable]).toEqual(["0 of 1", false]);
    // What a plugin provides of other kinds stays with it.
    expect(notes(childrenOf(index, shown[1], GROUP_LIMIT, "unrecorded"))).toEqual([
      ["Skills", "1 of 1"],
      ["Commands", "1"],
    ]);
  });

  it("counts only what fits behind +N more", () => {
    const { inventory } = lensMachine();
    const extra = Array.from({ length: GROUP_LIMIT + 4 }, (_, i) => entity("skill", `spare-${i}`));
    const index = buildIndex({ ...inventory, entities: [...inventory.entities, ...extra] });
    const root = rootNode(index, null);
    const skills = (lens: "used" | "unrecorded") =>
      childrenOf(index, childrenOf(index, root, GROUP_LIMIT, lens)[0], GROUP_LIMIT, lens).find((node) => node.label === "Skills")!;

    // alpha was used; beta and the spares were not.
    expect(skills("unrecorded").note).toBe(`${GROUP_LIMIT + 5} of ${GROUP_LIMIT + 6}`);
    const drawn = childrenOf(index, skills("unrecorded"), GROUP_LIMIT, "unrecorded");
    expect(drawn).toHaveLength(GROUP_LIMIT + 1);
    expect(drawn[GROUP_LIMIT]).toMatchObject({ type: "more", label: "+5 more" });
    expect(labels(childrenOf(index, skills("used"), GROUP_LIMIT, "used"))).toEqual(["alpha"]);
  });

  it("is carried down the visible tree", () => {
    const { index } = lensMachine();
    const root = rootNode(index, null);
    const open = new Set([root.id, "root/global", "root/global/g:skill"]);
    const drawn = visibleTree(index, root, open, new Map(), "unrecorded");
    const skills = drawn.find((item) => item.node.id === "root/global/g:skill")!;
    expect(skills.childIds).toHaveLength(1);
    const beta = drawn.find((item) => item.node.id === skills.childIds[0])!;
    expect([beta.node.label, beta.position, beta.setSize]).toEqual(["beta", 1, 1]);
    // Without the lens, both skills are there.
    expect(visibleTree(index, root, open, new Map()).find((item) => item.node.id === "root/global/g:skill")!.childIds).toHaveLength(2);
  });

  it("knows whether an item still has a place on the map", () => {
    const { index, userSkill, idleSkill, hush, tidy, weld, kit, quiet } = lensMachine();
    const memory = index.inventory.entities.find((item) => item.kind === "memory")!;
    const fits = (item: Entity) => [passesLens(index, item, "all"), passesLens(index, item, "used"), passesLens(index, item, "unrecorded")];
    expect(fits(userSkill)).toEqual([true, true, false]);
    expect(fits(idleSkill)).toEqual([true, false, true]);
    // Kinds whose use is not recorded are never left out on their own account.
    expect(fits(memory)).toEqual([true, true, true]);
    expect(fits(kit)).toEqual([true, true, true]);
    expect(fits(quiet)).toEqual([true, false, true]);
    expect(fits(weld)).toEqual([true, true, false]);
    expect(fits(hush)).toEqual([true, false, true]);
    // A command goes with its plugin: when the plugin is not drawn, neither is the command.
    expect(fits(tidy)).toEqual([true, false, true]);
  });

  it("tallies what is drawn, out of everything whose use is recorded", () => {
    const { index } = lensMachine();
    expect(usageTally(index, "all")).toEqual({ shown: 12, total: 12 });
    expect(usageTally(index, "used")).toEqual({ shown: 8, total: 12 });
    // `kit` is drawn under both lenses, so the two do not add up to the total.
    expect(usageTally(index, "unrecorded")).toEqual({ shown: 5, total: 12 });
  });

  it("says on an inherited link whether this project's sessions used the item", () => {
    const { index } = lensMachine();
    const inherited = walk(index, rootNode(index, null), "Projects", "app", "Inherited");
    const notesByName = new Map(childrenOf(index, inherited).map((node) => [node.label, node.note]));
    expect(notesByName.get("alpha")).toBe("used here");
    expect(notesByName.get("search")).toBe("used here");
    expect(notesByName.get("demo")).toBe("used here");
    expect(notesByName.get("beta")).toBe("applies here");
    expect(notesByName.get("quiet")).toBe("applies here");

    // A project whose sessions used nothing only says that the items apply.
    const other = entity("project", "site", { scope: "project", project: "c:/work/site", attrs: { sessions: 0 } });
    const wider = buildIndex({ ...index.inventory, entities: [...index.inventory.entities, other] });
    const elsewhere = childrenOf(wider, walk(wider, rootNode(wider, null), "Projects", "site", "Inherited"));
    expect(new Set(elsewhere.map((node) => node.note))).toEqual(new Set(["applies here"]));
  });
});

describe("falling back when the selected node is not drawn", () => {
  it("finds the closest node above it", () => {
    const { index } = lensMachine();
    const root = rootNode(index, null);
    const drawn = visibleTree(index, root, new Set([root.id, "root/global", "root/global/g:skill"]), new Map(), "used");
    expect(nearestShowing(drawn, "root/global/g:skill/e:skill:gone")).toBe("root/global/g:skill");
    expect(nearestShowing(drawn, "root/global/g:agent/e:agent:gone/used-in")).toBe("root/global/g:agent");
    expect(nearestShowing(drawn, "root/plugins/e:plugin:gone")).toBe("root/plugins");
    expect(nearestShowing(drawn, "elsewhere/e:x")).toBeNull();
  });
});
