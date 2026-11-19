// The only place the UI talks to the Rust core.
//
// Types are generated from the Rust model by `cargo test` (ts-rs) into
// `./bindings`; do not edit them by hand.

import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Body } from "./bindings/Body";
import type { Inventory } from "./bindings/Inventory";

export type { Body } from "./bindings/Body";
export type { Diagnostic } from "./bindings/Diagnostic";
export type { DiskEntry } from "./bindings/DiskEntry";
export type { Entity } from "./bindings/Entity";
export type { Inventory } from "./bindings/Inventory";
export type { Kind } from "./bindings/Kind";
export type { Level } from "./bindings/Level";
export type { ProviderReport } from "./bindings/ProviderReport";
export type { Scope } from "./bindings/Scope";
export type { Status } from "./bindings/Status";

const OUTSIDE_APP = "agentropy has to run inside its desktop window to read your files.";

/** Scan every provider. Read-only: nothing on disk is changed. */
export async function scan(): Promise<Inventory> {
  if (isTauri()) {
    return invoke<Inventory>("scan");
  }
  if (import.meta.env.DEV) {
    // A plain browser has no access to the core; show sample data so the UI
    // can be developed and checked there.
    const { sampleInventory } = await import("./sample");
    return sampleInventory();
  }
  throw new Error(OUTSIDE_APP);
}

/** Load one item's content. The core masks secrets and refuses sensitive items. */
export async function readEntity(id: string): Promise<Body> {
  if (isTauri()) {
    return invoke<Body>("read_entity", { id });
  }
  if (import.meta.env.DEV) {
    const { sampleBody } = await import("./sample");
    return sampleBody(id);
  }
  throw new Error(OUTSIDE_APP);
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
