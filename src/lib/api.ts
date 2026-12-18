// The only place the UI talks to the Rust core.
//
// Types are generated from the Rust model by `cargo test` (ts-rs) into
// `./bindings`; do not edit them by hand.

import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Body } from "./bindings/Body";
import type { CatalogCompanionFile } from "./bindings/CatalogCompanionFile";
import type { CatalogDetail } from "./bindings/CatalogDetail";
import type { CatalogItem } from "./bindings/CatalogItem";
import type { CatalogKind } from "./bindings/CatalogKind";
import type { CatalogSearchResult } from "./bindings/CatalogSearchResult";
import type { Change } from "./bindings/Change";
import type { DuplicateSkillGroup } from "./bindings/DuplicateSkillGroup";
import type { Inventory } from "./bindings/Inventory";
import type { HookInput } from "./bindings/HookInput";
import type { McpEditDraft } from "./bindings/McpEditDraft";
import type { PendingPlan } from "./bindings/PendingPlan";
import type { Opened } from "./bindings/Opened";
import type { Receipt } from "./bindings/Receipt";
import type { RestoreReport } from "./bindings/RestoreReport";
import type { SessionPage } from "./bindings/SessionPage";
import type { SkillDiff } from "./bindings/SkillDiff";
import type { SkillExtraFile } from "./bindings/SkillExtraFile";
import type { TrashEntry } from "./bindings/TrashEntry";

export type { Body } from "./bindings/Body";
export type { Opened } from "./bindings/Opened";
export type { CatalogCompanionFile } from "./bindings/CatalogCompanionFile";
export type { CatalogDetail } from "./bindings/CatalogDetail";
export type { CatalogHookFile } from "./bindings/CatalogHookFile";
export type { CatalogItem } from "./bindings/CatalogItem";
export type { CatalogKind } from "./bindings/CatalogKind";
export type { CatalogSearchResult } from "./bindings/CatalogSearchResult";
export type { CatalogSource } from "./bindings/CatalogSource";
export type { Change } from "./bindings/Change";
export type { ChangePlan } from "./bindings/ChangePlan";
export type { Diagnostic } from "./bindings/Diagnostic";
export type { DiskEntry } from "./bindings/DiskEntry";
export type { DuplicateKind } from "./bindings/DuplicateKind";
export type { DuplicateSkillGroup } from "./bindings/DuplicateSkillGroup";
export type { DuplicateSkillMember } from "./bindings/DuplicateSkillMember";
export type { Entity } from "./bindings/Entity";
export type { HookFile } from "./bindings/HookFile";
export type { HookHandlerType } from "./bindings/HookHandlerType";
export type { HookInput } from "./bindings/HookInput";
export type { Inventory } from "./bindings/Inventory";
export type { Kind } from "./bindings/Kind";
export type { Level } from "./bindings/Level";
export type { McpEditDraft } from "./bindings/McpEditDraft";
export type { McpSecretKey } from "./bindings/McpSecretKey";
export type { McpServerInput } from "./bindings/McpServerInput";
export type { McpTransport } from "./bindings/McpTransport";
export type { PendingPlan } from "./bindings/PendingPlan";
export type { PluginDetail } from "./bindings/PluginDetail";
export type { ProviderReport } from "./bindings/ProviderReport";
export type { Receipt } from "./bindings/Receipt";
export type { RestoreReport } from "./bindings/RestoreReport";
export type { RuleTarget } from "./bindings/RuleTarget";
export type { Scope } from "./bindings/Scope";
export type { SecretFieldOp } from "./bindings/SecretFieldOp";
export type { SessionPage } from "./bindings/SessionPage";
export type { SessionTurn } from "./bindings/SessionTurn";
export type { TurnRole } from "./bindings/TurnRole";
export type { TurnTokens } from "./bindings/TurnTokens";
export type { SkillDiff } from "./bindings/SkillDiff";
export type { SkillExtraFile } from "./bindings/SkillExtraFile";
export type { Status } from "./bindings/Status";
export type { TrashEntry } from "./bindings/TrashEntry";

