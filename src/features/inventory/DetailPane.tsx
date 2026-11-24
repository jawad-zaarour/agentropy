import { Check, Code, Copy, Ellipsis, Eye, type LucideIcon, MousePointerClick, Pencil } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Badge, KindTile, ScopeBadge, StatusBadge } from "../../components/ui/Badge";
import { Button, IconButton } from "../../components/ui/Button";
import { Card, EmptyState, Eyebrow } from "../../components/ui/Card";
import { type MenuItem, useMenu } from "../../components/ui/ContextMenu";
import { Segmented, type SegmentOption } from "../../components/ui/Segmented";
import { type Body, type Entity, errorText, type Kind, readEntity } from "../../lib/api";
import { attrLabel, attrValue, formatBytes, formatCount, formatTime, KIND_TAG, plural, surfaceLabel } from "../../lib/format";
import { KIND_META } from "../../lib/kinds";
import type { Usage } from "../../lib/usage";
import { discardDraft, draftIsBehind, draftSaved, fileLoaded, getDraft, rebaseDraft, useDraft, writeDraft } from "../editors/drafts";
import { Markdown } from "../editors/Markdown";
import { MarkdownEditor } from "../editors/MarkdownEditor";
import { SessionReader } from "./SessionReader";

type Loaded = { id: string; body: Body } | { id: string; message: string };
type MdMode = "preview" | "edit" | "raw";

interface DetailPaneProps {
  entity: Entity | null;
  projectName: string | null;
  className?: string;
  /** Incrementing token to force reloading the active item's body after a save. */
  reloadToken?: number;
  /** Called when the user saves in Edit mode. */
  onSaveMarkdown?: (entity: Entity, newText: string, expectedHash: string) => Promise<void>;
  /** What can be done with this item, shown as buttons under its name. */
  actions?: MenuItem[];
  /** Extra controls after the action buttons. */
  extraActions?: ReactNode;
  /** A sentence under the buttons: what the item is, or what removing it does. */
  note?: string | null;
  /** How much sessions used this item, when that is recorded for its kind. */
  usage?: Usage | null;
  /** Things worth knowing about this item, each with a way to follow up: for example that another item is used instead of it. */
  notices?: { text: string; action?: { label: string; onSelect: () => void } }[];
  /** The pane has the whole width: the list beside it is put away. */
  wide?: boolean;
  /** Give the pane the whole width, or bring the list back. Offered where an item needs the room. */
  onToggleWide?: () => void;
}

/** Attributes shown elsewhere in the pane, or of no use to a reader. */
const HIDDEN_ATTRS = new Set(["contentHash", "folderExists"]);

/** Attributes that repeat a fact the pane already shows for that kind. A project's size is its transcripts. */
const REPEATED_ATTRS: Partial<Record<Kind, string[]>> = { project: ["transcriptBytes"] };

/** Which content view an item opens in: straight to its unsaved text when it has some. */
function openingMode(entityId: string | null): MdMode {
  return entityId !== null && getDraft(entityId) ? "edit" : "preview";
}

/** Folders have items inside them rather than content of their own. */
const FOLDER_KINDS = new Set<Kind>(["project", "plugin"]);

/** One fact. Label beside value when the pane has room, label above value when it is narrow. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="@sm:contents">
      <dt className="text-xs leading-5 whitespace-nowrap text-dim">{label}</dt>
      <dd className="min-w-0 text-[13px] leading-5 break-words">{children}</dd>
    </div>
  );
}

/** How many actions are shown as buttons before the rest fold into a menu. */
const VISIBLE_ACTIONS = 2;

/** A path with a button that copies it. */
function PathFact({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="inline-flex max-w-full items-start gap-1.5">
      <span className="min-w-0 break-all">{path}</span>
      <button
        type="button"
        aria-label={copied ? "Path copied" : "Copy path"}
        title={copied ? "Copied" : "Copy path"}
        onClick={() => {
          void navigator.clipboard?.writeText(path).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1400);
          });
        }}
        className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded text-dim hover:text-fg"
      >
        {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
      </button>
    </span>
  );
}

/**
 * The actions for an item: the most used as buttons, the rest in a "more"
 * menu, and removal always in sight at the end.
 */
