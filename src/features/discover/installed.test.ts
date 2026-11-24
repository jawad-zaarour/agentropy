import { describe, expect, it } from "vitest";
import type { CatalogItem, CatalogKind, Entity, Kind, Scope } from "../../lib/api";
import { installedLabel, installsOf, placeOf, pluginIdOf, pluginInstalledAt, runsScriptOf, sameCommand } from "./installed";

function entry(kind: CatalogKind, slug: string, id = `aitmpl:${kind}s:${slug}`): CatalogItem {
  return {
    id,
    kind,
    name: slug,
    slug,
    description: "",
    author: "davila7/claude-code-templates",
    category: "",
    installs: null,
    tags: [],
    source: kind === "plugin" ? "marketplace" : "web-registry",
    sourceUrl: null,
    downloadUrl: null,
    content: null,
    hookPreset: null,
    provider: "claude",
    version: null,
  };
}

let serial = 0;
function local(kind: Kind, name: string, scope: Scope, project: string | null, attrs: Record<string, unknown> = {}): Entity {
  serial += 1;
  return {
    id: `${kind}:${serial}`,
    provider: "claude",
    kind,
    scope,
    name,
    description: null,
    source: { path: "x", pointer: null },
    project,
    consumers: [],
    status: "active",
    sizeBytes: 0,
    modifiedMs: 0,
    sensitive: false,
    attrs,
  };
}

const hook = (scope: Scope, project: string | null, action: string) => local("hook", "PreToolUse [Bash]", scope, project, { action });
const PROJECTS = new Map([
  ["c:/work/app", "app"],
  ["c:/work/web", "web"],
]);

describe("a command and the script a catalog hook is named after", () => {
  it("recognises the script however it is started", () => {
    for (const command of [
      "python3 .claude/hooks/dangerous-command-blocker.py",
      // Changed by the user so that it runs on their machine.
      "python .claude/hooks/dangerous-command-blocker.py",
      'python "$CLAUDE_PROJECT_DIR"/.claude/hooks/dangerous-command-blocker.py',
      "py -3 C:\\work\\app\\.claude\\hooks\\dangerous-command-blocker.py",
      'bash "$HOME/.claude/hooks/dangerous-command-blocker.sh" --strict',
      "dangerous-command-blocker.py",
      "DANGEROUS-COMMAND-BLOCKER.PY",
    ]) {
      expect(runsScriptOf(command, "dangerous-command-blocker"), command).toBe(true);
    }
  });

  it("does not take another script for it", () => {
    for (const command of [
      "python3 .claude/hooks/command-blocker.py",
      "python3 .claude/hooks/dangerous-command-blocker-v2.py",
      "python3 .claude/hooks/my-dangerous-command-blocker.py",
      "python3 .claude/hooks/dangerous-command-blocker.py.bak",
      "echo dangerous-command-blocker",
      "cat dangerous-command-blocker.txt",
      "",
    ]) {
      expect(runsScriptOf(command, "dangerous-command-blocker"), command).toBe(false);
    }
    expect(runsScriptOf("python3 x.py", "")).toBe(false);
    // A name is taken as it is written, not as a pattern.
    expect(runsScriptOf("bash aXb.sh", "a.b")).toBe(false);
    expect(runsScriptOf("bash a.b.sh", "a.b")).toBe(true);
  });
});

describe("the same command", () => {
  it("is the same text, whatever the spacing", () => {
    expect(sameCommand("npx prettier --write .", "npx  prettier   --write .\n")).toBe(true);
    expect(sameCommand("npx prettier --write .", "npx prettier --check .")).toBe(false);
    expect(sameCommand("", "")).toBe(false);
    expect(sameCommand("echo", "")).toBe(false);
  });

  it("compares what is there of a command the list cut short", () => {
    const long = `if [[ "$CLAUDE_TOOL_NAME" == "Edit" ]]; then npx prettier --write "$CLAUDE_TOOL_FILE_PATH"; fi; echo ${"x".repeat(700)}`;
    expect(sameCommand(`${long.slice(0, 600)}…`, long)).toBe(true);
    expect(sameCommand(`${long.slice(0, 600)}…`, long.replace("prettier", "eslint"))).toBe(false);
    // Too little is left to tell.
    expect(sameCommand("npx…", "npx prettier")).toBe(false);
  });
});

