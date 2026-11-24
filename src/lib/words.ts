// Filtering a list by what was typed, the same way in every list and in the
// command palette. Pure: no React, no DOM.

/** The words of what was typed: lower case, split at spaces. */
export function typedWords(typed: string): string[] {
  return typed.toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * True when every word typed appears somewhere in the text, in any order:
 * `review code` finds "code-review", and `app hook` finds a hook of the
 * project "app". An empty query matches everything.
 */
export function hasEveryWord(text: string, typed: string): boolean {
  const words = typedWords(typed);
  if (words.length === 0) {
    return true;
  }
  const haystack = text.toLowerCase();
  return words.every((word) => haystack.includes(word));
}
