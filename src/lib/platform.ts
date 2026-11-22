// The few places where wording depends on the operating system.

export type Platform = "windows" | "mac" | "linux";

export function detectPlatform(userAgent: string = typeof navigator === "undefined" ? "" : navigator.userAgent): Platform {
  if (/Windows/i.test(userAgent)) {
    return "windows";
  }
  if (/Mac OS X|Macintosh/i.test(userAgent)) {
    return "mac";
  }
  return "linux";
}

const REVEAL_LABEL: Record<Platform, string> = {
  windows: "Show in Explorer",
  mac: "Reveal in Finder",
  linux: "Show in file manager",
};

/** The name of "open the folder this is in" on this system. */
export function revealLabel(platform: Platform = detectPlatform()): string {
  return REVEAL_LABEL[platform];
}

/** The key that goes with K for the command palette: `⌘` on a Mac, `Ctrl` elsewhere. */
export function modKey(platform: Platform = detectPlatform()): string {
  return platform === "mac" ? "⌘" : "Ctrl";
}
