// What any screen can ask the app to do: open a creation dialog, start a
// delete, move to another screen. Screens receive this through context, so a
// map node and a table row offer the same actions without a chain of props.

import { createContext, useContext } from "react";
import type { Notice } from "../components/ui/Toast";
import type { CatalogKind, Change, Entity } from "../lib/api";
import type { CreateKind, CreateTarget } from "../lib/kinds";
import type { Tool } from "../lib/tools";
import type { View } from "./routes";

export interface Workbench {
  /** True while the app may change things. It is off at every start. */
  editing: boolean;
  /** The tools installed on this machine. */
  tools: Tool[];
  /** The tool the lists are narrowed to, or null when they show every tool. */
  tool: Tool | null;
  navigate: (view: View) => void;
  /** Open the dialog that creates an item of this kind, aimed at a target when one is given. */
  create: (kind: CreateKind, target?: CreateTarget) => void;
  /** Open the community catalog, to install into a target and for a tool when they are given. */
  discover: (kind: CatalogKind, target?: CreateTarget, toolId?: string) => void;
  editMcp: (entity: Entity) => void;
  /** Open the dialog that changes a hook where it is. */
  editHook: (entity: Entity) => void;
  copy: (entity: Entity) => void;
  /**
   * Start removing an item. Shows the plan first. For a project, `toolId`
   * names the tool whose records to remove; without it, every tool's.
   */
  remove: (entity: Entity, toolId?: string) => void;
  /** Start removing several items with one plan and one trash entry. */
  removeMany: (entities: Entity[]) => void;
  /** Show an item's file or folder in the system file manager. */
  reveal: (entityId: string) => void;
  /** Open a terminal that resumes a session in its own tool. */
  resume: (entity: Entity) => void;
  showInMap: (entity: Entity) => void;
  showInList: (entity: Entity) => void;
  /** Preview a change as a plan, then apply it once the user agrees. */
  submitChange: (title: string, subject: string, change: Change) => void;
  saveMarkdown: (entity: Entity, newText: string, expectedHash: string) => Promise<void>;
  notify: (notice: Notice) => void;
}

export const WorkbenchContext = createContext<Workbench | null>(null);

export function useWorkbench(): Workbench {
  const bench = useContext(WorkbenchContext);
  if (!bench) {
    throw new Error("useWorkbench must be used inside the app");
  }
  return bench;
}
