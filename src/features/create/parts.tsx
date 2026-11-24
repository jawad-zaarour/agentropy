// Pieces every creation dialog shares: the scope and project a draft is aimed
// at, the write/preview field for its text, and the notes around it.

import { Compass, Eye, Pencil } from "lucide-react";
import { type ReactNode, useId, useMemo, useState } from "react";
import { useWorkbench } from "../../app/workbench";
import { Button } from "../../components/ui/Button";
import { Checkbox, Textarea } from "../../components/ui/Field";
import { Segmented, type SegmentOption } from "../../components/ui/Segmented";
import { toolIcon } from "../../components/ui/ToolIcon";
import type { Entity, Kind, Scope } from "../../lib/api";
import type { CreateTarget } from "../../lib/kinds";
import { placeFor, scopeProblem, type Tool, toolsThatTake, toolWord } from "../../lib/tools";
import { Markdown } from "../editors/Markdown";
import type { ProjectOption } from "./builders";

export type SubmitChange = (title: string, subject: string, change: import("../../lib/api").Change) => void;

/** The scope and project a creation dialog is aimed at, starting from where it was opened. */
export function useTarget(initial: CreateTarget | undefined, projects: ProjectOption[]) {
  const [scope, setScope] = useState<Scope>(initial?.scope ?? "user");
  const [project, setProject] = useState<string>(initial?.project ?? projects[0]?.key ?? "");
  const target: CreateTarget = { scope, project: scope === "user" ? null : project };
  /** False while a project scope has no project chosen. */
  const valid = scope === "user" || project !== "";
  return { scope, setScope, project, setProject, target, valid };
}

/** The tool a new item is for, and the tools it could be for. */
export interface ToolChoice {
  /** The chosen tool. Null only before the first scan has said which tools there are. */
  tool: Tool | null;
  /** Its id, as a change names it. */
  toolId: string;
  /** True when the item is for Claude Code, which has fields the other tools do not. */
  isClaude: boolean;
  /** The tool as a sentence names it. */
  word: string;
  /** The installed tools that can take an item of this kind. */
  able: Tool[];
  setToolId: (toolId: string) => void;
}

/**
 * Which tool a new item of a kind is for. It starts as the tool the lists
 * are narrowed to, when that one can take the kind, and otherwise as the
 * first that can.
 */
export function useToolChoice(kind: Kind): ToolChoice {
  const { tools, tool: current } = useWorkbench();
  const able = useMemo(() => toolsThatTake(tools, kind), [tools, kind]);
  const [chosen, setToolId] = useState<string>(current?.id ?? "");
  const tool = able.find((item) => item.id === chosen) ?? able[0] ?? null;
  const toolId = tool?.id ?? "claude";
  return { tool, toolId, isClaude: toolId === "claude", word: toolWord(tool), able, setToolId };
}

/** The places a tool does not have for a kind of item, each with the reason, as the scope picker takes them. */
export function placesNotOffered(tool: Tool | null, kind: Kind): Partial<Record<"user" | "project" | "project-local", string>> {
  const out: Partial<Record<"user" | "project" | "project-local", string>> = {};
  for (const scope of ["user", "project", "project-local"] as const) {
    const reason = scopeProblem(tool, kind, scope);
    if (reason !== null) {
      out[scope] = reason;
    }
  }
  return out;
}

/**
 * A tool choice that keeps the place valid: choosing a tool that does not
 * have the place the draft is aimed at moves the draft to Global.
 */
export function withPlace(choice: ToolChoice, kind: Kind, scope: Scope, setScope: (scope: Scope) => void): ToolChoice {
  return {
    ...choice,
    setToolId: (toolId) => {
      choice.setToolId(toolId);
      const next = choice.able.find((tool) => tool.id === toolId) ?? null;
      if (scopeProblem(next, kind, scope) !== null) {
        setScope(scopeProblem(next, kind, "user") === null ? "user" : "project");
      }
    },
  };
}

/**
 * The path each choice of place writes to, for a tool other than Claude Code:
 * the tool says where it keeps a new item of this kind. Undefined when it
 * says nothing, so the picker shows no path it cannot vouch for.
 */
export function placesOf(tool: Tool | null, kind: Kind, slug = ""): Partial<Record<"user" | "project", string>> | undefined {
  const user = placeFor(tool, kind, "user", slug);
  const project = placeFor(tool, kind, "project", slug);
  if (user === undefined && project === undefined) {
    return undefined;
  }
  return { ...(user === undefined ? {} : { user }), ...(project === undefined ? {} : { project }) };
}

