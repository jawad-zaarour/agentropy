import { useState } from "react";
import { ActionButton } from "../../components/ui/Dialog";
import { Panel } from "../../components/ui/Panel";
import { ScopeTag, Tag } from "../../components/ui/Tag";
import {
  type Change,
  diffSkills,
  type DuplicateSkillGroup,
  errorText,
  revealInExplorer,
  type SkillDiff,
} from "../../lib/api";
import { formatBytes, formatCount } from "../../lib/format";
import { MarkdownView } from "../editors/MarkdownView";

interface DuplicatesViewProps {
  groups: DuplicateSkillGroup[];
  loading: boolean;
  onRefresh: () => void;
  onPromote: (title: string, subject: string, change: Change) => void;
}

export function DuplicatesView({ groups, loading, onRefresh, onPromote }: DuplicatesViewProps) {
  const [selectedByGroup, setSelectedByGroup] = useState<Map<string, Set<string>>>(() => new Map());
  const [previewOpen, setPreviewOpen] = useState<Set<string>>(() => new Set());
  const [diffByGroup, setDiffByGroup] = useState<Map<string, SkillDiff>>(() => new Map());
  const [diffError, setDiffError] = useState<string | null>(null);

  const exactGroups = groups.filter((g) => g.kind === "exact");
  const conflictGroups = groups.filter((g) => g.kind === "name-conflict");
  const totalWasted = exactGroups.reduce((sum, g) => sum + g.wastedBytes, 0);

  function selectedMembers(group: DuplicateSkillGroup): Set<string> {
    const existing = selectedByGroup.get(group.id);
    if (existing) {
      return existing;
    }
    return new Set(
      group.members.filter((m) => m.scope !== "user").map((m) => m.entityId),
    );
  }

  function toggleMember(group: DuplicateSkillGroup, entityId: string) {
    const next = new Set(selectedMembers(group));
    if (next.has(entityId)) {
      next.delete(entityId);
    } else {
      next.add(entityId);
    }
    setSelectedByGroup((prev) => new Map(prev).set(group.id, next));
  }

  function togglePreview(groupId: string) {
    setPreviewOpen((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) {
        next.delete(groupId);
      } else {
        next.add(groupId);
      }
      return next;
    });
  }

  async function inspectDiff(group: DuplicateSkillGroup) {
    if (group.members.length < 2) {
      return;
    }
    setDiffError(null);
    try {
      const diff = await diffSkills(group.members[0].entityId, group.members[1].entityId);
      setDiffByGroup((prev) => new Map(prev).set(group.id, diff));
    } catch (error) {
      setDiffError(errorText(error));
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3">
      <Panel
        title="Duplicate Skills Across Projects"
        aside={
          <button
            type="button"
            onClick={onRefresh}
            className="border border-line px-2 py-0.5 text-xs text-fg hover:bg-raised"
          >
            REFRESH
          </button>
        }
      >
        <div className="border-b border-line p-3 text-sm">
          <p className="font-sans text-dim">
            When the exact same skill exists in multiple projects, promote one copy to{" "}
            <strong className="font-mono text-fg">~/.claude/skills/</strong> (Global — applies to all projects) and
            move the redundant project copies to Trash (30-day restore).
          </p>
          <p className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-xs">
            <span>
              EXACT DUPLICATE GROUPS:{" "}
              <strong className="text-accent">{formatCount(exactGroups.length)}</strong>
            </span>
            <span>
              SAME-NAME VARIANTS:{" "}
              <strong className="text-fg">{formatCount(conflictGroups.length)}</strong>
            </span>
            <span>
              RECLAIMABLE SPACE: <strong className="text-fg">{formatBytes(totalWasted)}</strong>
            </span>
          </p>
        </div>

        {loading && (
          <p role="status" className="p-3 text-sm text-dim">
            [..] ANALYSING SKILL FOLDERS
          </p>
        )}

        {diffError && (
          <p role="alert" className="border-b border-line p-3 text-xs text-danger">
            [ERR] {diffError}
          </p>
        )}

        {!loading && groups.length === 0 && (
          <p className="p-3 text-dim">
            [OK] NO DUPLICATED OR CONFLICTING SKILLS WERE FOUND ACROSS YOUR PROJECTS.
          </p>
        )}

        {exactGroups.length > 0 && (
          <section aria-label="Exact duplicates" className="divide-y divide-line">
            {exactGroups.map((group) => {
              const chosen = selectedMembers(group);
              const projectMembers = group.members.filter((m) => m.scope !== "user");
              const chosenIds = [...chosen].filter((id) => projectMembers.some((m) => m.entityId === id));
              const showPreview = previewOpen.has(group.id);
              const source = group.members[0];

              return (
                <div key={group.id} className="space-y-3 p-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <h3 className="flex flex-wrap items-center gap-2 text-base font-semibold">
                        <span>{group.skillName}</span>
                        <Tag tone="accent">EXACT DUPLICATE ×{group.members.length}</Tag>
                        {group.hasGlobal ? (
                          <Tag tone="fg">GLOBAL COPY EXISTS</Tag>
                        ) : (
                          <Tag tone="cyan">NOT GLOBAL YET</Tag>
                        )}
                      </h3>
                      <p className="mt-0.5 text-xs text-dim">
                        SLUG: {group.slug} · RECLAIMABLE: {formatBytes(group.wastedBytes)}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => togglePreview(group.id)}
                        className="border border-line px-2 py-1 text-xs hover:bg-raised"
                      >
                        {showPreview ? "HIDE SKILL.MD" : "PREVIEW SKILL.MD"}
                      </button>
                      <ActionButton
                        disabled={chosenIds.length === 0}
                        onClick={() =>
                          onPromote("Promote skill & clean duplicates", group.skillName, {
                            change: "promote-skill",
                            sourceEntityId: source.entityId,
                            duplicateEntityIds: chosenIds,
                            overwriteGlobal: false,
                          })
                        }
                      >
                        {group.hasGlobal
                          ? `REMOVE ${chosenIds.length} PROJECT DUPLICATE(S)…`
                          : `MAKE GLOBAL & REMOVE ${chosenIds.length} DUPLICATE(S)…`}
                      </ActionButton>
                    </div>
                  </div>

                  <ul className="space-y-1 border border-line bg-raised p-2 text-xs">
                    {group.members.map((member) => {
                      const isGlobal = member.scope === "user";
                      const checked = !isGlobal && chosen.has(member.entityId);
                      return (
                        <li key={member.entityId} className="flex flex-wrap items-center gap-2">
                          {isGlobal ? (
                            <span className="w-4 text-center text-fg" aria-hidden="true">
                              ★
                            </span>
                          ) : (
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleMember(group, member.entityId)}
                              aria-label={`Remove duplicate in ${member.projectName ?? member.sourcePath}`}
                            />
                          )}
                          <ScopeTag scope={member.scope} />
                          <span className="font-semibold">
                            {isGlobal ? "GLOBAL (~/.claude/skills)" : (member.projectName ?? "Project")}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-dim" title={member.sourcePath}>
                            {member.sourcePath}
                          </span>
                          <span className="text-dim">{formatBytes(member.sizeBytes)}</span>
                          <button
                            type="button"
                            onClick={() => {
                              revealInExplorer(member.entityId).catch((err: unknown) => setDiffError(errorText(err)));
                            }}
                            className="border border-line bg-bg px-1.5 py-0 text-[11px] text-fg hover:bg-fg hover:text-bg"
                          >
                            OPEN IN EXPLORER
                          </button>
                        </li>
                      );
                    })}
                  </ul>

                  {showPreview && (
                    <div className="max-h-64 overflow-auto border border-line bg-bg p-3">
                      <MarkdownView text={group.previewText} />
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        )}

        {conflictGroups.length > 0 && (
          <section aria-label="Same-name variants" className="border-t border-line">
            <h3 className="border-b border-line bg-raised px-3 py-1.5 text-xs tracking-widest text-dim">
              SAME-NAME VARIANTS (CONTENT DIFFERS — INSPECT BEFORE MERGING)
            </h3>
            <div className="divide-y divide-line">
              {conflictGroups.map((group) => {
                const diff = diffByGroup.get(group.id);
                return (
                  <div key={group.id} className="space-y-2 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{group.skillName}</span>
                        <Tag tone="dim">DIFFERENT CONTENT ×{group.members.length}</Tag>
                      </div>
                      <button
                        type="button"
                        onClick={() => void inspectDiff(group)}
                        className="border border-line px-2 py-1 text-xs hover:bg-raised"
                      >
                        COMPARE FIRST TWO
                      </button>
                    </div>
                    <ul className="space-y-1 text-xs text-dim">
                      {group.members.map((m) => (
                        <li key={m.entityId} className="flex flex-wrap items-center gap-2">
                          <ScopeTag scope={m.scope} />
                          <span className="text-fg">
                            {m.scope === "user" ? "GLOBAL" : (m.projectName ?? "Project")}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{m.sourcePath}</span>
                          <button
                            type="button"
                            onClick={() => {
                              revealInExplorer(m.entityId).catch((err: unknown) => setDiffError(errorText(err)));
                            }}
                            className="border border-line bg-raised px-1.5 py-0 text-[11px] text-fg hover:bg-fg hover:text-bg"
                          >
                            OPEN IN EXPLORER
                          </button>
                        </li>
                      ))}
                    </ul>
                    {diff && (
                      <div className="border border-line bg-raised p-2 text-xs">
                        <p className="mb-1 text-dim">
                          DIFF: <span className="text-danger">- {diff.leftLabel}</span> vs{" "}
                          <span className="text-fg">+ {diff.rightLabel}</span>
                        </p>
                        <pre className="max-h-60 overflow-auto font-mono leading-relaxed">
                          {diff.diffLines.map((line, idx) => (
                            <div
                              key={idx}
                              className={
                                line.startsWith("+ ")
                                  ? "text-fg"
                                  : line.startsWith("- ")
                                    ? "text-danger"
                                    : "text-dim"
                              }
                            >
                              {line}
                            </div>
                          ))}
                        </pre>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </Panel>
    </div>
  );
}
