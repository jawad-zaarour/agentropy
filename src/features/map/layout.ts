// Where each visible node is drawn, and the lines between them.
//
// The map is a row of columns. An item (a project, a session, a skill)
// branches out to the right: its children start a new column, the first one on
// the item's own row. A branch or group label ("PROJECTS", "SESSIONS") lists
// its children underneath itself, indented, like a folder. So a step that
// means something ("this session used that skill") moves one column to the
// right, and a plain list stays in its column.
//
// Opening a node never moves the node itself, only what comes after it.

import type { NodeType, VisibleNode } from "./model";

export const NODE_HEIGHT = 44;
export const GAP_X = 40;
export const GAP_Y = 8;
export const PADDING = 16;
/** How far a listed child is set in from its label. */
export const INDENT = 16;

/**
 * Items need room for a name, and under it for their kind, their scope and
 * how many sessions used them. A link also says why it is there ("used
 * here"), so it is wider still. Branch and group labels are short.
 */
const WIDTH: Record<NodeType, number> = {
  root: 288,
  section: 256,
  group: 248,
  more: 248,
  note: 248,
  entity: 288,
  ref: 312,
  ghost: 272,
};

/** How wide a node of this type wants to be. */
export function widthOf(type: NodeType): number {
  return WIDTH[type];
}

/** Whether a node lists its children underneath (true) or branches out to the right (false). */
export function listsBelow(type: NodeType): boolean {
  return type === "section" || type === "group";
}

export interface Placed {
  item: VisibleNode;
  row: number;
  column: number;
  /** How many labels in this column the node is listed under. */
  indent: number;
  x: number;
  y: number;
  /** Nodes in a column end at the same right edge, so the lines to the next column line up. */
  width: number;
}

export interface Wire {
  parentId: string;
  childId: string;
  /** SVG path data from the parent to the child. */
  d: string;
}

export interface Layout {
  placed: Placed[];
  byId: Map<string, Placed>;
  wires: Wire[];
  width: number;
  height: number;
}

/** Lay out nodes given in tree order (parents before children). */
export function layoutTree(nodes: VisibleNode[]): Layout {
  const placed: Placed[] = [];
  const byId = new Map<string, Placed>();
  let lastRow = 0;

  // First pass: which column and row each node is in.
  for (const item of nodes) {
    const parent = item.parentId === null ? undefined : byId.get(item.parentId);
    let row = 0;
    let column = 0;
    let indent = 0;
    if (parent) {
      if (listsBelow(parent.item.node.type)) {
        column = parent.column;
        indent = parent.indent + 1;
        row = lastRow + 1;
      } else {
        column = parent.column + 1;
        // The first child shares its parent's row; the others take the next free row.
        row = item.position === 1 ? parent.row : lastRow + 1;
      }
    }
    lastRow = Math.max(lastRow, row);
    const spot: Placed = { item, row, column, indent, x: 0, y: PADDING + row * (NODE_HEIGHT + GAP_Y), width: 0 };
    placed.push(spot);
    byId.set(item.node.id, spot);
  }

  // A column is as wide as its widest node, counting the indent.
  const widths: number[] = [];
  for (const spot of placed) {
    widths[spot.column] = Math.max(widths[spot.column] ?? 0, widthOf(spot.item.node.type) + spot.indent * INDENT);
  }
  const lefts: number[] = [];
  let edge = PADDING;
  for (const width of widths) {
    lefts.push(edge);
    edge += width + GAP_X;
  }

  // Second pass: positions, then the lines.
  const wires: Wire[] = [];
  for (const spot of placed) {
    spot.x = lefts[spot.column] + spot.indent * INDENT;
    spot.width = widths[spot.column] - spot.indent * INDENT;
    const parent = spot.item.parentId === null ? undefined : byId.get(spot.item.parentId);
    if (!parent) {
      continue;
    }
    const endY = spot.y + NODE_HEIGHT / 2;
    let d: string;
    if (parent.column === spot.column) {
      // Listed under its label: down the left side, then in.
      d = `M${parent.x + INDENT / 2},${parent.y + NODE_HEIGHT}V${endY}H${spot.x}`;
    } else {
      const startX = parent.x + parent.width;
      const startY = parent.y + NODE_HEIGHT / 2;
      d =
        spot.row === parent.row
          ? `M${startX},${startY}H${spot.x}`
          : `M${startX},${startY}H${startX + GAP_X / 2}V${endY}H${spot.x}`;
    }
    wires.push({ parentId: parent.item.node.id, childId: spot.item.node.id, d });
  }

  return {
    placed,
    byId,
    wires,
    width: edge - GAP_X + PADDING,
    height: PADDING * 2 + (lastRow + 1) * NODE_HEIGHT + lastRow * GAP_Y,
  };
}

/**
 * The node reached by going up (-1) or down (1) from `id`: the nearest one in
 * that direction in the same column, or failing that, in any column.
 */
export function stepVertical(layout: Layout, id: string, direction: 1 | -1): string | null {
  const here = layout.byId.get(id);
  if (!here) {
    return null;
  }
  const beyond = layout.placed.filter((spot) => (direction > 0 ? spot.row > here.row : spot.row < here.row));
  const sameColumn = beyond.filter((spot) => spot.column === here.column);
  const pool = sameColumn.length > 0 ? sameColumn : beyond;
  let best: Placed | null = null;
  for (const spot of pool) {
    if (
      best === null ||
      Math.abs(spot.row - here.row) < Math.abs(best.row - here.row) ||
      (spot.row === best.row && Math.abs(spot.column - here.column) < Math.abs(best.column - here.column))
    ) {
      best = spot;
    }
  }
  return best?.item.node.id ?? null;
}