/** The tools an item can be made for or copied to. Not shown when there is no choice to make. */
export function ToolPicker({ choice, label = "For" }: { choice: Pick<ToolChoice, "able" | "toolId" | "setToolId">; label?: string }) {
  if (choice.able.length < 2) {
    return null;
  }
  const options: SegmentOption<string>[] = choice.able.map((tool) => ({ value: tool.id, label: tool.name, icon: toolIcon(tool.id) }));
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <span className="text-xs font-medium text-dim">{label}</span>
      <Segmented label="Which tool it is for" value={choice.toolId} onChange={choice.setToolId} options={options} size="sm" />
    </div>
  );
}

type DraftTab = "write" | "preview";

const DRAFT_TABS: SegmentOption<DraftTab>[] = [
  { value: "write", label: "Write", icon: Pencil },
  { value: "preview", label: "Preview", icon: Eye },
];

interface MarkdownDraftProps {
  label: string;
  /** The text being edited. */
  value: string;
  onChange: (value: string) => void;
  /** The whole file as it will be written, frontmatter included, for the preview. */
  preview: string;
  rows?: number;
  /** Shown beside the label, for example a line count. */
  note?: ReactNode;
}

/** A Markdown body with a Write tab and a Preview tab of the finished file. */
export function MarkdownDraft({ label, value, onChange, preview, rows = 9, note }: MarkdownDraftProps) {
  const [tab, setTab] = useState<DraftTab>("write");
  const id = useId();
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="text-xs font-medium text-dim">
          {label}
          {note && <span className="font-normal"> · {note}</span>}
        </label>
        <Segmented label={`${label}: write or preview`} value={tab} onChange={setTab} options={DRAFT_TABS} size="sm" />
      </div>
      {tab === "write" ? (
        <Textarea id={id} value={value} onChange={(event) => onChange(event.target.value)} rows={rows} />
      ) : (
        <div className="max-h-72 overflow-auto rounded-md border border-line bg-raised/40 p-3">
          <Markdown text={preview} />
        </div>
      )}
    </div>
  );
}

/** A line that offers the community catalog as the other way to get this kind of item. */
export function CatalogHint({ what, onOpen }: { what: string; onOpen: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-accent-soft/60 px-3 py-2">
      <p className="text-xs">Looking for a ready-made {what}? The community catalog has hundreds.</p>
      <Button size="sm" icon={Compass} onClick={onOpen}>
        Browse the catalog
      </Button>
    </div>
  );
}

interface ReplaceNoticeProps {
  /** The item that is already there, or null when the place is free. */
  existing: Entity | null;
  what: string;
  confirmed: boolean;
  onConfirm: (confirmed: boolean) => void;
}

/** Shown when the name is taken at the target: creating would replace it, and that has to be chosen. */
export function ReplaceNotice({ existing, what, confirmed, onConfirm }: ReplaceNoticeProps) {
  if (!existing) {
    return null;
  }
  return (
    <div className="space-y-2 rounded-lg bg-warn-soft px-3 py-2.5">
      <p className="text-xs text-warn">
        A {what} named <strong>{existing.name}</strong> already exists there: <span className="break-all">{existing.source.path}</span>
      </p>
      <Checkbox checked={confirmed} onChange={onConfirm}>
        <span className="text-xs">Replace it. The current one is kept in the trash for 30 days.</span>
      </Checkbox>
    </div>
  );
}

/** Optional fields, folded away so the dialog opens with only what is needed. */
export function MoreOptions({ children, summary = "More options" }: { children: ReactNode; summary?: string }) {
  return (
    <details className="group rounded-lg border border-line">
      <summary className="cursor-pointer list-none px-3 py-2 text-xs font-medium text-dim select-none hover:text-fg">
        <span className="inline-block w-3 transition-transform duration-150 group-open:rotate-90">›</span> {summary}
      </summary>
      <div className="space-y-3 border-t border-line p-3">{children}</div>
    </details>
  );
}

/** The two buttons every creation dialog ends with. */
export function DialogActions({ onCancel, onSubmit, disabled, children }: { onCancel: () => void; onSubmit: () => void; disabled: boolean; children: ReactNode }) {
  return (
    <>
      <Button onClick={onCancel}>Cancel</Button>
      <Button variant="primary" disabled={disabled} onClick={onSubmit}>
        {children}
      </Button>
    </>
  );
}
