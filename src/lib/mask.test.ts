import { describe, expect, it } from "vitest";
import { MASK, maskArgs, maskUrl, unmaskArgs, unmaskUrl } from "./mask";

// The same cases as the tests of `crates/core/src/mask.rs`: the two must agree.

describe("maskArgs", () => {
  it("hides the argument after a secret flag, and the value of a secret assignment", () => {
    expect(maskArgs(["-y", "server", "--api-key", "abc123", "TOKEN=xyz", "--port", "8080"])).toEqual([
      "-y",
      "server",
      "--api-key",
      MASK,
      `TOKEN=${MASK}`,
      "--port",
      "8080",
    ]);
  });

  it("leaves ordinary paths and package names alone", () => {
    const plain = ["C:\\Users\\me\\tools\\server-with-a-long-name-1234.js", "@modelcontextprotocol/server-filesystem", "C:\\Program Files\\Tool\\data"];
    expect(maskArgs(plain)).toEqual(plain);
  });

  it("hides a long token, but not an identifier", () => {
    expect(maskArgs(["A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"])).toEqual([MASK]);
    expect(maskArgs(["0b92c700-7b9d-4a71-829b-c406fa4d0a11"])).toEqual(["0b92c700-7b9d-4a71-829b-c406fa4d0a11"]);
  });

  it("hides the credentials of an address given as an argument", () => {
    expect(maskArgs(["--db", "postgres://me:pw@localhost/app"])).toEqual(["--db", `postgres://${MASK}@localhost/app`]);
  });
});

describe("unmaskArgs", () => {
  const onDisk = ["-y", "server", "--api-key", "abc123", "TOKEN=xyz", "8080"];

  it("gives back what is on disk when nothing was touched", () => {
    expect(unmaskArgs(maskArgs(onDisk), onDisk)).toEqual(onDisk);
  });

  it("finds the hidden values after arguments were added, removed and reordered", () => {
    const edited = ["--verbose", "-y", "server", `TOKEN=${MASK}`, "--api-key", MASK];
    expect(unmaskArgs(edited, onDisk)).toEqual(["--verbose", "-y", "server", "TOKEN=xyz", "--api-key", "abc123"]);
  });

  it("refuses a mask that hides nothing on disk", () => {
    expect(unmaskArgs(["--api-key", MASK, MASK], onDisk)).toBeNull();
    expect(unmaskArgs([MASK], [])).toBeNull();
  });
});

describe("maskUrl", () => {
  it("keeps the shape of an address and hides its secrets", () => {
    expect(maskUrl("https://user:pw@db.example.invalid/mcp?token=abc&region=eu#frag")).toBe(
      `https://${MASK}@db.example.invalid/mcp?token=${MASK}&region=${MASK}#${MASK}`,
    );
  });

  it("changes nothing when there is nothing to hide", () => {
    expect(maskUrl("https://mcp.example.com/mcp")).toBe("https://mcp.example.com/mcp");
    expect(maskUrl("npx -y some-server")).toBe("npx -y some-server");
  });

  it("treats an address inside a command line", () => {
    expect(maskUrl("curl -s https://me:pw@host/x -o out.txt")).toBe(`curl -s https://${MASK}@host/x -o out.txt`);
  });
});

describe("unmaskUrl", () => {
  const onDisk = "https://user:pw@db.example.invalid/mcp?token=abc&region=eu";

  it("gives back what is on disk when the address was sent back untouched", () => {
    expect(unmaskUrl(maskUrl(onDisk), onDisk)).toBe(onDisk);
  });

  it("keeps what was typed and fills in what was left hidden", () => {
    expect(unmaskUrl(`https://${MASK}@db.example.invalid/v2?token=new&region=${MASK}`, onDisk)).toBe("https://user:pw@db.example.invalid/v2?token=new&region=eu");
  });

  it("takes an address without a mask as typed", () => {
    expect(unmaskUrl("https://other.example/mcp", null)).toBe("https://other.example/mcp");
  });

  it("refuses a hidden part with nothing behind it", () => {
    expect(unmaskUrl(`https://host/mcp?key=${MASK}`, onDisk)).toBeNull();
    expect(unmaskUrl(`https://${MASK}@host/mcp`, null)).toBeNull();
  });
});
