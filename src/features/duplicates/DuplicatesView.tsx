import { CircleCheck, CopyCheck, Eye, EyeOff, FolderOpen, GitCompareArrows, Globe, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useWorkbench } from "../../app/workbench";
import { Badge, ScopeBadge } from "../../components/ui/Badge";
import { Button, IconButton } from "../../components/ui/Button";
import { Card, EmptyState, Eyebrow } from "../../components/ui/Card";
import { Select } from "../../components/ui/Field";
import { diffSkills, type DuplicateSkillGroup, type DuplicateSkillMember, errorText, type SkillDiff } from "../../lib/api";
import { formatBytes, formatCount, plural } from "../../lib/format";
import { revealLabel } from "../../lib/platform";
import { Markdown } from "../editors/Markdown";

interface DuplicatesViewProps {
  groups: DuplicateSkillGroup[];
  loading: boolean;
  onRefresh: () => void;
}

function memberPlace(member: DuplicateSkillMember): string {
  return member.scope === "user" ? "Global" : (member.projectName ?? "Project");
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-raised px-3 py-2">
      <p className="text-[15px] font-semibold">{value}</p>
      <p className="text-xs text-dim">{label}</p>
    </div>
  );
}

function DiffLines({ diff }: { diff: SkillDiff }) {
  return (
    <div className="rounded-lg border border-line">
      <p className="flex flex-wrap gap-x-4 gap-y-1 border-b border-line px-3 py-2 text-xs">
        <span className="text-danger">− {diff.leftLabel}</span>
        <span className="text-success">+ {diff.rightLabel}</span>
      </p>
      {diff.identical ? (
        <p className="px-3 py-2.5 text-xs text-dim">The two files are identical.</p>
      ) : (
        <pre tabIndex={0} role="region" aria-label="Differences" className="max-h-64 overflow-auto p-3 text-xs leading-relaxed">
          {diff.diffLines.map((line, index) => (
            <div
              key={index}
              className={line.startsWith("+ ") ? "bg-success-soft text-success" : line.startsWith("- ") ? "bg-danger-soft text-danger" : "text-dim"}
            >
              {line || " "}
            </div>
          ))}
        </pre>
      )}
    </div>
  );
}

/**
 * Skills that exist more than once. Exact copies can be folded into one
 * Global skill; same-name skills with different content can be compared.
 */
