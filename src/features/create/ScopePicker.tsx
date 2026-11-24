import { FolderGit2, Globe, Laptop } from "lucide-react";
import { Field, Select } from "../../components/ui/Field";
import { Segmented, type SegmentOption } from "../../components/ui/Segmented";
import type { Scope } from "../../lib/api";
import type { ProjectOption } from "./builders";

type PickableScope = "user" | "project" | "project-local";

interface ScopePickerProps {
  scope: Scope;
  onScope: (scope: Scope) => void;
  project: string;
  onProject: (key: string) => void;
  projects: ProjectOption[];
  /** Offer "Local": one project, on this machine only. */
  allowProjectLocal?: boolean;
  /** The file or folder each choice writes to, shown under the choice. */
  paths?: Partial<Record<PickableScope, string>>;
  /** The words before the choices. */
  label?: string;
  /** One row instead of a box, for places where height is short. */
  compact?: boolean;
  /**
   * Why the place cannot be changed, when it cannot: an edit keeps an item
   * where it is. The choice stays readable; the other choices are switched off.
   */
  locked?: string;
  /**
   * Choices that cannot be taken for this item, each with the reason: a hook
   * whose script lives in the project cannot be Global. The choice is shown,
   * switched off, with the reason as its hint.
   */
  unavailable?: Partial<Record<PickableScope, string>>;
}

const HINT: Record<PickableScope, string> = {
  user: "Global: available in every project on this machine.",
  project: "Lives in the project folder, shared with everyone who works on it.",
  "project-local": "Applies to one project and stays on this machine.",
};

const NO_PROJECT = "No project folder was found in the last scan. Run one of your AI tools in a folder first, or choose Global.";

/**
 * Where a new item goes: Global (every project) or one chosen project. The
 * choice is explained in a sentence, with the path it writes to.
 */
export function ScopePicker({
  scope,
  onScope,
  project,
  onProject,
  projects,
  allowProjectLocal = false,
  paths,
  label = "Save to",
  compact = false,
  locked,
  unavailable,
}: ScopePickerProps) {
  const isLocked = locked !== undefined;
  const whyNot = (value: Scope): string | undefined => (value === "user" || value === "project" || value === "project-local" ? unavailable?.[value] : undefined);
  const options: SegmentOption<Scope>[] = (
    [
      { value: "user", label: "Global", icon: Globe, title: HINT.user },
      { value: "project", label: "Project", icon: FolderGit2, title: HINT.project },
      ...(allowProjectLocal ? [{ value: "project-local" as const, label: "Project, local only", icon: Laptop, title: HINT["project-local"] }] : []),
    ] satisfies SegmentOption<Scope>[]
  ).map((option) => {
    if (isLocked && option.value !== scope) {
      return { ...option, disabled: true, title: locked };
    }
    const reason = whyNot(option.value);
    return reason === undefined ? option : { ...option, disabled: true, title: reason };
  });
  const key: PickableScope = scope === "project" || scope === "project-local" ? scope : "user";
  const path = paths?.[key];
  const needsProject = scope !== "user";

  function choose(next: Scope) {
    if (isLocked || whyNot(next) !== undefined) {
      return;
    }
    onScope(next);
    if (next !== "user" && !project && projects.length > 0) {
      onProject(projects[0].key);
    }
  }

  const choices = <Segmented label={isLocked ? "Where it is" : "Where it goes"} value={scope} onChange={choose} options={options} size="sm" />;
  const projectOptions = projects.map((option) => (
    <option key={option.key} value={option.key}>
      {option.name} — {option.path}
    </option>
  ));
  // A locked picker shows the project it is given even when that project's folder is gone from the list.
  const projectKnown = projects.some((option) => option.key === project);
  const lockedProject = isLocked && needsProject && !projectKnown && project !== "" && (
    <option key={project} value={project}>
      {project}
    </option>
  );
  const noProject = needsProject && projects.length === 0 && !isLocked && (
    <p role="alert" className="rounded-md bg-warn-soft px-3 py-2 text-xs text-warn">
      {NO_PROJECT}
    </p>
  );
  const lockedNote = isLocked && <p className="text-xs text-dim">{locked}</p>;
  const showProject = needsProject && (projects.length > 0 || isLocked);

  if (compact) {
    return (
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="shrink-0 text-xs font-medium text-dim">{label}</span>
          {choices}
          {showProject && (
            <Select
              aria-label="Project"
              value={project}
              disabled={isLocked}
              onChange={(event) => onProject(event.target.value)}
              className="h-7 min-w-40 flex-1 text-xs"
            >
              {projectOptions}
              {lockedProject}
            </Select>
          )}
        </div>
        {noProject}
        {path && (
          <p className="truncate text-xs text-dim" title={`${HINT[key]} Writes to ${path}`}>
            Writes to <code className="text-fg">{path}</code>
          </p>
        )}
        {lockedNote}
      </div>
    );
  }

  return (
    <div className="space-y-2.5 rounded-lg border border-line bg-raised/50 p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="text-xs font-medium text-dim">{label}</span>
        {choices}
      </div>
      <p className="text-xs text-dim">
        {HINT[key]}
        {path && (
          <>
            {" "}
            Writes to <code className="text-fg">{path}</code>.
          </>
        )}
      </p>
      {noProject}
      {showProject && (
        <Field label="Project">
          {(id) => (
            <Select id={id} value={project} disabled={isLocked} onChange={(event) => onProject(event.target.value)}>
              {projectOptions}
              {lockedProject}
            </Select>
          )}
        </Field>
      )}
      {lockedNote}
    </div>
  );
}
