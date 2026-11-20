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
import type { McpEditDraft } from "./bindings/McpEditDraft";
import type { PendingPlan } from "./bindings/PendingPlan";
import type { Receipt } from "./bindings/Receipt";
import type { RestoreReport } from "./bindings/RestoreReport";
import type { SkillDiff } from "./bindings/SkillDiff";
import type { SkillExtraFile } from "./bindings/SkillExtraFile";
import type { TrashEntry } from "./bindings/TrashEntry";

export type { Body } from "./bindings/Body";
export type { CatalogCompanionFile } from "./bindings/CatalogCompanionFile";
export type { CatalogDetail } from "./bindings/CatalogDetail";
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
export type { ProviderReport } from "./bindings/ProviderReport";
export type { Receipt } from "./bindings/Receipt";
export type { RestoreReport } from "./bindings/RestoreReport";
export type { RuleTarget } from "./bindings/RuleTarget";
export type { Scope } from "./bindings/Scope";
export type { SecretFieldOp } from "./bindings/SecretFieldOp";
export type { SkillDiff } from "./bindings/SkillDiff";
export type { SkillExtraFile } from "./bindings/SkillExtraFile";
export type { Status } from "./bindings/Status";
export type { TrashEntry } from "./bindings/TrashEntry";

const OUTSIDE_APP = "agentropy has to run inside its desktop window to read your files.";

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

/** Load one item's content. The core masks secrets and refuses sensitive items. */
export function readEntity(id: string): Promise<Body> {
  return call("read_entity", { id }, (data) => data.sampleBody(id));
}

/** Switch editing on or off. It is off at every start. */
export function setEditing(enabled: boolean): Promise<boolean> {
  return call("set_editing", { enabled }, (data) => data.sampleSetEditing(enabled));
}

/** Work out what deleting an item would do. Changes nothing. */
export function planDelete(id: string): Promise<PendingPlan> {
  return call("plan_delete", { id }, (data) => data.samplePlanDelete(id));
}

/** Plan any create, edit, copy, promote, or delete operation without changing disk. */
export function planChange(change: Change): Promise<PendingPlan> {
  return call("plan_change", { change }, (data) => data.samplePlanChange(change));
}

/** Save an edited Markdown item directly with Trash backup and hash check. */
export function saveMarkdown(entityId: string, newText: string, expectedHash: string): Promise<Receipt> {
  return call("save_markdown", { entityId, newText, expectedHash }, (data) => data.sampleSaveMarkdown());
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

/** Search open web registries (`skills.sh`, `aitmpl.com`) and optionally live GitHub repositories. */
export function searchCatalog(
  kind: CatalogKind,
  query: string,
  includeGithub: boolean,
): Promise<CatalogSearchResult> {
  return call("search_catalog", { kind, query, includeGithub }, (data) =>
    data.sampleSearchCatalog(kind, query, includeGithub),
  );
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
  throw new Error("Open in Explorer requires the desktop app window.");
}

/** Open a scanned disk-usage folder in the OS file manager. */
export async function openDiskFolder(path: string): Promise<void> {
  if (isTauri()) {
    await invoke<void>("open_disk_folder", { path });
    return;
  }
  throw new Error("Open in Explorer requires the desktop app window.");
}

/** Carry out a plan the user was shown, identified by its id. */
export function applyPlan(planId: string, confirmation: string | null): Promise<Receipt> {
  return call("apply_plan", { planId, confirmation }, (data) => data.sampleApplyPlan(planId));
}

export function listTrash(): Promise<TrashEntry[]> {
  return call("list_trash", {}, (data) => data.sampleListTrash());
}

/** Put a trash entry back. Never overwrites what is there now. */
export function restoreTrash(id: string): Promise<RestoreReport> {
  return call("restore_trash", { id }, (data) => data.sampleRestoreTrash(id));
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
