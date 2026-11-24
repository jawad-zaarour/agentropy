// Whether a catalog entry is already installed, and where. Pure: no React,
// no DOM (the small memory of hook commands at the end is the one exception,
// and it works without a browser).

import type { CatalogItem, Entity, Scope } from "../../lib/api";

/** The last part of a path, with either kind of slash. */
function pathLeaf(path: string): string {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
}

const PLUGIN_ID_PREFIX = "plugin:";

/** The id a tool lists a plugin under (`name@marketplace`), from its catalog entry. */
export function pluginIdOf(item: CatalogItem): string | null {
  if (item.kind !== "plugin" || !item.id.startsWith(PLUGIN_ID_PREFIX)) {
    return null;
  }
  // `plugin:<provider>:<name>@<marketplace>`
  const id = item.id.slice(item.id.indexOf(":", PLUGIN_ID_PREFIX.length) + 1);
  return id.includes("@") ? id : null;
}

function squeezed(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Whether an installed hook runs the command of a catalog hook. The lists
 * keep a long command cut short (ending in "…"); what is there is compared.
 */
export function sameCommand(installed: string, fromCatalog: string): boolean {
  const mine = squeezed(installed);
  const theirs = squeezed(fromCatalog);
  if (mine === "" || theirs === "") {
    return false;
  }
  if (mine.endsWith("…")) {
    const shown = mine.slice(0, -1).trimEnd();
    return shown.length >= 20 && theirs.startsWith(shown);
  }
  return mine === theirs;
}

const SCRIPT = "(?:py|sh|bash|zsh|js|mjs|cjs|ts|rb|pl|php|ps1)";

/**
 * Whether a command runs the script a catalog hook is named after
 * (`…/dangerous-command-blocker.py` for the hook `dangerous-command-blocker`).
 * This still holds after the user changed how the script is started, say
 * `python3` to `python`.
 */
export function runsScriptOf(command: string, slug: string): boolean {
  if (slug === "") {
    return false;
  }
  const name = slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[\\\\/\\s"'])${name}\\.${SCRIPT}(?![\\w.-])`, "i").test(command);
}

/** A hook of the user's own: not one a plugin or the organisation provides. */
function ownHook(entity: Entity): boolean {
  return entity.kind === "hook" && (entity.scope === "user" || entity.scope === "project" || entity.scope === "project-local");
}

/**
 * The installed items a catalog entry stands for.
 *
 * - A skill or a subagent is installed under its name.
 * - A plugin is installed under the id the tool lists it by; one plugin can
 *   be installed in several places, and each is an item.
 * - A hook has no name of its own. It is recognised by the script it runs,
 *   which the catalog names after the hook, or by its command when the
 *   command is known (`command`: the entry has been opened).
 */
export function installsOf(item: CatalogItem, entities: Entity[], command: string | null = null): Entity[] {
  if (item.kind === "plugin") {
    const id = pluginIdOf(item);
    return id === null ? [] : entities.filter((entity) => entity.kind === "plugin" && entity.attrs.pluginId === id);
  }
  if (item.kind === "hook") {
    return entities.filter((entity) => {
      if (!ownHook(entity)) {
        return false;
      }
      const action = typeof entity.attrs.action === "string" ? entity.attrs.action : "";
      return runsScriptOf(action, item.slug) || (command !== null && sameCommand(action, command));
    });
  }
  const slug = item.slug.toLowerCase();
  return entities.filter((entity) => entity.kind === item.kind && entity.name.toLowerCase() === slug);
}

/** The same folder, however it is written. */
function sameFolder(a: string, b: string): boolean {
  const plain = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return plain(a) === plain(b);
}

/**
 * The install of a plugin at one place: Global, or one scope of the project
 * in `projectFolder`. A plugin can be installed for every project and for one
 * project at the same time; each is an install of its own.
 */
export function pluginInstalledAt(installs: Entity[], scope: Scope, projectFolder: string | null): Entity | null {
  const wanted = scope === "user" ? "user" : scope === "project" ? "project" : "local";
  return (
    installs.find((entity) => {
      const installed = typeof entity.attrs.installScope === "string" ? entity.attrs.installScope : "user";
      if (installed !== wanted) {
        return false;
      }
      if (wanted === "user") {
        return true;
      }
      return projectFolder !== null && typeof entity.attrs.projectPath === "string" && sameFolder(entity.attrs.projectPath, projectFolder);
    }) ?? null
  );
}

/** Where an installed item is, in a word or two: "Global", a project's name. */
export function placeOf(entity: Entity, projectNames: ReadonlyMap<string, string>): string {
  if (entity.kind === "plugin") {
    const folder = typeof entity.attrs.projectPath === "string" ? pathLeaf(entity.attrs.projectPath) : "";
    switch (entity.attrs.installScope) {
      case "project":
        return folder || "a project";
      case "local":
        return folder ? `${folder}, only you` : "a project, only you";
      case "synced":
        return "your account";
      case "managed":
        return "your organisation";
      default:
        return "Global";
    }
  }
  const project = entity.project === null ? "" : (projectNames.get(entity.project) ?? "");
  switch (entity.scope) {
    case "user":
      return "Global";
    case "project":
      return project || "a project";
    case "project-local":
      return project ? `${project}, only you` : "a project, only you";
    case "plugin":
      return "a plugin";
    case "managed":
    case "builtin":
      return "your organisation";
    default:
      return project || "elsewhere";
  }
}

/**
 * What the "Installed" mark of a catalog entry says: where it is, or in how
 * many places. Null when it is not installed.
 */
export function installedLabel(installs: Entity[], projectNames: ReadonlyMap<string, string>): { label: string; places: string[] } | null {
  if (installs.length === 0) {
    return null;
  }
  const places = [...new Set(installs.map((entity) => placeOf(entity, projectNames)))];
  return { label: places.length === 1 ? `Installed · ${places[0]}` : `Installed · ${places.length} places`, places };
}

// ---- the commands of hooks that were opened ------------------------------------
//
// The catalog's list does not carry a hook's command: it comes with the entry
// when the entry is opened. It is remembered, so that a hook installed from
// here keeps its mark in the list the next time the catalog is shown.

const STORE_KEY = "agentropy.hookCommands";
const MOST_REMEMBERED = 300;
let remembered: Map<string, string> | null = null;

function load(): Map<string, string> {
  if (remembered === null) {
    remembered = new Map();
    try {
      const saved: unknown = JSON.parse(globalThis.localStorage?.getItem(STORE_KEY) ?? "[]");
      if (Array.isArray(saved)) {
        for (const pair of saved) {
          if (Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string") {
            remembered.set(pair[0], pair[1]);
          }
        }
      }
    } catch {
      // Nothing remembered: the marks come back as entries are opened.
    }
  }
  return remembered;
}

/** The command of a catalog hook, when the entry was opened before. */
export function knownHookCommand(itemId: string): string | null {
  return load().get(itemId) ?? null;
}

/** Remember the command of a catalog hook that was just opened. */
export function rememberHookCommand(itemId: string, command: string): void {
  const known = load();
  if (known.get(itemId) === command) {
    return;
  }
  known.delete(itemId);
  known.set(itemId, command);
  while (known.size > MOST_REMEMBERED) {
    const oldest = known.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    known.delete(oldest);
  }
  try {
    globalThis.localStorage?.setItem(STORE_KEY, JSON.stringify([...known]));
  } catch {
    // Kept for this run only.
  }
}
