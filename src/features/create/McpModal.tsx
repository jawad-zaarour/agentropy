import { useEffect, useMemo, useState } from "react";
import { ActionButton, Dialog } from "../../components/ui/Dialog";
import {
  type Change,
  type Entity,
  errorText,
  getMcpEditDraft,
  type McpTransport,
  type Scope,
  type SecretFieldOp,
} from "../../lib/api";
import { extractProjects } from "./builders";
import { ScopePicker } from "./ScopePicker";

interface SecretRow {
  id: number;
  key: string;
  mode: "keep" | "set";
  value: string;
}

interface McpModalProps {
  entities: Entity[];
  /** Present when editing an existing MCP server; null when adding a new one. */
  editingEntity?: Entity | null;
  initialProject?: string | null;
  onClose: () => void;
  onSubmit: (title: string, subject: string, change: Change) => void;
}

let rowSerial = 0;
function nextRowId() {
  rowSerial += 1;
  return rowSerial;
}

export function McpModal({
  entities,
  editingEntity = null,
  initialProject = null,
  onClose,
  onSubmit,
}: McpModalProps) {
  const isEdit = editingEntity !== null;
  const projects = useMemo(() => extractProjects(entities), [entities]);
  const [loading, setLoading] = useState(isEdit);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [scope, setScope] = useState<Scope>(
    editingEntity?.scope ?? (initialProject ? "project" : "user"),
  );
  const [project, setProject] = useState<string>(
    editingEntity?.project ?? initialProject ?? projects[0]?.key ?? "",
  );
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
    setLoading(true);
    setLoadError(null);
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
        setArgsText(draft.args.join(" "));
        setUrl(draft.url ?? "");
        setEnvRows(
          draft.envKeys.map((k) => ({ id: nextRowId(), key: k.key, mode: "keep", value: "" })),
        );
        setHeaderRows(
          draft.headerKeys.map((k) => ({ id: nextRowId(), key: k.key, mode: "keep", value: "" })),
        );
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
  }, [editingEntity]);

  const canSubmit =
    !loading &&
    !loadError &&
    name.trim().length > 0 &&
    (scope === "user" || project !== "") &&
    (transport === "stdio" ? command.trim().length > 0 : url.trim().length > 0);

  function toSecretOps(rows: SecretRow[]): SecretFieldOp[] {
    return rows
      .filter((r) => r.key.trim().length > 0)
      .map((r) =>
        r.mode === "keep"
          ? { action: "keep", key: r.key.trim() }
          : { action: "set", key: r.key.trim(), value: r.value },
      );
  }

  function handleSubmit() {
    if (!canSubmit) {
      return;
    }
    const args = argsText
      .trim()
      .split(/\s+/)
      .filter(Boolean);

    onSubmit(isEdit ? "Update MCP server" : "Add MCP server", name.trim(), {
      change: "upsert-mcp",
      input: {
        name: name.trim(),
        scope,
        project: scope === "user" ? null : project,
        transport,
        command: transport === "stdio" ? command.trim() : null,
        args: transport === "stdio" ? args : [],
        url: transport === "stdio" ? null : url.trim(),
        env: toSecretOps(envRows),
        headers: toSecretOps(headerRows),
        sourceEntityId: editingEntity?.id ?? null,
      },
    });
  }

  function SecretTable({
    label,
    rows,
    setRows,
  }: {
    label: string;
    rows: SecretRow[];
    setRows: React.Dispatch<React.SetStateAction<SecretRow[]>>;
  }) {
    return (
      <div className="border border-line bg-raised p-2">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-dim">{label}</span>
          <button
            type="button"
            onClick={() =>
              setRows((prev) => [...prev, { id: nextRowId(), key: "", mode: "set", value: "" }])
            }
            className="border border-line bg-bg px-2 py-0.5 text-fg hover:bg-fg hover:text-bg"
          >
            + ADD KEY
          </button>
        </div>
        {rows.length === 0 ? (
          <p className="text-[11px] text-dim">None configured.</p>
        ) : (
          <div className="space-y-1.5">
            {rows.map((row) => (
              <div key={row.id} className="flex flex-wrap items-center gap-1.5">
                <input
                  value={row.key}
                  readOnly={row.mode === "keep"}
                  onChange={(e) =>
                    setRows((prev) =>
                      prev.map((r) => (r.id === row.id ? { ...r, key: e.target.value } : r)),
                    )
                  }
                  placeholder="KEY_NAME"
                  spellCheck={false}
                  className="w-36 border border-line bg-bg px-2 py-0.5 text-xs text-fg"
                />
                {row.mode === "keep" ? (
                  <>
                    <span className="flex-1 border border-line bg-bg px-2 py-0.5 text-xs text-dim">
                      •••••• (KEEP EXISTING SECRET)
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setRows((prev) =>
                          prev.map((r) => (r.id === row.id ? { ...r, mode: "set", value: "" } : r)),
                        )
                      }
                      className="border border-line px-1.5 py-0.5 text-[11px] text-accent hover:bg-bg"
                    >
                      REPLACE
                    </button>
                  </>
                ) : (
                  <input
                    type="password"
                    value={row.value}
                    onChange={(e) =>
                      setRows((prev) =>
                        prev.map((r) => (r.id === row.id ? { ...r, value: e.target.value } : r)),
                      )
                    }
                    placeholder="value or ${ENV_VAR}"
                    autoComplete="off"
                    className="min-w-0 flex-1 border border-line bg-bg px-2 py-0.5 text-xs text-fg"
                  />
                )}
                <button
                  type="button"
                  onClick={() => setRows((prev) => prev.filter((r) => r.id !== row.id))}
                  className="border border-line px-1.5 py-0.5 text-[11px] text-danger hover:bg-danger hover:text-bg"
                >
                  REMOVE
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <Dialog title={isEdit ? `Edit MCP Server: ${editingEntity.name}` : "Add MCP Server"} onClose={onClose}>
      {loading ? (
        <p role="status" className="text-sm text-dim">
          [..] LOADING SERVER CONFIGURATION
        </p>
      ) : loadError ? (
        <div className="space-y-4">
          <p role="alert" className="text-sm text-danger">
            [ERR] {loadError}
          </p>
          <div className="flex justify-end">
            <ActionButton onClick={onClose}>CLOSE</ActionButton>
          </div>
        </div>
      ) : (
        <div className="space-y-3 text-xs">
          <ScopePicker
            scope={scope}
            onScope={setScope}
            project={project}
            onProject={setProject}
            projects={projects}
            allowProjectLocal
            labels={{
              user: "ALL PROJECTS (USER ~/.claude.json)",
              project: "SPECIFIC PROJECT (SHARED .mcp.json)",
              projectLocal: "SPECIFIC PROJECT (LOCAL PRIVATE)",
            }}
          />

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-dim">SERVER NAME *</span>
              <input
                value={name}
                readOnly={isEdit}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. postgres or github"
                spellCheck={false}
                autoFocus={!isEdit}
                className={`w-full border border-line bg-raised px-2 py-1 text-sm text-fg ${isEdit ? "opacity-75" : ""}`}
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-dim">TRANSPORT</span>
              <select
                value={transport}
                onChange={(e) => setTransport(e.target.value as McpTransport)}
                className="w-full border border-line bg-raised px-2 py-1.5 text-xs text-fg"
              >
                <option value="stdio">stdio (local command)</option>
                <option value="http">http (remote Streamable HTTP)</option>
                <option value="sse">sse (legacy Server-Sent Events)</option>
              </select>
            </label>
          </div>

          {transport === "stdio" ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="block">
                <span className="mb-1 block text-dim">COMMAND *</span>
                <input
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="npx / uvx / node"
                  spellCheck={false}
                  className="w-full border border-line bg-raised px-2 py-1 text-sm text-fg"
                />
              </label>
              <label className="block sm:col-span-2">
                <span className="mb-1 block text-dim">ARGUMENTS (SPACE SEPARATED)</span>
                <input
                  value={argsText}
                  onChange={(e) => setArgsText(e.target.value)}
                  placeholder="-y @modelcontextprotocol/server-filesystem C:\work"
                  spellCheck={false}
                  className="w-full border border-line bg-raised px-2 py-1 text-sm text-fg"
                />
              </label>
            </div>
          ) : (
            <label className="block">
              <span className="mb-1 block text-dim">SERVER URL *</span>
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://mcp.example.com/mcp"
                spellCheck={false}
                className="w-full border border-line bg-raised px-2 py-1 text-sm text-fg"
              />
            </label>
          )}

          {transport === "stdio" ? (
            <SecretTable label="ENVIRONMENT VARIABLES" rows={envRows} setRows={setEnvRows} />
          ) : (
            <SecretTable label="HTTP HEADERS" rows={headerRows} setRows={setHeaderRows} />
          )}

          <div className="flex justify-end gap-3 pt-2">
            <ActionButton onClick={onClose}>CANCEL</ActionButton>
            <ActionButton disabled={!canSubmit} onClick={handleSubmit}>
              {isEdit ? "REVIEW & UPDATE MCP" : "REVIEW & ADD MCP"}
            </ActionButton>
          </div>
        </div>
      )}
    </Dialog>
  );
}