describe("what is installed of a catalog entry", () => {
  const entities: Entity[] = [
    local("skill", "code-review", "user", null),
    local("skill", "Code-Review", "project", "c:/work/app"),
    local("skill", "code-review-extra", "user", null),
    local("agent", "code-review", "user", null),
    local("agent", "python-pro", "project", "c:/work/web"),
    hook("user", null, "python .claude/hooks/secret-scanner.py"),
    hook("project", "c:/work/app", "python3 .claude/hooks/dangerous-command-blocker.py"),
    hook("project-local", "c:/work/web", "npx prettier --write ."),
    // A hook a plugin brings is not one the user installed from the catalog.
    hook("plugin", null, "python3 ${CLAUDE_PLUGIN_ROOT}/hooks/secret-scanner.py"),
    local("plugin", "superpowers", "user", null, { pluginId: "superpowers@official", installScope: "user" }),
    local("plugin", "superpowers", "user", null, { pluginId: "superpowers@official", installScope: "project", projectPath: "C:\\work\\app" }),
    local("plugin", "superpowers", "user", null, { pluginId: "superpowers@community", installScope: "user" }),
  ];
  const names = (found: Entity[]) => found.map((entity) => `${entity.kind}/${entity.scope}/${entity.project ?? "-"}`);

  it("finds a skill or a subagent by its name, in every place it is in", () => {
    expect(names(installsOf(entry("skill", "code-review"), entities))).toEqual(["skill/user/-", "skill/project/c:/work/app"]);
    expect(names(installsOf(entry("agent", "code-review"), entities))).toEqual(["agent/user/-"]);
    expect(installsOf(entry("agent", "python-pro"), entities)).toHaveLength(1);
    expect(installsOf(entry("skill", "python-pro"), entities)).toEqual([]);
    expect(installsOf(entry("skill", "review"), entities)).toEqual([]);
  });

  it("finds a hook by the script it runs", () => {
    expect(names(installsOf(entry("hook", "secret-scanner"), entities))).toEqual(["hook/user/-"]);
    expect(names(installsOf(entry("hook", "dangerous-command-blocker"), entities))).toEqual(["hook/project/c:/work/app"]);
    expect(installsOf(entry("hook", "format-on-edit"), entities)).toEqual([]);
  });

  it("finds a hook without a script by its command, once the command is known", () => {
    const format = entry("hook", "format-on-edit");
    expect(installsOf(format, entities)).toEqual([]);
    expect(names(installsOf(format, entities, "npx prettier --write ."))).toEqual(["hook/project-local/c:/work/web"]);
    expect(installsOf(format, entities, "npx eslint --fix .")).toEqual([]);
  });

  it("finds a plugin by the id the tool lists it under, once per place", () => {
    const superpowers = entry("plugin", "superpowers", "plugin:claude:superpowers@official");
    expect(pluginIdOf(superpowers)).toBe("superpowers@official");
    expect(installsOf(superpowers, entities)).toHaveLength(2);
    expect(installsOf(entry("plugin", "superpowers", "plugin:claude:superpowers@community"), entities)).toHaveLength(1);
    expect(installsOf(entry("plugin", "superpowers", "plugin:claude:superpowers@elsewhere"), entities)).toEqual([]);
    // An entry that is not a plugin of a tool has no plugin id.
    expect(pluginIdOf(entry("skill", "superpowers"))).toBeNull();
    expect(pluginIdOf(entry("plugin", "odd", "plugin:claude:no-marketplace"))).toBeNull();
    expect(installsOf(entry("plugin", "odd", "something-else"), entities)).toEqual([]);
  });

  it("says where a plugin is installed, place by place", () => {
    const installs = installsOf(entry("plugin", "superpowers", "plugin:claude:superpowers@official"), entities);
    expect(pluginInstalledAt(installs, "user", null)).toBe(installs[0]);
    expect(pluginInstalledAt(installs, "project", "c:/work/app/")).toBe(installs[1]);
    expect(pluginInstalledAt(installs, "project", "C:\\WORK\\APP")).toBe(installs[1]);
    expect(pluginInstalledAt(installs, "project", "c:/work/web")).toBeNull();
    expect(pluginInstalledAt(installs, "project-local", "c:/work/app")).toBeNull();
    expect(pluginInstalledAt(installs, "project", null)).toBeNull();
    expect(pluginInstalledAt([], "user", null)).toBeNull();
  });
});

describe("the words of the Installed mark", () => {
  it("names the place when there is one", () => {
    expect(installedLabel([local("skill", "x", "user", null)], PROJECTS)).toEqual({ label: "Installed · Global", places: ["Global"] });
    expect(installedLabel([local("skill", "x", "project", "c:/work/app")], PROJECTS)?.label).toBe("Installed · app");
    expect(installedLabel([hook("project-local", "c:/work/web", "x")], PROJECTS)?.label).toBe("Installed · web, only you");
    expect(installedLabel([], PROJECTS)).toBeNull();
  });

  it("counts the places when there are several", () => {
    const mark = installedLabel([local("skill", "x", "user", null), local("skill", "x", "project", "c:/work/app"), local("skill", "x", "project", "c:/work/web")], PROJECTS);
    expect(mark).toEqual({ label: "Installed · 3 places", places: ["Global", "app", "web"] });
    // Two installs in one place are one place.
    expect(installedLabel([local("skill", "x", "user", null), local("skill", "x", "user", null)], PROJECTS)?.label).toBe("Installed · Global");
  });

  it("puts every kind of place into plain words", () => {
    expect(placeOf(local("skill", "x", "plugin", null), PROJECTS)).toBe("a plugin");
    expect(placeOf(local("skill", "x", "managed", null), PROJECTS)).toBe("your organisation");
    expect(placeOf(local("skill", "x", "project", "c:/unknown"), PROJECTS)).toBe("a project");
    const plugin = (attrs: Record<string, unknown>) => placeOf(local("plugin", "p", "user", null, attrs), PROJECTS);
    expect(plugin({ installScope: "user" })).toBe("Global");
    expect(plugin({})).toBe("Global");
    expect(plugin({ installScope: "project", projectPath: "C:\\work\\app" })).toBe("app");
    expect(plugin({ installScope: "project", projectPath: "/home/me/code/web/" })).toBe("web");
    expect(plugin({ installScope: "local", projectPath: "C:\\work\\app" })).toBe("app, only you");
    expect(plugin({ installScope: "project" })).toBe("a project");
    expect(plugin({ installScope: "synced" })).toBe("your account");
    expect(plugin({ installScope: "managed" })).toBe("your organisation");
  });
});
