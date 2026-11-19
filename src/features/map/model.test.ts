import { describe, expect, it } from "vitest";
import type { Entity, Inventory, Kind } from "../../lib/api";
import { sampleInventory } from "../../lib/sample";
import {
  buildIndex,
  childrenOf,
  findJumpTarget,
  GROUP_LIMIT,
  initialExpanded,
  type MapIndex,
  type MapNode,
  nextLimit,
  pathTo,
  rootNode,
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
        capabilities: { kinds: [] },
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
    expect(root.label).toBe("THIS MACHINE");
    expect(root.note).toBe("CLAUDE CODE");
    expect(labels(childrenOf(index, root))).toEqual(["EVERY PROJECT", "PLUGINS", "PROJECTS", "NOT PLACED"]);
  });

  it("lists user items once, under EVERY PROJECT", () => {
    const { index } = machine();
    const section = walk(index, rootNode(index, null), "EVERY PROJECT");
    expect(labels(childrenOf(index, section))).toEqual(["SKILLS", "AGENTS", "MCP SERVERS"]);
    // The plugin's skill is not repeated here: it is listed under its plugin.
    expect(labels(childrenOf(index, walk(index, section, "SKILLS")))).toEqual(["alpha"]);
  });

  it("puts what a plugin provides under the plugin", () => {
    const { index } = machine();
    const plugin = walk(index, rootNode(index, null), "PLUGINS", "demo");
    expect(plugin.type).toBe("entity");
    expect(labels(childrenOf(index, plugin))).toEqual(["SKILLS", "USED IN SESSIONS"]);
    expect(labels(childrenOf(index, walk(index, plugin, "SKILLS")))).toEqual(["paint"]);
  });

  it("groups a project's own items and expands inherited global & plugin items", () => {
    const { index } = machine();
    const project = walk(index, rootNode(index, null), "PROJECTS", "app");
    expect(project.note).toBe("2 SESSIONS");
    const children = childrenOf(index, project);
    expect(labels(children)).toEqual(["SESSIONS", "MEMORY", "SKILLS", "INHERITED (GLOBAL & PLUGINS)"]);
    expect(children[children.length - 1].type).toBe("group");
    const inherited = childrenOf(index, children[children.length - 1]);
    expect(inherited.every((n) => n.type === "ref")).toBe(true);
    // Newest session first.
    expect(labels(childrenOf(index, children[0]))).toEqual(["Second talk", "First talk"]);
  });

  it("shows what a session used, as links to the items", () => {
    const { index, userSkill, pluginSkill } = machine();
    const session = walk(index, rootNode(index, null), "PROJECTS", "app", "SESSIONS", "Second talk");
    expect(labels(childrenOf(index, session))).toEqual(["SKILLS USED", "MCP SERVERS USED", "SUBAGENTS USED", "PLUGINS USED"]);

    const skills = childrenOf(index, walk(index, session, "SKILLS USED"));
    // Most used first; the two names of "paint" are one entry with both counts.
    expect(skills.map((node) => [node.label, node.type, node.note])).toEqual([
      ["pdf", "ghost", "NOT A LOCAL ITEM"],
      ["alpha", "ref", "×5"],
      ["paint", "ref", "×4"],
      ["delta", "ref", "×1"],
    ]);
    expect(skills[1].entityId).toBe(userSkill.id);
    expect(skills[2].entityId).toBe(pluginSkill.id);

    const agents = childrenOf(index, walk(index, session, "SUBAGENTS USED"));
    expect(agents.map((node) => [node.label, node.type, node.note])).toEqual([
      ["Explore", "ghost", "BUILT IN"],
      ["reviewer", "ref", "×1"],
    ]);
  });

  it("lets a link be followed the other way", () => {
    const { index, plugin, project } = machine();
    const session = walk(index, rootNode(index, null), "PROJECTS", "app", "SESSIONS", "Second talk");
    const alpha = walk(index, session, "SKILLS USED", "alpha");
    expect(labels(childrenOf(index, alpha))).toEqual(["USED IN SESSIONS"]);
    const sessions = childrenOf(index, walk(index, alpha, "USED IN SESSIONS"));
    expect(sessions.map((node) => [node.label, node.type, node.note])).toEqual([
      ["Second talk", "ref", "×5"],
      ["First talk", "ref", "×2"],
    ]);
    // A linked session also says which project it belongs to.
    const linked = childrenOf(index, sessions[1]);
    expect(linked.map((node) => [node.label, node.note])).toEqual([
      ["SKILLS USED", "1"],
      ["app", "IT LIVES HERE"],
    ]);
    expect(linked[1].entityId).toBe(project.id);

    // A plugin's skill points back at its plugin.
    const paint = childrenOf(index, walk(index, session, "SKILLS USED", "paint"));
    expect(paint.map((node) => [node.label, node.note])).toEqual([
      ["USED IN SESSIONS", "1"],
      ["demo", "PROVIDES THIS"],
    ]);
    expect(paint[1].entityId).toBe(plugin.id);
  });

  it("keeps items it cannot place, instead of dropping them", () => {
    const { index } = machine();
    const other = walk(index, rootNode(index, null), "NOT PLACED");
    expect(other.note).toBe("1 ITEM");
    expect(labels(childrenOf(index, walk(index, other, "SESSIONS")))).toEqual(["stray"]);
  });

  it("can be centred on one item", () => {
    const { index, projectSkill } = machine();
    const root = rootNode(index, projectSkill.id);
    expect(root.type).toBe("root");
    expect(root.label).toBe("delta");
    expect(root.entityId).toBe(projectSkill.id);
    expect(childrenOf(index, root).map((node) => [node.label, node.note])).toEqual([
      ["USED IN SESSIONS", "1"],
      ["app", "IT LIVES HERE"],
    ]);
    // An id that no longer exists falls back to the whole machine.
    expect(rootNode(index, "skill:gone").label).toBe("THIS MACHINE");
  });
});

