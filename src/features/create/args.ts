// The arguments of a command, typed on one line.
//
// A plain split on spaces breaks the first path with a space in it
// (`C:\Program Files\...`). Quotes group instead, the way a shell reads them:
//
// - a pair of double or single quotes holds one piece, spaces included;
// - pieces that touch, quoted or not, are one argument: `--name="a b"`;
// - an empty pair of quotes is an empty argument;
// - a backslash is an ordinary character, because Windows paths are full of them.
//
// Pure: no React, no DOM.

export interface ParsedArgs {
  args: string[];
  /** The quote that was opened and never closed, if any. */
  openQuote: '"' | "'" | null;
}

/** Split a line into arguments, and say whether a quote was left open. */
export function parseArgs(text: string): ParsedArgs {
  const args: string[] = [];
  let current = "";
  /** True once the argument has started, even if it is empty so far (`""`). */
  let started = false;
  let quote: '"' | "'" | null = null;

  for (const char of text) {
    if (quote !== null) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) {
        args.push(current);
        current = "";
        started = false;
      }
    } else {
      current += char;
      started = true;
    }
  }
  if (started) {
    args.push(current);
  }
  return { args, openQuote: quote };
}

/** The arguments a line stands for. An unclosed quote runs to the end of the line. */
export function splitArgs(text: string): string[] {
  return parseArgs(text).args;
}

/** Write one argument so that `splitArgs` reads it back as it is. */
function quoteArg(arg: string): string {
  if (arg === "") {
    return '""';
  }
  if (!/[\s"']/.test(arg)) {
    return arg;
  }
  if (!arg.includes('"')) {
    return `"${arg}"`;
  }
  if (!arg.includes("'")) {
    return `'${arg}'`;
  }
  // Both kinds of quote: double-quoted pieces, with each double quote written
  // inside single quotes between them.
  return arg
    .split('"')
    .map((piece) => (piece === "" ? "" : `"${piece}"`))
    .join("'\"'");
}

/** One line that `splitArgs` reads back as exactly these arguments. */
export function joinArgs(args: string[]): string {
  return args.map(quoteArg).join(" ");
}
