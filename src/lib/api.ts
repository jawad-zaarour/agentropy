// The only place the UI talks to the Rust core.
//
// Types are generated from the Rust model by `cargo test` (ts-rs) into
// `./bindings`; do not edit them by hand.

import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Body } from "./bindings/Body";
import type { Inventory } from "./bindings/Inventory";
import type { PendingPlan } from "./bindings/PendingPlan";
import type { Receipt } from "./bindings/Receipt";
import type { RestoreReport } from "./bindings/RestoreReport";
import type { TrashEntry } from "./bindings/TrashEntry";

export type { Body } from "./bindings/Body";
export type { ChangePlan } from "./bindings/ChangePlan";
export type { Diagnostic } from "./bindings/Diagnostic";
export type { DiskEntry } from "./bindings/DiskEntry";
export type { Entity } from "./bindings/Entity";
export type { Inventory } from "./bindings/Inventory";
export type { Kind } from "./bindings/Kind";
export type { Level } from "./bindings/Level";
export type { PendingPlan } from "./bindings/PendingPlan";
export type { ProviderReport } from "./bindings/ProviderReport";
export type { Receipt } from "./bindings/Receipt";
export type { RestoreReport } from "./bindings/RestoreReport";
export type { Scope } from "./bindings/Scope";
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
