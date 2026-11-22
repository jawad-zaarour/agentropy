// How the core hides secrets in what it sends to an edit form, and how it
// puts them back. This mirrors `crates/core/src/mask.rs`; the core is the one
// that does it for real. Here it serves the browser preview, so that its sample
// data behaves like the app, and gives the dialogs the mask to look for.
// Pure: no React, no DOM.

/** What stands in for a hidden value. */
export const MASK = "••••••";

const SECRET_WORDS = ["token", "secret", "password", "passwd", "apikey", "api_key", "api-key", "authorization", "credential", "bearer", "private_key"];

function looksSecretName(name: string): boolean {
  const lower = name.toLowerCase();
  return SECRET_WORDS.some((word) => lower.includes(word));
}

/** `8-4-4-4-12` hex: an identifier, not a secret. */
function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

/** A long run of letters and digits with no spaces: likely a key or token. */
function looksSecretValue(value: string): boolean {
  return (
    value.length >= 32 &&
    !isUuid(value) &&
    /^[A-Za-z0-9\-_.+/=]+$/.test(value) &&
    /[0-9]/.test(value) &&
    /[A-Za-z]/.test(value) &&
    !value.includes("://") &&
    value.split("/").length - 1 < 2
  );
}

/** Mask one command-line argument, given the argument before it. */
export function maskArg(previous: string | null, arg: string): string {
  if (previous !== null && previous.startsWith("-") && looksSecretName(previous)) {
    return MASK;
  }
  const equals = arg.indexOf("=");
  if (equals !== -1 && looksSecretName(arg.slice(0, equals)) && equals < arg.length - 1) {
    return `${arg.slice(0, equals)}=${MASK}`;
  }
  if (looksSecretValue(arg)) {
    return MASK;
  }
  return maskUrl(arg);
}

export function maskArgs(args: string[]): string[] {
  return args.map((arg, index) => maskArg(index === 0 ? null : args[index - 1], arg));
}

/**
 * Put back the arguments that `maskArgs` hid. `edited` came back from a form
 * filled with the masked arguments of `onDisk`: an argument that still holds
 * the mask stands for the one it hid, wherever it now is in the list. Null
 * when a masked argument matches nothing on disk.
 */
export function unmaskArgs(edited: string[], onDisk: string[]): string[] | null {
  const masked = maskArgs(onDisk);
  const taken = onDisk.map(() => false);
  const restored: string[] = [];
  for (const arg of edited) {
    if (!arg.includes(MASK)) {
      restored.push(arg);
      continue;
    }
    const hidden = onDisk.findIndex((value, index) => !taken[index] && masked[index] === arg && value !== arg);
    if (hidden === -1) {
      return null;
    }
    taken[hidden] = true;
    restored.push(onDisk[hidden]);
  }
  return restored;
}

/** The parts of an address that can hold a secret, and the rest around them. */
interface Address {
  /** The scheme with its `://`. */
  head: string;
  /** The user and password before the host. */
  user: string | null;
  /** The host, the port and the path. */
  place: string;
  query: string | null;
  fragment: string | null;
}

function parseAddress(text: string): Address | null {
  const scheme = text.indexOf("://");
  if (scheme === -1) {
    return null;
  }
  const head = text.slice(0, scheme + 3);
  let rest = text.slice(scheme + 3);
  let fragment: string | null = null;
  const hash = rest.indexOf("#");
  if (hash !== -1) {
    fragment = rest.slice(hash + 1);
    rest = rest.slice(0, hash);
  }
  let query: string | null = null;
  const mark = rest.indexOf("?");
  if (mark !== -1) {
    query = rest.slice(mark + 1);
    rest = rest.slice(0, mark);
  }
  const slash = rest.indexOf("/");
  const authority = slash === -1 ? rest : rest.slice(0, slash);
  const path = slash === -1 ? "" : rest.slice(slash);
  const at = authority.lastIndexOf("@");
  return {
    head,
    user: at === -1 ? null : authority.slice(0, at),
    place: `${at === -1 ? authority : authority.slice(at + 1)}${path}`,
    query,
    fragment,
  };
}

/** One `name=value` of a query string. A part without `=` has no name. */
function queryPairs(query: string): [string | null, string][] {
  return query.split("&").map((pair) => {
    const equals = pair.indexOf("=");
    return equals === -1 ? [null, pair] : [pair.slice(0, equals), pair.slice(equals + 1)];
  });
}

function joinPairs(pairs: [string | null, string][]): string {
  return pairs.map(([name, value]) => (name === null ? value : `${name}=${value}`)).join("&");
}

function maskAddress(token: string): string {
  const address = parseAddress(token);
  if (!address) {
    return token;
  }
  let out = address.head;
  if (address.user !== null) {
    out += `${MASK}@`;
  }
  out += address.place;
  if (address.query !== null) {
    out += `?${joinPairs(queryPairs(address.query).map(([name, value]) => [name, value === "" ? value : MASK]))}`;
  }
  if (address.fragment !== null) {
    out += `#${address.fragment === "" ? "" : MASK}`;
  }
  return out;
}

/**
 * Hide what an address can carry: the user and password before the host, and
 * the values after `?` and `#`. The host and the path stay readable. In text
 * that holds more than an address, such as a command line, each address is
 * treated; text without an address comes back unchanged.
 */
export function maskUrl(text: string): string {
  if (!text.includes("://")) {
    return text;
  }
  return text.replace(/\S+/g, (token) => maskAddress(token));
}

/**
 * Put back what `maskUrl` hid. Each part of `edited` that is still the mask
 * takes the value on disk, and the rest is kept as it was typed. Null when a
 * masked part has no counterpart on disk.
 */
export function unmaskUrl(edited: string, onDisk: string | null): string | null {
  if (!edited.includes(MASK)) {
    return edited;
  }
  const typed = parseAddress(edited);
  const kept = onDisk === null ? null : parseAddress(onDisk);
  if (!typed || !kept) {
    return null;
  }
  let out = typed.head;
  if (typed.user !== null) {
    const user = typed.user === MASK ? kept.user : typed.user;
    if (user === null) {
      return null;
    }
    out += `${user}@`;
  }
  out += typed.place;
  if (typed.query !== null) {
    const keptPairs = kept.query === null ? [] : queryPairs(kept.query);
    const pairs: [string | null, string][] = [];
    for (const [index, [name, value]] of queryPairs(typed.query).entries()) {
      if (value !== MASK) {
        pairs.push([name, value]);
        continue;
      }
      const behind = name === null ? (keptPairs[index]?.[0] === null ? keptPairs[index] : undefined) : keptPairs.find(([other]) => other === name);
      if (!behind) {
        return null;
      }
      pairs.push([name, behind[1]]);
    }
    out += `?${joinPairs(pairs)}`;
  }
  if (typed.fragment !== null) {
    const fragment = typed.fragment === MASK ? kept.fragment : typed.fragment;
    if (fragment === null) {
      return null;
    }
    out += `#${fragment}`;
  }
  return out.includes(MASK) ? null : out;
}
