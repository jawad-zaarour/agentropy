import { KeyRound, Plus, Trash2 } from "lucide-react";
import { type Dispatch, type SetStateAction, useEffect, useMemo, useState } from "react";
import { useWorkbench } from "../../app/workbench";
import { Button, IconButton } from "../../components/ui/Button";
import { Eyebrow } from "../../components/ui/Card";
import { Dialog } from "../../components/ui/Dialog";
import { Field, Input } from "../../components/ui/Field";
import { Segmented, type SegmentOption } from "../../components/ui/Segmented";
import { type Entity, errorText, getMcpEditDraft, type McpTransport, type SecretFieldOp } from "../../lib/api";
import { plural } from "../../lib/format";
import type { CreateTarget } from "../../lib/kinds";
import { MASK } from "../../lib/mask";
import { toolWord } from "../../lib/tools";
import { joinArgs, type ParsedArgs, parseArgs } from "./args";
import { extractProjects, serverNameProblem } from "./builders";
import { DialogActions, placesNotOffered, placesOf, type SubmitChange, ToolPicker, useTarget, useToolChoice, withPlace } from "./parts";
import { ScopePicker } from "./ScopePicker";

interface SecretRow {
  id: number;
  key: string;
  /** `keep` leaves the value on disk untouched; it is never sent to the interface. */
  mode: "keep" | "set";
  value: string;
}

interface McpModalProps {
  entities: Entity[];
  /** Present when editing an existing MCP server; null when adding a new one. */
  editingEntity: Entity | null;
  /** Where a new server goes by default: the place the dialog was opened from. */
  target?: CreateTarget;
  onClose: () => void;
  onSubmit: SubmitChange;
}

const TRANSPORTS: SegmentOption<McpTransport>[] = [
  { value: "stdio", label: "Local command", title: "stdio: the tool starts a program on this machine" },
  { value: "http", label: "HTTP", title: "Streamable HTTP: a remote server" },
  { value: "sse", label: "SSE", title: "Server-sent events: the older remote transport" },
];

let rowSerial = 0;
function nextRowId() {
  rowSerial += 1;
  return rowSerial;
}

function toSecretOps(rows: SecretRow[]): SecretFieldOp[] {
  return rows
    .filter((row) => row.key.trim().length > 0)
    .map((row) => (row.mode === "keep" ? { action: "keep", key: row.key.trim() } : { action: "set", key: row.key.trim(), value: row.value }));
}

interface SecretTableProps {
  title: string;
  /** The label of the button that adds a row, such as "Add variable". */
  addLabel: string;
  keyPlaceholder: string;
  rows: SecretRow[];
  setRows: Dispatch<SetStateAction<SecretRow[]>>;
}

