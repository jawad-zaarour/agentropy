import { useMemo, useState } from "react";
import { ActionButton, Dialog } from "../../components/ui/Dialog";
import type { Change, Entity, Scope } from "../../lib/api";
import { MarkdownView } from "../editors/MarkdownView";
import { buildSkillMarkdown, extractProjects, toSlug } from "./builders";
import { ScopePicker } from "./ScopePicker";

interface SkillModalProps {
  entities: Entity[];
  initialProject?: string | null;
  onOpenCatalog?: () => void;
  onClose: () => void;
  onSubmit: (title: string, subject: string, change: Change) => void;
}

export function SkillModal({ entities, initialProject = null, onOpenCatalog, onClose, onSubmit }: SkillModalProps) {
  const projects = useMemo(() => extractProjects(entities), [entities]);
  const [scope, setScope] = useState<Scope>(initialProject ? "project" : "user");
  const [project, setProject] = useState<string>(initialProject ?? projects[0]?.key ?? "");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [disableAuto, setDisableAuto] = useState(false);
  const [allowedTools, setAllowedTools] = useState("");
  const [pathsText, setPathsText] = useState("");
  const [body, setBody] = useState(
    "# Goal\nDescribe the workflow clearly.\n\n## Steps\n1. Inspect relevant files first.\n2. Apply changes and verify tests pass.",
  );
  const [overwrite, setOverwrite] = useState(false);
  const [tab, setTab] = useState<"write" | "preview">("write");

  const slug = toSlug(name);
  const markdown = useMemo(
    () =>
      buildSkillMarkdown({
        name: name || "new-skill",
        description,
        disableModelInvocation: disableAuto,
        allowedTools,
        paths: pathsText
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        body,
      }),
    [name, description, disableAuto, allowedTools, pathsText, body],
  );

  const canSubmit = slug.length > 0 && (scope === "user" || project !== "");

  function handleSubmit() {
    if (!canSubmit) {
      return;
    }
    onSubmit("Create skill", slug, {
      change: "create-skill",
      scope,
      project: scope === "user" ? null : project,
      slug,
      content: markdown,
      extraFiles: [],
      overwrite,
    });
  }

  return (
    <Dialog title="New Skill" onClose={onClose}>
      <div className="space-y-3 text-xs">
        {onOpenCatalog && (
          <div className="flex flex-wrap items-center justify-between gap-2 border border-line bg-raised px-3 py-2">
            <span className="font-sans text-xs text-dim">
              Want to search community skills on the web or GitHub?
            </span>
            <button
              type="button"
              onClick={onOpenCatalog}
              className="border border-fg bg-bg px-2 py-0.5 text-xs font-semibold text-fg hover:bg-fg hover:text-bg"
            >
              SEARCH &amp; INSTALL SKILLS…
            </button>
          </div>
        )}
        <ScopePicker scope={scope} onScope={setScope} project={project} onProject={setProject} projects={projects} />

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-dim">SKILL NAME *</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. api-review"
              spellCheck={false}
              autoFocus
              className="w-full border border-line bg-raised px-2 py-1 text-sm text-fg"
            />
            <span className="mt-0.5 block text-[11px] text-dim">
              FOLDER SLUG: <strong className="text-fg">{slug || "—"}</strong>
            </span>
          </label>
          <label className="block">
            <span className="mb-1 block text-dim">ALLOWED TOOLS (OPTIONAL)</span>
            <input
              value={allowedTools}
              onChange={(e) => setAllowedTools(e.target.value)}
              placeholder="Read, Grep, Glob, Bash"
              spellCheck={false}
              className="w-full border border-line bg-raised px-2 py-1 text-sm text-fg"
            />
          </label>
        </div>

        <label className="block">
          <span className="mb-1 block text-dim">DESCRIPTION (WHEN CLAUDE SHOULD USE THIS)</span>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe what the skill does and when to trigger it"
            className="w-full border border-line bg-raised px-2 py-1 text-sm text-fg"
          />
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-dim">AUTO-LOAD PATH GLOBS (COMMA SEPARATED)</span>
            <input
              value={pathsText}
              onChange={(e) => setPathsText(e.target.value)}
              placeholder="src/api/**/*.ts, tests/**/*"
              spellCheck={false}
              className="w-full border border-line bg-raised px-2 py-1 text-xs text-fg"
            />
          </label>
          <div className="flex flex-col justify-end gap-1">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={disableAuto}
                onChange={(e) => setDisableAuto(e.target.checked)}
              />
              <span>Manual /slash invocation only (disable auto-trigger)</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
              <span>Overwrite if skill already exists (keeps backup in Trash)</span>
            </label>
          </div>
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className="text-dim">SKILL.MD INSTRUCTIONS</span>
            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => setTab("write")}
                className={`border px-2 py-0.5 ${tab === "write" ? "border-fg bg-fg text-bg font-semibold" : "border-line text-dim"}`}
              >
                EDITOR
              </button>
              <button
                type="button"
                onClick={() => setTab("preview")}
                className={`border px-2 py-0.5 ${tab === "preview" ? "border-fg bg-fg text-bg font-semibold" : "border-line text-dim"}`}
              >
                PREVIEW
              </button>
            </div>
          </div>

          {tab === "write" ? (
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={9}
              spellCheck={false}
              className="w-full border border-line bg-raised p-2 font-mono text-[13px] text-fg"
            />
          ) : (
            <div className="max-h-60 overflow-auto border border-line bg-raised p-3">
              <MarkdownView text={markdown} />
            </div>
          )}
        </div>

        <div className="flex justify-end gap-3 pt-2">
          <ActionButton onClick={onClose}>CANCEL</ActionButton>
          <ActionButton disabled={!canSubmit} onClick={handleSubmit}>
            REVIEW &amp; CREATE SKILL
          </ActionButton>
        </div>
      </div>
    </Dialog>
  );
}
