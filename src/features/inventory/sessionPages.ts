// What has been read of a conversation, and how one more page is added to it.
// A conversation is read from its end (newest first) or from its start.

import type { SessionPage, SessionTurn } from "../../lib/api";

/** Which end of the conversation is read first, and so which exchange is shown first. */
export type Order = "newest" | "oldest";

/** What has been read of a conversation so far. */
export interface Loaded {
  /** The entries, oldest first, whichever end they were read from. */
  entries: SessionTurn[];
  /**
   * The place of `entries[0]`. Entries of the first page have the places
   * 0, 1, 2…; older ones put in front go below zero. An entry never changes
   * its place, so places can name entries while more is loaded.
   */
  firstPlace: number;
  /** Where the page in front of what is read ends. Null when the start is read. */
  olderBefore: number | null;
  /** Where the page after what is read starts. Null when the end is read. */
  newerFrom: number | null;
  totalBytes: number;
  masked: boolean;
  skippedLines: number;
}

/** The first page of a conversation. */
export function firstPage(page: SessionPage, order: Order): Loaded {
  return {
    entries: page.turns,
    firstPlace: 0,
    olderBefore: order === "newest" && page.offset > 0 ? page.offset : null,
    newerFrom: order === "oldest" ? page.nextOffset : null,
    totalBytes: page.totalBytes,
    masked: page.masked,
    skippedLines: page.skippedLines,
  };
}

/** One more page: put in front when reading from the end, added at the end otherwise. */
export function morePages(before: Loaded, page: SessionPage, order: Order): Loaded {
  const shared = {
    totalBytes: page.totalBytes,
    masked: before.masked || page.masked,
    skippedLines: before.skippedLines + page.skippedLines,
  };
  if (order === "newest") {
    return {
      ...shared,
      entries: [...page.turns, ...before.entries],
      firstPlace: before.firstPlace - page.turns.length,
      olderBefore: page.offset > 0 ? page.offset : null,
      newerFrom: before.newerFrom,
    };
  }
  return {
    ...shared,
    entries: [...before.entries, ...page.turns],
    firstPlace: before.firstPlace,
    olderBefore: before.olderBefore,
    newerFrom: page.nextOffset,
  };
}

/** Where the next page is asked for, or null when everything in that direction is read. */
export function nextCursor(loaded: Loaded, order: Order): number | null {
  return order === "newest" ? loaded.olderBefore : loaded.newerFrom;
}

/** How much of the transcript is read, in whole percent, or null when all of it is. */
export function readShare(loaded: Loaded, order: Order): number | null {
  const cursor = nextCursor(loaded, order);
  if (cursor === null || loaded.totalBytes <= 0) {
    return null;
  }
  const read = order === "newest" ? loaded.totalBytes - cursor : cursor;
  return Math.min(99, Math.max(0, Math.floor((read / loaded.totalBytes) * 100)));
}