/** Names and values that may be secret. A value already on disk is kept there and never shown. */
function SecretTable({ title, addLabel, keyPlaceholder, rows, setRows }: SecretTableProps) {
  const update = (id: number, patch: Partial<SecretRow>) => setRows((before) => before.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  return (
    <div className="rounded-lg border border-line p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <Eyebrow>{title}</Eyebrow>
        <Button size="sm" icon={Plus} onClick={() => setRows((before) => [...before, { id: nextRowId(), key: "", mode: "set", value: "" }])}>
          {addLabel}
        </Button>
      </div>
      {rows.length === 0 ? (
        <p className="text-xs text-dim">None.</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-2">
              <Input
                value={row.key}
                readOnly={row.mode === "keep"}
                onChange={(event) => update(row.id, { key: event.target.value })}
                placeholder={keyPlaceholder}
                aria-label={`${title}: name`}
                className="w-44"
              />
              {row.mode === "keep" ? (
                <>
                  <span className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md bg-raised px-2.5 text-xs text-dim">
                    <KeyRound size={13} aria-hidden="true" className="shrink-0" />
                    Kept as it is on disk
                  </span>
                  <Button size="sm" onClick={() => update(row.id, { mode: "set", value: "" })}>
                    Replace
                  </Button>
                </>
              ) : (
                <Input
                  type="password"
                  value={row.value}
                  onChange={(event) => update(row.id, { value: event.target.value })}
                  placeholder="Value, or ${ENV_VAR}"
                  aria-label={`${title}: value of ${row.key || "the new entry"}`}
                  className="min-w-0 flex-1"
                />
              )}
              <IconButton
                icon={Trash2}
                size="sm"
                label={`Remove ${row.key || "this entry"}`}
                onClick={() => setRows((before) => before.filter((other) => other.id !== row.id))}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const ARGS_PLACEHOLDER = '-y @modelcontextprotocol/server-filesystem "C:\\My Projects"';

/** Where an edited server stays, and what to do instead of moving it. */
const STAYS = "A server stays where it is. To put it somewhere else, use Copy to… and then remove this one.";

/** How the arguments line will be split, shown before review: one chip for each argument. */
function ArgsPreview({ parsed }: { parsed: ParsedArgs }) {
  if (parsed.args.length === 0 && parsed.openQuote === null) {
    return null;
  }
  return (
    <div className="space-y-1.5">
      {parsed.openQuote !== null && (
        <p role="alert" className="text-xs text-danger">
          A quote ({parsed.openQuote}) is opened and never closed. Close it, or remove it.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-dim">{plural(parsed.args.length, "argument")}:</span>
        <ul aria-label="The arguments as they will be saved" className="contents">
          {parsed.args.map((arg, index) => (
            <li key={index} className="max-w-full list-none">
              <code className="block rounded-md bg-raised px-1.5 py-0.5 text-[11.5px] break-all whitespace-pre-wrap">
                {arg === "" ? <span className="text-dim">(empty)</span> : arg}
              </code>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Add an MCP server, or edit one. Secrets already on disk stay there unless they are replaced. */
export function McpModal({ entities, editingEntity, target: initial, onClose, onSubmit }: McpModalProps) {
  const isEdit = editingEntity !== null;
  const projects = useMemo(() => extractProjects(entities), [entities]);
  const { scope, setScope, project, setProject, target, valid } = useTarget(
    editingEntity ? { scope: editingEntity.scope, project: editingEntity.project } : initial,
    projects,
  );
  const { tools } = useWorkbench();
  const picked = useToolChoice("mcp-server");
  // A server that exists stays with its tool.
  const toolId = editingEntity ? editingEntity.provider : picked.toolId;
  const isClaude = toolId === "claude";
  const owner = editingEntity ? (tools.find((item) => item.id === editingEntity.provider) ?? null) : picked.tool;
  const word = toolWord(owner);
  const choice = withPlace(picked, "mcp-server", scope, setScope);
  const [loading, setLoading] = useState(isEdit);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState(editingEntity?.name ?? "");
  const [transport, setTransport] = useState<McpTransport>("stdio");
  const [command, setCommand] = useState("npx");
  const [argsText, setArgsText] = useState("");
  const [url, setUrl] = useState("");
  const [envRows, setEnvRows] = useState<SecretRow[]>([]);
  const [headerRows, setHeaderRows] = useState<SecretRow[]>([]);

  useEffect(() => {
    if (!editingEntity) {
      return;
    }
    let cancelled = false;
    getMcpEditDraft(editingEntity.id)
      .then((draft) => {
        if (cancelled) {
          return;
        }
        setName(draft.name);
        setScope(draft.scope);
        if (draft.project) {
          setProject(draft.project);
        }
        setTransport(draft.transport);
        setCommand(draft.command ?? "");
        setArgsText(joinArgs(draft.args));
        setUrl(draft.url ?? "");
        setEnvRows(draft.envKeys.map((entry) => ({ id: nextRowId(), key: entry.key, mode: "keep", value: "" })));
        setHeaderRows(draft.headerKeys.map((entry) => ({ id: nextRowId(), key: entry.key, mode: "keep", value: "" })));
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(errorText(error));
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [editingEntity, setScope, setProject]);

  const local = transport === "stdio";
  const parsedArgs = useMemo(() => parseArgs(argsText), [argsText]);
  const badName = isEdit ? null : serverNameProblem(name);
  // The core sends secret-looking arguments and parts of the address as the mask, and keeps what is on disk when it gets the mask back.
  const hasHidden = isEdit && (local ? argsText.includes(MASK) : url.includes(MASK));
  const canSubmit =
    !loading &&
    !loadError &&
    name.trim().length > 0 &&
    badName === null &&
    valid &&
    (local ? command.trim().length > 0 && parsedArgs.openQuote === null : url.trim().length > 0);

  function submit() {
    if (!canSubmit) {
      return;
    }
    onSubmit(isEdit ? "Update MCP server" : "Add MCP server", name.trim(), {
      change: "upsert-mcp",
      input: {
        name: name.trim(),
        scope,
        project: target.project,
        transport,
        command: local ? command.trim() : null,
        args: local ? parsedArgs.args : [],
        url: local ? null : url.trim(),
        env: toSecretOps(envRows),
        headers: toSecretOps(headerRows),
        sourceEntityId: editingEntity?.id ?? null,
        provider: toolId,
      },
    });
  }

  return (
    <Dialog
      title={isEdit ? `Edit MCP server ${editingEntity.name}` : "Add MCP server"}
      description={`An MCP server gives ${isClaude ? "Claude" : word} extra tools, such as a database, a browser or an issue tracker.`}
      onClose={onClose}
      footer={
        loadError ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <DialogActions onCancel={onClose} onSubmit={submit} disabled={!canSubmit}>
            {isEdit ? "Review and update…" : "Review and add…"}
          </DialogActions>
        )
      }
    >
      {loading ? (
        <div role="status" aria-label="Loading the server's configuration" className="space-y-2">
          <div className="skeleton h-8 w-full" />
          <div className="skeleton h-8 w-2/3" />
        </div>
      ) : loadError ? (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-[13px] text-danger">
          {loadError}
        </p>
      ) : (
        <div className="space-y-4">
          {!isEdit && <ToolPicker choice={choice} />}
          <ScopePicker
            scope={scope}
            onScope={setScope}
            project={project}
            onProject={setProject}
            projects={projects}
            allowProjectLocal={isClaude}
            paths={isClaude ? { user: "~/.claude.json", project: ".mcp.json", "project-local": "~/.claude.json (this project's entry)" } : placesOf(owner, "mcp-server")}
            unavailable={isEdit ? undefined : placesNotOffered(owner, "mcp-server")}
            label={isEdit ? "Saved in" : "Save to"}
            locked={isEdit ? STAYS : undefined}
          />

          <Field label="Name" required error={badName} hint={isEdit ? "A server keeps its name. To rename it, copy it under a new name." : undefined}>
            {(id, describedBy) => (
              <Input
                id={id}
                aria-describedby={describedBy}
                value={name}
                readOnly={isEdit}
                onChange={(event) => setName(event.target.value)}
                placeholder="postgres"
                autoFocus={!isEdit}
              />
            )}
          </Field>

          <div>
            <p className="mb-1 text-xs font-medium text-dim">How {isClaude ? "Claude" : word} reaches it</p>
            <Segmented label="Transport" value={transport} onChange={setTransport} options={TRANSPORTS} size="sm" />
          </div>

          {local ? (
            <div className="space-y-2">
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Command" required>
                  {(id) => <Input id={id} value={command} onChange={(event) => setCommand(event.target.value)} placeholder="npx" />}
                </Field>
                <Field label="Arguments" hint="Separated by spaces. Put quotes around one that contains spaces." className="sm:col-span-2">
                  {(id, describedBy) => (
                    <Input
                      id={id}
                      aria-describedby={describedBy}
                      value={argsText}
                      onChange={(event) => setArgsText(event.target.value)}
                      placeholder={ARGS_PLACEHOLDER}
                    />
                  )}
                </Field>
              </div>
              <ArgsPreview parsed={parsedArgs} />
            </div>
          ) : (
            <Field label="Server URL" required>
              {(id) => <Input id={id} value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://mcp.example.com/mcp" />}
            </Field>
          )}

          {hasHidden && (
            <p className="flex items-start gap-2 rounded-md bg-raised px-2.5 py-2 text-xs text-dim">
              <KeyRound size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span>
                Hidden values (<code className="text-fg">{MASK}</code>) stay as they are on disk. Type over one to replace it.
              </span>
            </p>
          )}

          {local ? (
            <SecretTable title="Environment variables" addLabel="Add variable" keyPlaceholder="DATABASE_URL" rows={envRows} setRows={setEnvRows} />
          ) : (
            <SecretTable title="HTTP headers" addLabel="Add header" keyPlaceholder="Authorization" rows={headerRows} setRows={setHeaderRows} />
          )}
        </div>
      )}
    </Dialog>
  );
}
