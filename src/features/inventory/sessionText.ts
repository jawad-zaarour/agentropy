// The few words of the session reader that are worked out from what an entry holds.

import type { TurnTokens } from "../../lib/api";
import { formatCompact, formatCount, plural } from "../../lib/format";

/**
 * What the model used, in a few words: the tokens it wrote, and the tokens
 * it was sent. Every response is sent the conversation so far, most of it
 * from the cache, so what is read adds up fast over a long answer.
 */
export function tokensText(tokens: TurnTokens): string {
  const read = tokens.input + tokens.cacheRead + tokens.cacheWrite;
  const written = tokens.output < 100_000 ? plural(tokens.output, "token") : `${formatCompact(tokens.output)} tokens`;
  if (read <= 0) {
    return `${written} written`;
  }
  const amount = read < 100_000 ? formatCount(read) : formatCompact(read);
  const share = Math.floor((tokens.cacheRead / read) * 100);
  return `${written} written, ${amount} read${tokens.cacheRead > 0 ? ` (${share}% from the cache)` : ""}`;
}

/**
 * What a tool was given, with a long path shortened to its end: the file's
 * name says more than the drive it is on. Anything after the path is left as
 * it is, and so is text that is not a path: a command, a pattern, an address.
 */
export function shortGiven(text: string): string {
  const [first, ...rest] = text.split(" · ");
  // A path on a drive can hold spaces. One that starts with a slash is only taken for a path without them: a command can start that way.
  const isPath = /^[A-Za-z]:[\\/]/.test(first) || (/^[/~]/.test(first) && !/\s/.test(first));
  const separator = first.includes("\\") ? "\\" : "/";
  const parts = first.split(separator);
  if (!isPath || parts.length <= 4) {
    return text;
  }
  return [`…${separator}${parts.slice(-2).join(separator)}`, ...rest].join(" · ");
}
