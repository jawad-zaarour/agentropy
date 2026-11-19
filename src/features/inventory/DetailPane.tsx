import { useEffect, useState } from "react";
import { Panel } from "../../components/ui/Panel";
import { ScopeTag, StatusTag, Tag } from "../../components/ui/Tag";
import { type Body, type Entity, errorText, readEntity } from "../../lib/api";
import { attrLabel, attrValue, formatBytes, formatTime, KIND_TAG, surfaceLabel } from "../../lib/format";

type Loaded = { id: string; body: Body } | { id: string; message: string };

interface DetailPaneProps {
  entity: Entity | null;
  projectName: string | null;
  className?: string;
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

/** Everything known about the selected item, then its content. */
export function DetailPane({ entity, projectName, className = "", actions }: DetailPaneProps) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const entityId = entity?.id ?? null;

  useEffect(() => {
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
  }, [entityId]);

  if (!entity) {
    return (
      <Panel title="Detail" className={className}>
        <p className="p-3 text-dim">[--] SELECT AN ITEM TO SEE WHERE IT LIVES AND WHAT IT CONTAINS.</p>
      </Panel>
    );
  }

  // Content for another item may still be on screen while this one loads.
  const current = loaded?.id === entity.id ? loaded : null;
  const attributes = Object.entries(entity.attrs).filter(
    ([, value]) => value !== null && value !== "" && !(Array.isArray(value) && value.length === 0),
  );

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
        {actions && <div className="mt-3 flex flex-wrap items-center gap-3">{actions}</div>}
      </div>

      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 border-b border-line p-3 text-sm">
        <Fact label="SOURCE">{entity.source.path}</Fact>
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

      {/* Content sits outside every CRT effect, so it stays perfectly sharp. */}
      <div className="p-3">
        <h4 className="mb-2 flex flex-wrap items-center gap-x-2 text-xs tracking-widest text-dim">
          CONTENT
          {current && "body" in current && current.body.masked && <Tag tone="accent">SECRETS MASKED</Tag>}
          {current && "body" in current && current.body.truncated && <Tag tone="accent">TRUNCATED</Tag>}
        </h4>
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
        {current && "body" in current && (
          <pre className="font-mono text-[13px] leading-relaxed break-words whitespace-pre-wrap">{current.body.text}</pre>
        )}
      </div>
    </Panel>
  );
}