const OUTSIDE_APP = "agentropy has to run inside its desktop window to read your files.";
const NEEDS_DESKTOP = "Opening a folder needs the desktop app. This is the browser preview with sample data.";

type Sample = typeof import("./sample");

/**
 * Call a core command. Outside the desktop window (plain `npm run dev` in a
 * browser) the core is not there, so development builds answer from built-in
 * sample data instead. Production builds never do.
 */
async function call<T>(command: string, args: Record<string, unknown>, sample: (data: Sample) => T): Promise<T> {
  if (isTauri()) {
    return invoke<T>(command, args);
  }
  if (import.meta.env.DEV) {
    return sample(await import("./sample"));
  }
  throw new Error(OUTSIDE_APP);
}

/** Scan every provider. Reads only. */
export function scan(): Promise<Inventory> {
  return call("scan", {}, (data) => data.sampleInventory());
}

/**
 * A short text that changes when something a scan reads was changed on disk.
 * Cheap: sizes and times only. Compared with the one taken at the last scan
 * to notice edits made by Claude Code or an editor behind the app's back.
 */
export function diskFingerprint(): Promise<string> {
  return call("disk_fingerprint", {}, () => "sample");
}

/** Load one item's content. The core masks secrets and refuses sensitive items. */
export function readEntity(id: string): Promise<Body> {
  return call("read_entity", { id }, (data) => data.sampleBody(id));
}

/**
 * One page of a session's conversation, from a byte offset of its transcript
 * (0 for the start, then each page's `nextOffset`). The core shortens tool
 * calls and masks what it recognises as a secret.
 */
export function readSession(id: string, offset: number): Promise<SessionPage> {
  return call("read_session", { id, offset }, (data) => data.sampleReadSession(id, offset));
}

/**
 * The page of a session's conversation that ends at `before` bytes into its
 * transcript, or at its end for `null`: the newest part first. The page holds
 * whole answers. Its `offset` is where it starts, and so the `before` of the
 * page in front of it; at zero there is none.
 */
export function readSessionBefore(id: string, before: number | null): Promise<SessionPage> {
  return call("read_session_before", { id, before }, (data) => data.sampleReadSessionBefore(id, before));
}

/** Switch editing on or off. It is off at every start. */
export function setEditing(enabled: boolean): Promise<boolean> {
  return call("set_editing", { enabled }, (data) => data.sampleSetEditing(enabled));
}

/**
 * Work out what deleting an item would do. Changes nothing. For a project,
 * `provider` names the tool whose records to remove; without it, every tool's.
 */
export function planDelete(id: string, provider: string | null = null): Promise<PendingPlan> {
  return call("plan_delete", { id, provider }, (data) => data.samplePlanDelete(id, provider));
}

/** Plan any create, edit, copy, promote, or delete operation without changing disk. */
export function planChange(change: Change): Promise<PendingPlan> {
  return call("plan_change", { change }, (data) => data.samplePlanChange(change));
}

/** Save an edited Markdown item directly with Trash backup and hash check. */
export function saveMarkdown(entityId: string, newText: string, expectedHash: string): Promise<Receipt> {
  return call("save_markdown", { entityId, newText, expectedHash }, (data) => data.sampleSaveMarkdown(entityId, newText));
}

/** Find duplicated and conflicting skills across projects. */
export function findDuplicateSkills(): Promise<DuplicateSkillGroup[]> {
  return call("find_duplicate_skills", {}, (data) => data.sampleFindDuplicateSkills());
}

/** Compute a line-by-line diff between two skills. */
export function diffSkills(leftId: string, rightId: string): Promise<SkillDiff> {
  return call("diff_skills", { leftId, rightId }, (data) => data.sampleDiffSkills(leftId, rightId));
}

/** Load UI-safe editable fields (with secrets masked) for an MCP server. */
export function getMcpEditDraft(id: string): Promise<McpEditDraft> {
  return call("get_mcp_edit_draft", { id }, (data) => data.sampleGetMcpEditDraft(id));
}

/**
 * What the edit form of a hook starts from: its command or prompt whole, and
 * an address with its secrets masked. Refused when the settings file changed
 * since the scan, and for hooks that are not the user's to change.
 */