export function DuplicatesView({ groups, loading, onRefresh }: DuplicatesViewProps) {
  const bench = useWorkbench();
  const [selectedByGroup, setSelectedByGroup] = useState<Map<string, Set<string>>>(() => new Map());
  const [previewOpen, setPreviewOpen] = useState<Set<string>>(() => new Set());
  const [diffByGroup, setDiffByGroup] = useState<Map<string, SkillDiff>>(() => new Map());
  const [pairByGroup, setPairByGroup] = useState<Map<string, [string, string]>>(() => new Map());
  const [comparing, setComparing] = useState<string | null>(null);

  // With the screens narrowed to another tool there are none to show: they are Claude Code's.
  const otherTool = bench.tool !== null && bench.tool.id !== "claude" ? bench.tool : null;
  const exactGroups = groups.filter((group) => group.kind === "exact");
  const conflictGroups = groups.filter((group) => group.kind === "name-conflict");
  const totalWasted = exactGroups.reduce((sum, group) => sum + group.wastedBytes, 0);

  /** Which project copies would be removed. Every one of them, until the user unticks some. */
  function chosenMembers(group: DuplicateSkillGroup): Set<string> {
    return selectedByGroup.get(group.id) ?? new Set(group.members.filter((member) => member.scope !== "user").map((member) => member.entityId));
  }

  function toggleMember(group: DuplicateSkillGroup, entityId: string) {
    const next = new Set(chosenMembers(group));
    if (next.has(entityId)) {
      next.delete(entityId);
    } else {
      next.add(entityId);
    }
    setSelectedByGroup((before) => new Map(before).set(group.id, next));
  }

  function togglePreview(groupId: string) {
    setPreviewOpen((before) => {
      const next = new Set(before);
      if (next.has(groupId)) {
        next.delete(groupId);
      } else {
        next.add(groupId);
      }
      return next;
    });
  }

  /** The two copies to compare: the first two, until the user picks others. */
  function pairOf(group: DuplicateSkillGroup): [string, string] {
    const ids = group.members.map((member) => member.entityId);
    const chosen = pairByGroup.get(group.id);
    // A choice made before a rescan may name a copy that is gone.
    if (chosen && chosen[0] !== chosen[1] && ids.includes(chosen[0]) && ids.includes(chosen[1])) {
      return chosen;
    }
    return [ids[0], ids[1]];
  }

  function choosePair(group: DuplicateSkillGroup, side: 0 | 1, entityId: string) {
    const current = pairOf(group);
    const next: [string, string] = side === 0 ? [entityId, current[1]] : [current[0], entityId];
    if (next[0] === next[1]) {
      // Picking the copy that is on the other side swaps the two.
      next[side === 0 ? 1 : 0] = current[side];
    }
    setPairByGroup((before) => new Map(before).set(group.id, next));
    // The differences on screen belong to the pair that was compared before.
    setDiffByGroup((before) => {
      const after = new Map(before);
      after.delete(group.id);
      return after;
    });
  }

  async function compare(group: DuplicateSkillGroup) {
    if (group.members.length < 2) {
      return;
    }
    const [left, right] = pairOf(group);
    setComparing(group.id);
    try {
      const diff = await diffSkills(left, right);
      setDiffByGroup((before) => new Map(before).set(group.id, diff));
    } catch (error) {
      bench.notify({ tone: "error", text: errorText(error) });
    } finally {
      setComparing(null);
    }
  }

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="mx-auto flex max-w-[72rem] flex-col gap-4 p-4">
        <Card
          title="Duplicate skills"
          icon={CopyCheck}
          description="The same skill kept in several projects"
          aside={
            <Button size="sm" icon={RefreshCw} loading={loading} onClick={onRefresh}>
              Check again
            </Button>
          }
        >
          <div className="space-y-3 p-4">
            <p className="max-w-3xl text-[13px] text-dim">
              When the same skill sits in several projects, keep one copy in Global (<code className="text-fg">~/.claude/skills/</code>), where every
              project sees it, and move the project copies to the trash. They can be restored for 30 days.
            </p>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] gap-2">
              <Stat label="Exact duplicates" value={formatCount(exactGroups.length)} />
              <Stat label="Same name, different content" value={formatCount(conflictGroups.length)} />
              <Stat label="Space to reclaim" value={formatBytes(totalWasted)} />
            </div>
          </div>
        </Card>

        {!loading && groups.length === 0 && (
          <Card label="Result">
            {otherTool ? (
              <EmptyState icon={CircleCheck} title={`Not looked for among ${otherTool.name}'s skills`}>
                Duplicates are looked for among Claude Code's skills, which it keeps one folder per project. Choose Claude or All tools in the sidebar to see
                them.
              </EmptyState>
            ) : (
              <EmptyState icon={CircleCheck} title="No duplicated skills">
                Every skill on this machine exists once. Nothing to tidy up.
              </EmptyState>
            )}
          </Card>
        )}

        {exactGroups.map((group) => {
          const chosen = chosenMembers(group);
          const projectMembers = group.members.filter((member) => member.scope !== "user");
          const chosenIds = projectMembers.filter((member) => chosen.has(member.entityId)).map((member) => member.entityId);
          const showPreview = previewOpen.has(group.id);
          return (
            <Card
              key={group.id}
              title={group.skillName}
              description={`${plural(group.members.length, "identical copy", "identical copies")} · ${formatBytes(group.wastedBytes)} to reclaim`}
              aside={
                <>
                  <Badge tone={group.hasGlobal ? "success" : "accent"} icon={group.hasGlobal ? Globe : undefined}>
                    {group.hasGlobal ? "Already in Global" : "Not in Global yet"}
                  </Badge>
                  <Button size="sm" icon={showPreview ? EyeOff : Eye} aria-expanded={showPreview} onClick={() => togglePreview(group.id)}>
                    {showPreview ? "Hide SKILL.md" : "Preview SKILL.md"}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={chosenIds.length === 0}
                    onClick={() =>
                      bench.submitChange("Fold duplicates into Global", group.skillName, {
                        change: "promote-skill",
                        sourceEntityId: group.members[0].entityId,
                        duplicateEntityIds: chosenIds,
                        overwriteGlobal: false,
                      })
                    }
                  >
                    {group.hasGlobal ? `Remove ${plural(chosenIds.length, "project copy", "project copies")}…` : `Make Global, remove ${plural(chosenIds.length, "copy", "copies")}…`}
                  </Button>
                </>
              }
            >
              <ul className="divide-y divide-line/60">
                {group.members.map((member) => {
                  const isGlobal = member.scope === "user";
                  return (
                    <li key={member.entityId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
                      <span className="flex w-5 shrink-0 justify-center">
                        {isGlobal ? (
                          <Globe size={14} aria-hidden="true" className="text-dim" />
                        ) : (
                          <input
                            type="checkbox"
                            checked={chosen.has(member.entityId)}
                            onChange={() => toggleMember(group, member.entityId)}
                            aria-label={`Remove the copy in ${memberPlace(member)}`}
                          />
                        )}
                      </span>
                      <ScopeBadge scope={member.scope} />
                      <span className="text-[13px] font-medium">{memberPlace(member)}</span>
                      <span className="min-w-0 flex-1 basis-48 truncate text-xs text-dim" title={member.sourcePath}>
                        {member.sourcePath}
                      </span>
                      <span className="shrink-0 text-xs text-dim">{formatBytes(member.sizeBytes)}</span>
                      <IconButton icon={FolderOpen} size="sm" label={`${revealLabel()}: ${memberPlace(member)}`} onClick={() => bench.reveal(member.entityId)} />
                    </li>
                  );
                })}
              </ul>
              {showPreview && (
                <div className="max-h-72 overflow-auto border-t border-line p-4">
                  <Markdown text={group.previewText} />
                </div>
              )}
            </Card>
          );
        })}

        {conflictGroups.length > 0 && (
          <>
            <div className="px-1 pt-2">
              <Eyebrow>Same name, different content</Eyebrow>
              <p className="mt-1 text-xs text-dim">These share a name but not their instructions. Compare them before deciding which to keep.</p>
            </div>
            {conflictGroups.map((group) => {
              const diff = diffByGroup.get(group.id);
              const pair = pairOf(group);
              const variants = (side: 0 | 1) => (
                <Select
                  aria-label={`${group.skillName}: ${side === 0 ? "first" : "second"} variant to compare`}
                  value={pair[side]}
                  onChange={(event) => choosePair(group, side, event.target.value)}
                  className="h-7 min-w-40 flex-1 basis-56 text-xs"
                >
                  {group.members.map((member) => (
                    <option key={member.entityId} value={member.entityId}>
                      {memberPlace(member)} — {member.sourcePath}
                    </option>
                  ))}
                </Select>
              );
              return (
                <Card
                  key={group.id}
                  title={group.skillName}
                  description={plural(group.members.length, "variant")}
                  aside={
                    <Button size="sm" icon={GitCompareArrows} loading={comparing === group.id} onClick={() => void compare(group)}>
                      Compare
                    </Button>
                  }
                >
                  {group.members.length > 2 && (
                    <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5 text-xs text-dim">
                      <span>Compare</span>
                      {variants(0)}
                      <span>with</span>
                      {variants(1)}
                    </div>
                  )}
                  <ul className="divide-y divide-line/60">
                    {group.members.map((member) => (
                      <li key={member.entityId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
                        <ScopeBadge scope={member.scope} />
                        <span className="text-[13px] font-medium">{memberPlace(member)}</span>
                        <span className="min-w-0 flex-1 basis-48 truncate text-xs text-dim" title={member.sourcePath}>
                          {member.sourcePath}
                        </span>
                        <IconButton icon={FolderOpen} size="sm" label={`${revealLabel()}: ${memberPlace(member)}`} onClick={() => bench.reveal(member.entityId)} />
                      </li>
                    ))}
                  </ul>
                  {diff && (
                    <div className="border-t border-line p-4">
                      <DiffLines diff={diff} />
                    </div>
                  )}
                </Card>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}
