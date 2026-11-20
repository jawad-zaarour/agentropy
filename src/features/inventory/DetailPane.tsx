import { useEffect, useState } from "react";
import { Panel } from "../../components/ui/Panel";
import { ScopeTag, StatusTag, Tag } from "../../components/ui/Tag";
import { type Body, type Entity, errorText, readEntity, revealInExplorer } from "../../lib/api";
import { attrLabel, attrValue, formatBytes, formatTime, KIND_TAG, surfaceLabel } from "../../lib/format";
import { MarkdownEditor } from "../editors/MarkdownEditor";
import { MarkdownView } from "../editors/MarkdownView";

type Loaded = { id: string; body: Body } | { id: string; message: string };
type MdMode = "preview" | "edit" | "raw";

interface DetailPaneProps {
  entity: Entity | null;
  projectName: string | null;
  className?: string;
  /** Incrementing token to force reloading the active item's body after a save. */
  reloadToken?: number;
  /** Called when the user clicks Save inside Editor mode. */
  onSaveMarkdown?: (entity: Entity, newText: string, expectedHash: string) => Promise<void>;
  /** Buttons for what can be done with this item, shown under its name. */
  actions?: React.ReactNode;
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-xs leading-6 whitespace-nowrap text-dim">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

/** Everything known about the selected item, plus Markdown Preview / Editor modes. */
export function DetailPane({
  entity,
  projectName,
  className = "",
  reloadToken = 0,
  onSaveMarkdown,
  actions,
}: DetailPaneProps) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [mdMode, setMdMode] = useState<MdMode>("preview");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const entityId = entity?.id ?? null;

  useEffect(() => {
    setSaveError(null);
    if (entityId === null) {
      return;
    }
    let cancelled = false;
    readEntity(entityId)
      .then((body) => {
        if (!cancelled) {
          setLoaded({ id: entityId, body });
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
  }, [entityId, reloadToken]);

  // Reset back to Preview if switching to a non-editable item while in Edit mode.
  const current = entity && loaded?.id === entity.id ? loaded : null;
  const currentBody = current && "body" in current ? current.body : null;
  const isMarkdown = currentBody?.language === "markdown";
  const effectiveMode: MdMode =
    mdMode === "edit" && (!isMarkdown || !currentBody?.editable) ? "preview" : mdMode;

  if (!entity) {
    return (
      <Panel title="Detail" className={className}>
        <p className="p-3 text-dim">[--] SELECT AN ITEM TO SEE WHERE IT LIVES AND WHAT IT CONTAINS.</p>
      </Panel>
    );
  }

  const attributes = Object.entries(entity.attrs).filter(
    ([key, value]) =>
      key !== "contentHash" && value !== null && value !== "" && !(Array.isArray(value) && value.length === 0),
  );

  async function handleSave(nextText: string) {
    if (!entity || !currentBody?.contentHash || !onSaveMarkdown) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await onSaveMarkdown(entity, nextText, currentBody.contentHash);
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  const modeBtn = (mode: MdMode, label: string, disabled = false, title?: string) => {
    const active = effectiveMode === mode;
    return (
      <button
        type="button"
        disabled={disabled}
        title={title}
        onClick={() => setMdMode(mode)}
        className={`border px-2 py-0.5 text-xs ${
          disabled
            ? "cursor-not-allowed border-line text-dim opacity-60"
            : active
              ? "border-fg bg-fg font-semibold text-bg"
              : "border-line text-dim hover:bg-raised hover:text-fg"
        }`}
      >
        {label}
      </button>
    );
  };

  return (
    <Panel title="Detail" className={className} scrollFocus>
      <div className="border-b border-line p-3">
        <h3 className="text-base font-semibold break-words">{entity.name}</h3>
        <p className="mt-1 flex flex-wrap gap-x-2 text-xs">
          <Tag tone="fg">{KIND_TAG[entity.kind]}</Tag>
          <ScopeTag scope={entity.scope} />
          <StatusTag status={entity.status} />
          {entity.sensitive && <Tag tone="accent">SENSITIVE</Tag>}
        </p>
        {entity.description && <p className="mt-2 font-sans text-sm text-dim">{entity.description}</p>}
        {actions && <div className="mt-3 flex flex-wrap items-center gap-2">{actions}</div>}
      </div>

      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 border-b border-line p-3 text-sm">
        <Fact label="SOURCE">
          <span className="inline-flex flex-wrap items-center gap-2">
            <span className="break-all">{entity.source.path}</span>
            <button
              type="button"
              onClick={() => {
                revealInExplorer(entity.id).catch((err: unknown) => setSaveError(errorText(err)));
              }}
              title="Reveal this file or folder in Explorer"
              className="border border-line bg-raised px-1.5 py-0 text-[11px] font-semibold text-fg hover:bg-fg hover:text-bg"
            >
              OPEN IN EXPLORER
            </button>
          </span>
        </Fact>
        {entity.source.pointer && <Fact label="INSIDE FILE">{entity.source.pointer}</Fact>}
        {projectName && <Fact label="PROJECT">{projectName}</Fact>}
        <Fact label="READ BY">{entity.consumers.map(surfaceLabel).join(", ")}</Fact>
        <Fact label="SIZE">{formatBytes(entity.sizeBytes)}</Fact>
        {entity.modifiedMs !== null && <Fact label="MODIFIED">{formatTime(entity.modifiedMs)}</Fact>}
        {attributes.map(([key, value]) => (
          <Fact key={key} label={attrLabel(key)}>
            {attrValue(key, value)}
          </Fact>
        ))}
      </dl>

      <div className="p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h4 className="flex flex-wrap items-center gap-x-2 text-xs tracking-widest text-dim">
            CONTENT
            {currentBody?.masked && <Tag tone="accent">SECRETS MASKED</Tag>}
            {currentBody?.truncated && <Tag tone="accent">TRUNCATED</Tag>}
            {isMarkdown && currentBody && !currentBody.editable && (
              <Tag tone="dim">READ-ONLY</Tag>
            )}
          </h4>
          {isMarkdown && currentBody && (
            <div className="flex items-center gap-1" role="group" aria-label="Markdown mode">
              {modeBtn("preview", "PREVIEW")}
              {modeBtn(
                "edit",
                "EDIT",
                !currentBody.editable || !onSaveMarkdown,
                currentBody.readonlyReason ?? "Edit this Markdown file",
              )}
              {modeBtn("raw", "RAW")}
            </div>
          )}
        </div>

        {isMarkdown && currentBody?.readonlyReason && (
          <p className="mb-2 text-xs text-dim">[NOTE] {currentBody.readonlyReason}</p>
        )}
        {saveError && (
          <p role="alert" className="mb-2 border border-danger bg-raised p-2 text-xs text-danger">
            [ERR] {saveError}
          </p>
        )}

        {current === null && (
          <p role="status" className="text-dim">
            [..] LOADING
          </p>
        )}
        {current && "message" in current && (
          <p className="font-sans text-sm text-dim">
            <span className="font-mono">[--]</span> {current.message}
          </p>
        )}
        {currentBody && (
          <>
            {isMarkdown && effectiveMode === "preview" ? (
              <MarkdownView text={currentBody.text} />
            ) : isMarkdown && effectiveMode === "edit" ? (
              <MarkdownEditor
                initialText={currentBody.text}
                showLineBudget={entity.kind === "memory"}
                saving={saving}
                onSave={(nextText) => void handleSave(nextText)}
              />
            ) : (
              <pre className="font-mono text-[13px] leading-relaxed break-words whitespace-pre-wrap">
                {currentBody.text}
              </pre>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}
