import { Download, ExternalLink, PackageCheck, Trash2, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { useWorkbench } from "../../app/workbench";
import { Badge, KindTile } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card, Eyebrow } from "../../components/ui/Card";
import { type CatalogItem, type Entity, errorText, openExternalUrl, type Scope } from "../../lib/api";
import { formatCompact, formatCount } from "../../lib/format";
import type { CreateTarget } from "../../lib/kinds";
import { extractProjects } from "../create/builders";
import { ScopePicker } from "../create/ScopePicker";
import { removalBlocked } from "../inventory/entityActions";
import { Markdown } from "../editors/Markdown";
import { destinationPath, sourceName } from "./catalog";
import { installsOf, placeOf, pluginIdOf, pluginInstalledAt } from "./installed";
import { useCatalogDetail } from "./useCatalog";

interface PluginPanelProps {
  item: CatalogItem;
  entities: Entity[];
  /** Where installs go by default: set when the catalog was opened from a project. */
  target: CreateTarget | null;
}

/**
 * One plugin of the catalog in full: what it is, what it runs on the machine,
 * where it is installed already, and where to install it. Installing is done
 * by the tool's own command, behind a plan like every other change.
 */
export function PluginPanel({ item, entities, target }: PluginPanelProps) {
  const bench = useWorkbench();
  const projects = useMemo(() => extractProjects(entities), [entities]);
  const projectNames = useMemo(() => new Map(projects.map((project) => [project.key, project.name])), [projects]);
  const { detail, loading, error } = useCatalogDetail(item);
  const [scope, setScope] = useState<Scope>(target?.scope ?? "user");
  const [project, setProject] = useState<string>(target?.project ?? projects[0]?.key ?? "");

  const pluginId = pluginIdOf(item);
  const plugin = detail?.plugin ?? null;
  const sourceUrl = detail?.sourceUrl ?? item.sourceUrl ?? null;
  const installs = useMemo(() => installsOf(item, entities), [item, entities]);
  const folder = scope === "user" ? null : (projects.find((option) => option.key === project)?.path ?? null);
  const here = pluginInstalledAt(installs, scope, folder);
  const ready = pluginId !== null && here === null && (scope === "user" || project !== "");

  async function openSource(url: string) {
    try {
      await openExternalUrl(url);
    } catch (failure) {
      bench.notify({ tone: "error", text: errorText(failure) });
    }
  }

  function install() {
    if (!ready || pluginId === null) {
      return;
    }
    bench.submitChange("Install plugin", item.name, {
      change: "install-plugin",
      provider: item.provider,
      pluginId,
      scope,
      project: scope === "user" ? null : project,
    });
  }

  const runsSomething = plugin !== null && (plugin.hooks.length > 0 || plugin.mcpServers.length > 0);
  const version = plugin?.version ?? item.version ?? null;
  const facts: [string, string][] = [
    ["Marketplace", plugin?.marketplace ?? item.author],
    // With no version of its own, a plugin is whatever its marketplace points at.
    ...(version ? [["Version", version] as [string, string]] : plugin?.commit ? [] : [["Version", "Follows its marketplace"] as [string, string]]),
    ...(plugin?.commit ? [["Pinned to", `commit ${plugin.commit.slice(0, 12)}`] as [string, string]] : []),
    ...(plugin?.author ? [["Author", plugin.author] as [string, string]] : []),
    ...(plugin?.license ? [["Licence", plugin.license] as [string, string]] : []),
  ];

  return (
    <Card label={`Catalog entry ${item.name}`} className="min-h-0 flex-[6]">
      <div className="shrink-0 border-b border-line p-4">
        <div className="flex items-start gap-3">
          <KindTile kind="plugin" size="lg" />
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] leading-snug font-semibold break-words">{item.name}</h2>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-dim">
              {item.version && <span>Version {item.version}</span>}
              {item.installs !== null && item.installs > 0 && (
                <span title={`${formatCount(item.installs)} installs`}>
                  {item.version ? "· " : ""}
                  {formatCompact(item.installs)} installs
                </span>
              )}
              <Badge tone="outline">{sourceName(item)}</Badge>
            </p>
          </div>
          {sourceUrl && (
            <Button size="sm" icon={ExternalLink} onClick={() => void openSource(sourceUrl)} title={`Open ${sourceUrl} in your browser`}>
              Source
            </Button>
          )}
        </div>
        {item.description && <p className="mt-3 text-[13px]">{item.description}</p>}
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-auto px-4 py-3" tabIndex={0} role="group" aria-label="Preview">
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13px]">
          {facts.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-xs leading-5 text-dim">{name}</dt>
              <dd className="break-words">{value}</dd>
            </div>
          ))}
        </dl>

        {loading ? (
          <div role="status" aria-label="Looking at the plugin's files" className="space-y-2">
            <div className="skeleton h-4 w-2/5" />
            <div className="skeleton h-3 w-full" />
            <div className="skeleton h-3 w-4/5" />
          </div>
        ) : error ? (
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-[13px] text-danger">
            Could not look at this plugin: {error}
          </p>
        ) : (
          plugin && (
            <>
              <section aria-label="What it runs on your machine">
                <Eyebrow className="mb-1.5">What it runs on your machine</Eyebrow>
                {!plugin.inspected ? null : runsSomething ? (
                  <div className="space-y-2">
                    {plugin.hooks.length > 0 && <RunList title="Hooks" lines={plugin.hooks} />}
                    {plugin.mcpServers.length > 0 && <RunList title="MCP servers" lines={plugin.mcpServers} />}
                  </div>
                ) : (
                  <p className="text-[13px]">No hooks and no MCP servers were found in its files.</p>
                )}
                {plugin.notes.length > 0 && (
                  <ul className="mt-2 space-y-1.5 rounded-lg bg-warn-soft px-3 py-2.5">
                    {plugin.notes.map((note) => (
                      <li key={note} className="flex gap-2 text-[13px]">
                        <TriangleAlert size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-warn" />
                        <span className="min-w-0 break-words">{note}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-1.5 text-xs text-dim">
                  Hooks and servers run with your permissions. The skills, subagents and commands a plugin brings are instructions for Claude; its README lists them.
                </p>
              </section>

              <section aria-label="README">
                <Eyebrow className="mb-1.5">README</Eyebrow>
                {detail?.content ? <Markdown text={detail.content} /> : <p className="text-[13px] text-dim">This plugin has no README to show.</p>}
              </section>
            </>
          )
        )}
      </div>

      <div className="shrink-0 space-y-2.5 border-t border-line bg-bg p-4">
        {installs.map((entity) => {
          const blocked = removalBlocked(entity, bench.tools);
          return (
            <div key={entity.id} className="flex items-center gap-2 rounded-lg bg-success-soft px-3 py-1.5 text-xs">
              <PackageCheck size={14} aria-hidden="true" className="shrink-0 text-success" />
              <span className="min-w-0 flex-1 truncate">
                <span className="font-medium text-success">Installed.</span> {placeOf(entity, projectNames)}
                {entity.status === "disabled" ? " · switched off" : ""}
                {typeof entity.attrs.version === "string" && entity.attrs.version ? ` · version ${entity.attrs.version}` : ""}
              </span>
              <Button size="sm" onClick={() => bench.showInList(entity)}>
                Open
              </Button>
              <Button size="sm" icon={Trash2} disabled={blocked !== null} title={blocked ?? undefined} onClick={() => bench.remove(entity)}>
                Uninstall…
              </Button>
            </div>
          );
        })}

        <ScopePicker
          compact
          label="Install to"
          scope={scope}
          onScope={setScope}
          project={project}
          onProject={setProject}
          projects={projects}
          allowProjectLocal
          paths={{
            user: destinationPath("plugin", "user", item.slug),
            project: destinationPath("plugin", "project", item.slug),
            "project-local": destinationPath("plugin", "project-local", item.slug),
          }}
        />
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <p className="min-w-48 flex-1 text-xs text-dim">
            {here
              ? "It is installed there already."
              : "Claude Code installs it with its own command. Nothing happens until you have reviewed the plan."}
          </p>
          <Button variant="primary" icon={Download} disabled={!ready} onClick={install}>
            {here ? "Installed here" : "Install plugin…"}
          </Button>
        </div>
      </div>
    </Card>
  );
}

function RunList({ title, lines }: { title: string; lines: string[] }) {
  return (
    <div>
      <p className="mb-1 text-xs font-medium">{title}</p>
      <ul className="space-y-1 rounded-lg border border-line bg-raised p-2.5 text-[12.5px] leading-relaxed">
        {lines.map((line) => (
          <li key={line} className="break-all whitespace-pre-wrap">
            {line}
          </li>
        ))}
      </ul>
    </div>
  );
}
