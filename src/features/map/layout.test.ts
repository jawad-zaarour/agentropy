import { describe, expect, it } from "vitest";
import { GAP_X, GAP_Y, INDENT, layoutTree, NODE_HEIGHT, PADDING, stepVertical, widthOf } from "./layout";
import type { MapNode, NodeType, VisibleNode } from "./model";

/**
 * Build tree-ordered nodes from an indented sketch: two spaces per level.
 * A name in capitals is a group label; anything else is an item.
 */
function sketch(text: string): VisibleNode[] {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const nodes: VisibleNode[] = [];
  const stack: VisibleNode[] = [];
  for (const line of lines) {
    const depth = (line.length - line.trimStart().length) / 2;
    const id = line.trim();
    const type: NodeType = id === id.toUpperCase() ? "group" : "entity";
    stack.length = depth;
    const parent = stack[depth - 1] ?? null;
    const item: VisibleNode = {
      node: { id, label: id, type } as MapNode,
      depth,
      parentId: parent?.node.id ?? null,
      childIds: [],
      expanded: false,
      position: 1,
      setSize: 1,
    };
    if (parent) {
      parent.childIds.push(id);
      parent.expanded = true;
      item.position = parent.childIds.length;
    }
    stack[depth] = item;
    nodes.push(item);
  }
  for (const item of nodes) {
    const parent = nodes.find((other) => other.node.id === item.parentId);
    item.setSize = parent ? parent.childIds.length : 1;
  }
  return nodes;
}

// A machine with two open projects; "app" has an open session.
const TREE = `
machine
  PROJECTS
    app
      SESSIONS
        s1
          USED
            skill
        s2
      MEMORY
    web
  PLUGINS
`;

const ITEM = widthOf("entity");
const LABEL = widthOf("group");
const PITCH = NODE_HEIGHT + GAP_Y;

describe("layoutTree", () => {
  const layout = layoutTree(sketch(TREE));
  const at = (id: string) => {
    const spot = layout.byId.get(id);
    if (!spot) {
      throw new Error(`no node ${id}`);
    }
    return spot;
  };

  it("lists a label's children under it and branches items out to the right", () => {
    const cells = Object.fromEntries(layout.placed.map((spot) => [spot.item.node.id, [spot.column, spot.row, spot.indent]]));
    expect(cells).toEqual({
      machine: [0, 0, 0],
      // Children of an item start the next column, the first on the item's row.
      PROJECTS: [1, 0, 0],
      // Children of a label are listed below it, set in.
      app: [1, 1, 1],
      SESSIONS: [2, 1, 0],
      s1: [2, 2, 1],
      USED: [3, 2, 0],
      skill: [3, 3, 1],
      s2: [2, 4, 1],
      MEMORY: [2, 5, 0],
      web: [1, 6, 1],
      PLUGINS: [1, 7, 0],
    });
  });

  it("never puts two nodes in one place", () => {
    const places = layout.placed.map((spot) => `${spot.x},${spot.y}`);
    expect(new Set(places).size).toBe(places.length);
  });

  it("sizes each column to its widest node and lines up the right edges", () => {
    const column = ITEM + INDENT;
    expect(at("machine")).toMatchObject({ x: PADDING, y: PADDING, width: ITEM });
    expect(at("PROJECTS")).toMatchObject({ x: PADDING + ITEM + GAP_X, width: column });
    expect(at("app")).toMatchObject({ x: PADDING + ITEM + GAP_X + INDENT, y: PADDING + PITCH, width: ITEM });
    expect(at("SESSIONS").x).toBe(PADDING + ITEM + GAP_X + column + GAP_X);
    for (const [label, child] of [
      ["PROJECTS", "app"],
      ["SESSIONS", "s2"],
      ["USED", "skill"],
    ]) {
      expect(at(label).x + at(label).width).toBe(at(child).x + at(child).width);
    }
    expect(layout.width).toBe(PADDING * 2 + ITEM + 3 * column + 3 * GAP_X);
    expect(layout.height).toBe(PADDING * 2 + 8 * NODE_HEIGHT + 7 * GAP_Y);
  });

  it("keeps a column of labels alone narrow", () => {
    const closed = layoutTree(sketch(["machine", "  PROJECTS", "  PLUGINS"].join("\n")));
    expect(closed.byId.get("PLUGINS")?.width).toBe(LABEL);
    expect(LABEL).toBeLessThan(ITEM);
  });

  it("draws one line into every node but the root", () => {
    expect(layout.wires.map((wire) => wire.childId).sort()).toEqual(
      layout.placed
        .slice(1)
        .map((spot) => spot.item.node.id)
        .sort(),
    );
    const mid = NODE_HEIGHT / 2;
    const wire = (child: string) => layout.wires.find((entry) => entry.childId === child)?.d;
    // To the next column on the same row: straight across.
    expect(wire("PROJECTS")).toBe(`M${PADDING + ITEM},${PADDING + mid}H${at("PROJECTS").x}`);
    // To the next column on a lower row: out, down the trunk, in.
    expect(wire("PLUGINS")).toBe(
      `M${PADDING + ITEM},${PADDING + mid}H${PADDING + ITEM + GAP_X / 2}V${at("PLUGINS").y + mid}H${at("PLUGINS").x}`,
    );
    // Listed under a label: down the label's left side, then in.
    expect(wire("web")).toBe(
      `M${at("PROJECTS").x + INDENT / 2},${at("PROJECTS").y + NODE_HEIGHT}V${at("web").y + mid}H${at("web").x}`,
    );
  });

  it("opening a branch does not move the node that was opened", () => {
    const before = layoutTree(sketch(["machine", "  PROJECTS", "    app", "    web", "  PLUGINS"].join("\n")));
    expect(before.byId.get("app")).toMatchObject({ column: 1, row: 1 });
    expect(at("app")).toMatchObject({ column: 1, row: 1 });
    // What comes after it moves down.
    expect(before.byId.get("web")?.row).toBe(2);
    expect(at("web").row).toBe(6);
  });

  it("moves up and down within a column first", () => {
    expect(stepVertical(layout, "PROJECTS", 1)).toBe("app");
    expect(stepVertical(layout, "app", 1)).toBe("web");
    expect(stepVertical(layout, "web", 1)).toBe("PLUGINS");
    expect(stepVertical(layout, "PLUGINS", -1)).toBe("web");
    expect(stepVertical(layout, "SESSIONS", 1)).toBe("s1");
    expect(stepVertical(layout, "s1", 1)).toBe("s2");
    expect(stepVertical(layout, "s2", 1)).toBe("MEMORY");
    expect(stepVertical(layout, "MEMORY", -1)).toBe("s2");
  });

  it("falls back to the nearest row when the column ends", () => {
    // Nothing below "skill" in its column: the next row down holds s2.
    expect(stepVertical(layout, "skill", 1)).toBe("s2");
    // Nothing above SESSIONS in its column: the row above holds PROJECTS and the machine.
    expect(stepVertical(layout, "SESSIONS", -1)).toBe("PROJECTS");
    expect(stepVertical(layout, "machine", -1)).toBeNull();
    expect(stepVertical(layout, "PLUGINS", 1)).toBeNull();
    expect(stepVertical(layout, "nowhere", 1)).toBeNull();
  });
});