function ActionBar({ actions, extra }: { actions: MenuItem[]; extra?: ReactNode }) {
  const menu = useMenu();
  const removal = actions.filter((action) => action.tone === "danger");
  const plain = actions.filter((action) => action.tone !== "danger");
  // Folding a single action into a menu saves nothing.
  const shown = plain.length <= VISIBLE_ACTIONS + 1 ? plain : plain.slice(0, VISIBLE_ACTIONS);
  const folded = plain.slice(shown.length).map((action) => ({ ...action, separated: false }));
  // An action that can never work for this item is shown, so that it is not
  // looked for in vain, and says why instead of leading to a refusal.
  const button = (action: MenuItem) => (
    <Button
      key={action.label}
      size="sm"
      icon={action.icon as LucideIcon | undefined}
      variant={action.tone === "danger" ? "danger" : "secondary"}
      disabled={action.unavailable}
      title={action.unavailable ? action.hint : undefined}
      onClick={action.onSelect}
    >
      {action.label}
    </Button>
  );
  const reasons = actions.filter((action) => action.unavailable && action.hint);
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {reasons.map((action) => (
        <span key={action.label} className="sr-only">
          {action.label} is not available: {action.hint}.
        </span>
      ))}
      {shown.map(button)}
      {extra}
      {folded.length > 0 && (
        <IconButton
          icon={Ellipsis}
          label="More actions"
          size="sm"
          variant="secondary"
          aria-haspopup="menu"
          onClick={(event) => menu.openBelow(event.currentTarget, "More actions", folded)}
        />
      )}
      {removal.map(button)}
      {menu.element}
    </div>
  );
}

