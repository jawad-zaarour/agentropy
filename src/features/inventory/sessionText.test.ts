import { describe, expect, it } from "vitest";
import { shortGiven, tokensText } from "./sessionText";

describe("tokensText", () => {
  it("says what was written and what was read, and how much of that came from the cache", () => {
    expect(tokensText({ input: 2, output: 194, cacheRead: 28_396, cacheWrite: 20_999 })).toBe("194 tokens written, 49 397 read (57% from the cache)");
    expect(tokensText({ input: 2, output: 1, cacheRead: 0, cacheWrite: 0 })).toBe("1 token written, 2 read");
    expect(tokensText({ input: 0, output: 12, cacheRead: 0, cacheWrite: 0 })).toBe("12 tokens written");
  });

  it("shortens the totals of a long answer", () => {
    expect(tokensText({ input: 3_300, output: 143_550, cacheRead: 1_161_078_800, cacheWrite: 774_218 })).toBe(
      "143.6k tokens written, 1.2B read (99% from the cache)",
    );
    expect(tokensText({ input: 100, output: 99_999, cacheRead: 99_800, cacheWrite: 100 })).toBe("99 999 tokens written, 100k read (99% from the cache)");
  });
});

describe("shortGiven", () => {
  it("keeps the end of a long path, where the file's name is", () => {
    expect(shortGiven("C:\\Users\\someone\\projects\\app\\src\\service.ts")).toBe("…\\src\\service.ts");
    expect(shortGiven("/home/someone/projects/app/src/service.ts")).toBe("…/src/service.ts");
    expect(shortGiven("~/projects/app/docs/guide/intro.md")).toBe("…/guide/intro.md");
    // A folder name with a space in it is still a path.
    expect(shortGiven("C:\\Users\\Some One\\My Projects\\app\\notes.md")).toBe("…\\app\\notes.md");
  });

  it("leaves what follows the path as it is", () => {
    expect(shortGiven("C:\\Users\\someone\\projects\\app\\src\\service.ts · description: Read the service")).toBe(
      "…\\src\\service.ts · description: Read the service",
    );
  });

  it("leaves a short path whole", () => {
    expect(shortGiven("C:\\work\\app\\login.ts")).toBe("C:\\work\\app\\login.ts");
    expect(shortGiven("src/service.ts")).toBe("src/service.ts");
    expect(shortGiven("/etc/hosts")).toBe("/etc/hosts");
  });

  it("leaves what is not a path alone", () => {
    for (const text of [
      "npm test -- service · description: Run the service tests",
      "/usr/local/bin/node scripts/build/all/run.js --fast",
      "sort\\( · path: src",
      "https://example.invalid/a/b/c/d/e/f",
      "handle|process · path: C:\\Users\\someone\\projects\\app\\src",
      "",
    ]) {
      expect(shortGiven(text)).toBe(text);
    }
  });
});