export function getHookEditDraft(id: string): Promise<HookInput> {
  return call("get_hook_edit_draft", { id }, (data) => data.sampleGetHookEditDraft(id));
}

/** Search open web registries (`skills.sh`, `aitmpl.com`) and optionally live GitHub repositories. */
export function searchCatalog(
  kind: CatalogKind,
  query: string,
  includeGithub: boolean,
  /** Search only what is already in memory: nothing is fetched. This is what keeps up with typing. */
  atHand: boolean = false,
): Promise<CatalogSearchResult> {
  return call("search_catalog", { kind, query, includeGithub, atHand }, (data) =>
    data.sampleSearchCatalog(kind, query, includeGithub),
  );
}

/** The most-installed items of a kind in the open registry: what the catalog lists before a search. */
export function popularCatalog(kind: CatalogKind): Promise<CatalogSearchResult> {
  return call("popular_catalog", { kind }, (data) => data.samplePopularCatalog(kind));
}

/** Fetch raw Markdown or parsed Hook details for a selected catalog item before installing. */
export function fetchCatalogDetail(item: CatalogItem): Promise<CatalogDetail> {
  return call("fetch_catalog_detail", { item }, (data) => data.sampleFetchCatalogDetail(item));
}

/** Fetch a single companion file inside a skill folder (`references/*.md`, etc.) for preview. */
export function fetchCompanionPreview(downloadUrl: string): Promise<string> {
  return call("fetch_companion_preview", { downloadUrl }, (data) => data.sampleFetchCompanionPreview(downloadUrl));
}

/** Download all companion files inside a skill folder right before building the install plan. */
export function fetchSkillCompanions(files: CatalogCompanionFile[]): Promise<SkillExtraFile[]> {
  return call("fetch_skill_companions", { files }, (data) => data.sampleFetchSkillCompanions(files));
}

/** Open an allowlisted HTTPS source URL in the user's default system browser. */
export async function openExternalUrl(url: string): Promise<void> {
  if (isTauri()) {
    await invoke<void>("open_external_url", { url });
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

/** Reveal a scanned entity's file or folder in the OS file manager (Windows Explorer / Finder). */
export async function revealInExplorer(id: string): Promise<void> {
  if (isTauri()) {
    await invoke<void>("reveal_in_explorer", { id });
    return;
  }
  throw new Error(NEEDS_DESKTOP);
}

/**
 * Open a terminal in a session's folder that resumes it in its own tool
 * (`claude --resume <id>`, `codex resume <id>`, `agy --conversation <id>`).
 */
export async function resumeSession(id: string): Promise<Opened> {
  if (isTauri()) {
    return invoke<Opened>("resume_session", { id });
  }
  throw new Error("Resuming a session needs the desktop app. This is the browser preview with sample data.");
}

/** Open a scanned disk-usage folder in the OS file manager. */
export async function openDiskFolder(path: string): Promise<void> {
  if (isTauri()) {
    await invoke<void>("open_disk_folder", { path });
    return;
  }
  throw new Error(NEEDS_DESKTOP);
}

/** Carry out a plan the user was shown, identified by its id. */
export function applyPlan(planId: string, confirmation: string | null): Promise<Receipt> {
  return call("apply_plan", { planId, confirmation }, (data) => data.sampleApplyPlan(planId));
}

export function listTrash(): Promise<TrashEntry[]> {
  return call("list_trash", {}, (data) => data.sampleListTrash());
}

/**
 * Put a trash entry back. Nothing is overwritten: an item whose place is
 * taken stays in the trash, unless `replace` is set. Then what is in its
 * place is moved to the trash first, which is how a save is undone.
 */
export function restoreTrash(id: string, replace = false): Promise<RestoreReport> {
  return call("restore_trash", { id, replace }, (data) => data.sampleRestoreTrash(id, replace));
}

/** Remove a trash entry for good. */
export function deleteTrash(id: string): Promise<void> {
  return call("delete_trash", { id }, (data) => data.sampleDeleteTrash(id));
}

/** Tauri rejects with a plain string; normalise whatever was thrown to text. */
export function errorText(error: unknown): string {
  if (typeof error === "string") {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "Something went wrong.";
}
