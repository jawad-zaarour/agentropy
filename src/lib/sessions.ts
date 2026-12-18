// What is known about a session that more than one screen needs.

import type { Entity } from "./api";

/**
 * Whether a tool has the session open now: the tool says so (`openNow`: Claude Code's record of
 * its running sessions, agy's lock on the conversation), or its transcript is still being written.
 */
export function isOpenNow(entity: Entity): boolean {
  return entity.kind === "session" && (entity.attrs.openNow === true || entity.attrs.stillBeingWritten === true);
}
