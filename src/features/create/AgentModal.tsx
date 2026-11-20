import { useMemo, useState } from "react";
import { ActionButton, Dialog } from "../../components/ui/Dialog";
import type { Change, Entity, Scope } from "../../lib/api";
import { MarkdownView } from "../editors/MarkdownView";
import { buildAgentMarkdown, extractProjects, toSlug } from "./builders";
import { ScopePicker } from "./ScopePicker";

interface AgentModalProps {
  entities: Entity[];
  initialProject?: string | null;
  onOpenCatalog?: () => void;
  onClose: () => void;
  onSubmit: (title: string, subject: string, change: Change) => void;
}

export function AgentModal({ entities, initialProject = null, onOpenCatalog, onClose, onSubmit }: AgentModalProps) {
  const projects = useMemo(() => extractProjects(entities), [entities]);
  const [scope, setScope] = useState<Scope>(initialProject ? "project" : "user");
  const [project, setProject] = useState<string>(initialProject ?? projects[0]?.key ?? "");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [model, setModel] = useState("inherit");
  const [tools, setTools] = useState("Read, Grep, Glob");
  const [disallowedTools, setDisallowedTools] = useState("");
  const [permissionMode, setPermissionMode] = useState("default");
  const [maxTurns, setMaxTurns] = useState("");
  const [skills, setSkills] = useState("");
  const [body, setBody] = useState(
    "You are a focused specialist subagent.\n\n- Inspect only the files relevant to your task.\n- Return concise, evidence-backed findings.",
  );
  const [overwrite, setOverwrite] = useState(false);
  const [tab, setTab] = useState<"write" | "preview">("write");

  const slug = toSlug(name);
  const markdown = useMemo(
    () =>
      buildAgentMarkdown({
        name: name || "new-agent",
        description,
        model,
        tools,
        disallowedTools,
        permissionMode,
        maxTurns,
        skills,
        body,
      }),
    [name, description, model, tools, disallowedTools, permissionMode, maxTurns, skills, body],
  );

  const canSubmit = slug.length > 0 && (scope === "user" || project !== "");

  function handleSubmit() {
    if (!canSubmit) {
      return;
    }
    onSubmit("Create subagent", slug, {
      change: "create-agent",
      scope,
      project: scope === "user" ? null : project,
      slug,
      content: markdown,
      overwrite,
    });
  }

  return (
    <Dialog title="New Subagent" onClose={onClose}>
      <div className="space-y-3 text-xs">
        {onOpenCatalog && (
          <div className="flex flex-wrap items-center justify-between gap-2 border border-line bg-raised px-3 py-2">
            <span className="font-sans text-xs text-dim">
              Want to search community subagents on the web or GitHub?
            </span>
            <button
              type="button"
              onClick={onOpenCatalog}
              className="border border-fg bg-bg px-2 py-0.5 text-xs font-semibold text-fg hover:bg-fg hover:text-bg"
            >
              SEARCH &amp; INSTALL AGENTS…
            </button>
          </div>
        )}
        <ScopePicker
          scope={scope}
          onScope={setScope}
          project={project}
          onProject={setProject}
          projects={projects}
          labels={{
            user: "ALL PROJECTS (GLOBAL ~/.claude/agents)",
            project: "SPECIFIC PROJECT (.claude/agents)",
          }}
        />

        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block sm:col-span-2">
            <span className="mb-1 block text-dim">SUBAGENT NAME *</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. security-auditor"
              spellCheck={false}
              autoFocus
              className="w-full border border-line bg-raised px-2 py-1 text-sm text-fg"
            />
            <span className="mt-0.5 block text-[11px] text-dim">
              FILE: <strong className="text-fg">{slug ? `${slug}.md` : "—"}</strong>
            </span>
          </label>

          <label className="block">
            <span className="mb-1 block text-dim">MODEL</span>
            <select
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="w-full border border-line bg-raised px-2 py-1.5 text-xs text-fg"
            >
              <option value="inherit">inherit (default)</option>
              <option value="sonnet">sonnet</option>
              <option value="opus">opus</option>
              <option value="haiku">haiku</option>
            </select>
          </label>
        </div>

        <label className="block">
          <span className="mb-1 block text-dim">DESCRIPTION (WHEN TO DELEGATE TO THIS AGENT)</span>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Reviews diffs for security, permissions, and contract issues"
            className="w-full border border-line bg-raised px-2 py-1 text-sm text-fg"
          />
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-dim">ALLOWED TOOLS</span>
            <input
              value={tools}
              onChange={(e) => setTools(e.target.value)}
              placeholder="Read, Grep, Glob, Bash"
              spellCheck={false}
              className="w-full border border-line bg-raised px-2 py-1 text-xs text-fg"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-dim">DISALLOWED TOOLS (OPTIONAL)</span>
            <input
              value={disallowedTools}
              onChange={(e) => setDisallowedTools(e.target.value)}
              placeholder="Write, Edit"
              spellCheck={false}
              className="w-full border border-line bg-raised px-2 py-1 text-xs text-fg"
            />
          </label>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block">
            <span className="mb-1 block text-dim">PERMISSION MODE</span>
            <select
              value={permissionMode}
              onChange={(e) => setPermissionMode(e.target.value)}
              className="w-full border border-line bg-raised px-2 py-1 text-xs text-fg"
            >
              <option value="default">default</option>
              <option value="acceptEdits">acceptEdits</option>
              <option value="plan">plan</option>
              <option value="dontAsk">dontAsk</option>
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-dim">MAX TURNS (OPTIONAL)</span>
            <input
              value={maxTurns}
              onChange={(e) => setMaxTurns(e.target.value)}
              placeholder="15"
              inputMode="numeric"
              className="w-full border border-line bg-raised px-2 py-1 text-xs text-fg"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-dim">PRELOAD SKILLS (OPTIONAL)</span>
            <input
              value={skills}
              onChange={(e) => setSkills(e.target.value)}
              placeholder="api-conventions"
              spellCheck={false}
              className="w-full border border-line bg-raised px-2 py-1 text-xs text-fg"
            />
          </label>
        </div>

        <label className="flex cursor-pointer items-center gap-2">
          <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
          <span>Overwrite if agent file already exists (keeps backup in Trash)</span>
        </label>

        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className="text-dim">SYSTEM PROMPT BODY</span>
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
              rows={8}
              spellCheck={false}
              className="w-full border border-line bg-raised p-2 font-mono text-[13px] text-fg"
            />
          ) : (
            <div className="max-h-56 overflow-auto border border-line bg-raised p-3">
              <MarkdownView text={markdown} />
            </div>
          )}
        </div>

        <div className="flex justify-end gap-3 pt-2">
          <ActionButton onClick={onClose}>CANCEL</ActionButton>
          <ActionButton disabled={!canSubmit} onClick={handleSubmit}>
            REVIEW &amp; CREATE AGENT
          </ActionButton>
        </div>
      </div>
    </Dialog>
  );
}