describe("what is showing", () => {
  it("opens only the branches that were asked for", () => {
    const { index } = machine();
    const root = rootNode(index, null);
    const closed = visibleTree(index, root, new Set(), new Map());
    expect(closed.map((item) => item.node.label)).toEqual(["THIS MACHINE"]);

    const first = visibleTree(index, root, initialExpanded(root), new Map());
    expect(first.map((item) => [item.depth, item.node.label])).toEqual([
      [0, "THIS MACHINE"],
      [1, "EVERY PROJECT"],
      [1, "PLUGINS"],
      [1, "PROJECTS"],
      [2, "app"],
      [1, "NOT PLACED"],
    ]);
    const projects = first[3];
    expect(projects.expanded).toBe(true);
    expect(projects.childIds).toEqual([first[4].node.id]);
    expect([projects.position, projects.setSize]).toEqual([3, 4]);
    expect(first[4].parentId).toBe(projects.node.id);
    expect(pathTo(first, first[4].node.id).map((item) => item.node.label)).toEqual(["THIS MACHINE", "PROJECTS", "app"]);
  });

  it("draws a long group in steps", () => {
    const { inventory } = machine();
    const many = Array.from({ length: GROUP_LIMIT + 30 }, (_, i) => entity("command", `cmd-${i}`));
    const index = buildIndex({ ...inventory, entities: [...inventory.entities, ...many] });
    const group = walk(index, rootNode(index, null), "EVERY PROJECT", "COMMANDS");
    expect(group.note).toBe(String(GROUP_LIMIT + 30));

    const first = childrenOf(index, group);
    expect(first).toHaveLength(GROUP_LIMIT + 1);
    expect(first[GROUP_LIMIT]).toMatchObject({ type: "more", label: "+30 MORE" });

    const second = childrenOf(index, group, nextLimit(undefined));
    expect(second[second.length - 1]).toMatchObject({ type: "more", label: "+6 MORE" });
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
});
