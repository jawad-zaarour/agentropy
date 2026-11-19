import type { Scope } from "../../lib/api";
import type { ProjectOption } from "./builders";

interface ScopePickerProps {
  scope: Scope;
  onScope: (scope: Scope) => void;
  project: string;
  onProject: (key: string) => void;
  projects: ProjectOption[];
  allowProjectLocal?: boolean;
  labels?: {
    user?: string;
    project?: string;
    projectLocal?: string;
  };
}

/**
 * Reusable scope + project selector explaining clearly whether an item applies
 * to every project (`user`) or only one chosen repository (`project` / `project-local`).
 */
export function ScopePicker({
  scope,
  onScope,
  project,
  onProject,
  projects,
  allowProjectLocal = false,
  labels,
}: ScopePickerProps) {
  const userLabel = labels?.user ?? "ALL PROJECTS (GLOBAL ~/.claude)";
  const projLabel = labels?.project ?? "SPECIFIC PROJECT (.claude)";
  const localLabel = labels?.projectLocal ?? "SPECIFIC PROJECT (LOCAL PRIVATE)";

  const options: { value: Scope; label: string; hint: string }[] = [
    { value: "user", label: userLabel, hint: "Available across every project on this machine." },
    { value: "project", label: projLabel, hint: "Lives inside the project folder (shared via git)." },
  ];
  if (allowProjectLocal) {
    options.push({
      value: "project-local",
      label: localLabel,
      hint: "Applies only to the selected project, stored privately on this machine.",
    });
  }

  const activeHint = options.find((o) => o.value === scope)?.hint;

  return (
    <div className="space-y-2 border border-line bg-raised p-2.5 text-xs">
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Target scope">
        {options.map((opt) => {
          const active = scope === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => {
                onScope(opt.value);
                if (opt.value !== "user" && !project && projects.length > 0) {
                  onProject(projects[0].key);
                }
              }}
              className={`border px-2 py-1 text-left ${
                active ? "border-fg bg-fg font-semibold text-bg" : "border-line bg-bg text-dim hover:text-fg"
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
      {activeHint && <p className="font-sans text-xs text-dim">{activeHint}</p>}

      {scope !== "user" && (
        <label className="block pt-1">
          <span className="mb-1 block text-dim">TARGET PROJECT</span>
          {projects.length === 0 ? (
            <p className="text-danger">No existing projects on disk were found in the last scan.</p>
          ) : (
            <select
              value={project}
              onChange={(e) => onProject(e.target.value)}
              className="w-full border border-line bg-bg px-2 py-1 text-xs text-fg"
            >
              {projects.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.name} — {p.path}
                </option>
              ))}
            </select>
          )}
        </label>
      )}
    </div>
  );
}
