// Pieces every creation dialog shares: the scope and project a draft is aimed
// at, the write/preview field for its text, and the notes around it.

import { Compass, Eye, Pencil } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { Button } from "../../components/ui/Button";
import { Checkbox, Textarea } from "../../components/ui/Field";
import { Segmented, type SegmentOption } from "../../components/ui/Segmented";
import type { Entity, Scope } from "../../lib/api";
import type { CreateTarget } from "../../lib/kinds";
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