/** Everything known about the selected item, with a Markdown preview and editor for text items. */
export function DetailPane({
  entity,
  projectName,
  className = "",
  reloadToken = 0,
  onSaveMarkdown,
  actions = [],
  extraActions,
  note,
  usage,
  notices = [],
  wide = false,
  onToggleWide,
}: DetailPaneProps) {
  const entityId = entity?.id ?? null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [mdMode, setMdMode] = useState<MdMode>(() => openingMode(entityId));
  const [shownId, setShownId] = useState(entityId);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** Counts the times this pane asked for the file again: after a save, and after a save was refused. */
  const [rereads, setRereads] = useState(0);
  /** Text typed for this item and not saved. It lives outside the pane, so it outlasts it. */
  const draft = useDraft(entityId);
  // A session is a conversation, read a page at a time by its own reader.
  const isSession = entity?.kind === "session";
  const hasContent = entity !== null && !isSession && !FOLDER_KINDS.has(entity.kind);

  if (shownId !== entityId) {
    // Another item: back to the preview, or straight to its unsaved text.
    setShownId(entityId);
    setMdMode(openingMode(entityId));
    setSaveError(null);
  }

  useEffect(() => {
    if (entityId === null || !hasContent) {
      return;
    }
    let cancelled = false;
    readEntity(entityId)
      .then((body) => {
        if (!cancelled) {
          setLoaded({ id: entityId, body });
          if (body.language === "markdown" || (body.language === "toml" && body.contentHash !== null)) {
            // A draft that says what the file says is over.
            fileLoaded(entityId, { text: body.text, hash: body.contentHash });
          }
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoaded({ id: entityId, message: errorText(error) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [entityId, hasContent, reloadToken, rereads]);

  if (!entity) {
    return (
      <Card label="Detail" className={className}>
        <EmptyState icon={MousePointerClick} title="Nothing selected">
          Select an item to see where it lives, what it contains, and what you can do with it.
        </EmptyState>
      </Card>
    );
  }

  const current = loaded?.id === entity.id ? loaded : null;
  const currentBody = current && "body" in current ? current.body : null;
  const isMarkdown = currentBody?.language === "markdown";
  // A file written in TOML (a subagent of Codex) is text to edit, with no preview.
  // A settings entry shown as TOML has no hash: it is a masked view, never a file to edit.
  const isText = isMarkdown || (currentBody?.language === "toml" && currentBody.contentHash !== null);
  const canEdit = Boolean(isText && currentBody?.editable && onSaveMarkdown);
  // Back to the preview when the item cannot be edited.
  const mode: MdMode = mdMode === "edit" && !canEdit ? "preview" : mdMode;
  /** What the content views show: the unsaved text when there is some, the file otherwise. */
  const shownText = draft?.text ?? currentBody?.text ?? "";
  /** The file changed on disk after the unsaved text was started. */
  const behind = draftIsBehind(draft, currentBody?.contentHash);
  const saveBlocked = behind
    ? "Choose first: keep your text, or use the version on disk."
    : currentBody && !currentBody.contentHash
      ? "The file is being read again."
      : null;

  const repeated = REPEATED_ATTRS[entity.kind] ?? [];
  const attributes = Object.entries(entity.attrs).filter(
    ([key, value]) =>
      !HIDDEN_ATTRS.has(key) &&
      !repeated.includes(key) &&
      value !== null &&
      value !== "" &&
      // The location is already the first fact.
      value !== entity.source.path &&
      !(Array.isArray(value) && value.length === 0),
  );

  async function handleSave(nextText: string) {
    if (!entity || !currentBody?.contentHash || !onSaveMarkdown || behind) {
      return;
    }
    const id = entity.id;
    setSaving(true);
    setSaveError(null);
    try {
      await onSaveMarkdown(entity, nextText, currentBody.contentHash);
      // Saved: the draft is over, unless more was typed while the save ran.
      draftSaved(id, nextText);
      // Show what was saved at once. Its new hash arrives with the file, read again below.
      setLoaded((before) =>
        before && before.id === id && "body" in before ? { id, body: { ...before.body, text: nextText, contentHash: null } } : before,
      );
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
      // Read the file again either way: after a save for its new hash, after
      // a refusal to see what changed on disk. The unsaved text is not touched.
      setRereads((count) => count + 1);
    }
  }

  const modes: SegmentOption<MdMode>[] = [
    { value: "preview", label: "Preview", icon: Eye },
    {
      value: "edit",
      label: "Edit",
      icon: Pencil,
      disabled: !canEdit,
      title: canEdit ? "Edit this file" : (currentBody?.readonlyReason ?? "This item cannot be edited here"),
    },
    { value: "raw", label: "Raw", icon: Code },
  ];

  return (
    <Card label={`Detail of ${entity.name}`} className={`@container ${className}`} scrollFocus>
      <div className="border-b border-line p-4">
        <div className="flex items-start gap-3">
          <KindTile kind={entity.kind} scope={entity.scope} size="lg" />
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] leading-snug font-semibold break-words">{entity.name}</h2>
            <p className="mt-1.5 flex flex-wrap gap-1.5">
              <Badge tone="outline">{KIND_TAG[entity.kind]}</Badge>
              <ScopeBadge scope={entity.scope} />
              <StatusBadge status={entity.status} showActive />
              {entity.sensitive && <Badge tone="warn">Sensitive</Badge>}
            </p>
          </div>
        </div>
        {/* A project's description is its path, which is the first fact below. */}
        {entity.description && entity.description !== entity.source.path && <p className="mt-3 text-[13px] text-dim">{entity.description}</p>}
        {(actions.length > 0 || extraActions) && <ActionBar actions={actions} extra={extraActions} />}
        <p className="mt-2.5 text-xs text-dim">{note ?? KIND_META[entity.kind].help}</p>
        {notices.length > 0 && (
          <ul className="mt-2.5 space-y-1.5">
            {notices.map((notice) => (
              <li key={notice.text} className="rounded-md bg-warn-soft px-3 py-2 text-xs text-warn">
                {notice.text}{" "}
                {notice.action && (
                  <button type="button" onClick={notice.action.onSelect} className="font-medium underline underline-offset-2">
                    {notice.action.label}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 border-b border-line p-4 @sm:grid-cols-[max-content_minmax(0,1fr)]">
        <Fact label="Location">
          <PathFact path={entity.source.path} />
        </Fact>
        {entity.source.pointer && <Fact label="Inside file">{entity.source.pointer}</Fact>}
        {projectName && entity.kind !== "project" && <Fact label="Project">{projectName}</Fact>}
        {entity.consumers.length > 0 && <Fact label="Read by">{entity.consumers.map(surfaceLabel).join(", ")}</Fact>}
        {usage !== undefined && (
          <Fact label="Used in">
            {usage ? (
              `${plural(usage.sessions, "session")} (${formatCount(usage.uses)} uses)`
            ) : (
              <span className="text-dim">No use recorded in session transcripts</span>
            )}
          </Fact>
        )}
        {entity.sizeBytes > 0 && <Fact label="Size">{formatBytes(entity.sizeBytes)}</Fact>}
        {entity.modifiedMs !== null && <Fact label="Modified">{formatTime(entity.modifiedMs)}</Fact>}
        {attributes.map(([key, value]) => (
          <Fact key={key} label={attrLabel(key)}>
            {attrValue(key, value)}
          </Fact>
        ))}
      </dl>

      {isSession && !entity.sensitive && (
        <div className="p-4">
          <SessionReader key={entity.id} entityId={entity.id} provider={entity.provider} reloadToken={reloadToken} wide={wide} onToggleWide={onToggleWide} />
        </div>
      )}

      {hasContent && (
      <div className="p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Eyebrow>Content</Eyebrow>
            {currentBody?.masked && <Badge tone="warn">Secrets masked</Badge>}
            {currentBody?.truncated && <Badge tone="warn">Truncated</Badge>}
            {isText && currentBody && !currentBody.editable && <Badge>Read-only</Badge>}
            {draft && <Badge tone="warn">Unsaved changes</Badge>}
          </div>
          {isText && (
            <Segmented
              label="Content view"
              value={isMarkdown || mode !== "preview" ? mode : "raw"}
              onChange={setMdMode}
              options={isMarkdown ? modes : modes.filter((option) => option.value !== "preview")}
              size="sm"
            />
          )}
        </div>

        {isText && currentBody?.readonlyReason && <p className="mb-3 text-xs text-dim">{currentBody.readonlyReason}</p>}
        {saveError && (
          <p role="alert" className="mb-3 rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">
            {saveError}
          </p>
        )}
        {draft && behind && currentBody && (
          <div role="alert" className="mb-3 space-y-2 rounded-md bg-warn-soft px-3 py-2.5 text-xs text-warn">
            <p className="font-medium">This file changed on disk after you started editing it.</p>
            <p>
              Keep your text, and the next save replaces the version on disk, which goes to the trash for 30 days like every save. Or use the
              version on disk, and your unsaved text is discarded.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => rebaseDraft(entity.id, currentBody.contentHash)}>
                Keep my text
              </Button>
              <Button size="sm" onClick={() => discardDraft(entity.id)}>
                Use the version on disk
              </Button>
            </div>
          </div>
        )}
        {draft && isMarkdown && mode !== "edit" && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md bg-warn-soft px-3 py-2 text-xs text-warn">
            <p>
              {canEdit
                ? "This is your unsaved text, not the file on disk. Switch to Edit to save or revert it."
                : "This is your unsaved text, not the file on disk. The file can no longer be edited here."}
            </p>
            {!canEdit && (
              <Button size="sm" onClick={() => discardDraft(entity.id)}>
                Discard my text
              </Button>
            )}
          </div>
        )}
        {draft && current && "message" in current && (
          // The file could not be read, but what was typed for it is still here.
          <div className="mb-3 space-y-2 rounded-md bg-warn-soft px-3 py-2.5 text-xs text-warn">
            <p>You have unsaved text for this item. It is kept below so you can copy it.</p>
            <pre
              tabIndex={0}
              aria-label="Unsaved text"
              className="max-h-64 overflow-auto rounded-md border border-line bg-surface p-2 text-[12.5px] leading-relaxed break-words whitespace-pre-wrap text-fg"
            >
              {draft.text}
            </pre>
            <Button size="sm" onClick={() => discardDraft(entity.id)}>
              Discard my text
            </Button>
          </div>
        )}

        {current === null && (
          <div role="status" aria-label="Loading content" className="space-y-2">
            <div className="skeleton h-3 w-3/5" />
            <div className="skeleton h-3 w-full" />
            <div className="skeleton h-3 w-4/5" />
          </div>
        )}
        {current && "message" in current && <p className="rounded-md bg-raised px-3 py-2.5 text-[13px] text-dim">{current.message}</p>}
        {currentBody &&
          (isMarkdown && mode === "preview" ? (
            <Markdown text={shownText} />
          ) : isText && mode === "edit" ? (
            <MarkdownEditor
              key={entity.id}
              text={shownText}
              savedText={currentBody.text}
              onChange={(nextText) => writeDraft(entity.id, nextText, { text: currentBody.text, hash: currentBody.contentHash })}
              onRevert={() => discardDraft(entity.id)}
              showLineBudget={entity.kind === "memory"}
              saving={saving}
              saveBlocked={saveBlocked}
              onSave={(nextText) => void handleSave(nextText)}
            />
          ) : (
            <pre className="overflow-x-auto rounded-lg border border-line bg-raised p-3 text-[12.5px] leading-relaxed break-words whitespace-pre-wrap">
              {isText ? shownText : currentBody.text}
            </pre>
          ))}
      </div>
      )}
    </Card>
  );
}
