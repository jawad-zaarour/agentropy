import { describe, expect, it } from "vitest";
import { joinArgs, parseArgs, splitArgs } from "./args";

describe("splitArgs", () => {
  it("splits on spaces, however many", () => {
    expect(splitArgs("-y  @modelcontextprotocol/server-filesystem\t~/work ")).toEqual(["-y", "@modelcontextprotocol/server-filesystem", "~/work"]);
    expect(splitArgs("")).toEqual([]);
    expect(splitArgs("   ")).toEqual([]);
  });

  it("keeps a quoted piece together, with either kind of quote", () => {
    expect(splitArgs('--root "C:\\Program Files\\Tool\\data" -v')).toEqual(["--root", "C:\\Program Files\\Tool\\data", "-v"]);
    expect(splitArgs("--label 'two words'")).toEqual(["--label", "two words"]);
  });

  it("joins pieces that touch into one argument", () => {
    expect(splitArgs('--name="a b" pre"mid dle"post')).toEqual(["--name=a b", "premid dlepost"]);
    expect(splitArgs(`"it"'"'"s"`)).toEqual(['it"s']);
  });

  it("reads an empty pair of quotes as an empty argument", () => {
    expect(splitArgs('--empty "" \'\' end')).toEqual(["--empty", "", "", "end"]);
  });

  it("takes a backslash as an ordinary character", () => {
    expect(splitArgs("C:\\work\\repo \\\\server\\share")).toEqual(["C:\\work\\repo", "\\\\server\\share"]);
    expect(splitArgs('"C:\\dir\\" next')).toEqual(["C:\\dir\\", "next"]);
  });

  it("keeps a quote of the other kind inside a quoted piece", () => {
    expect(splitArgs(`"it's here" 'say "hi"'`)).toEqual(["it's here", 'say "hi"']);
  });

  it("reports a quote that was never closed, and reads to the end of the line", () => {
    expect(parseArgs('--root "C:\\Program Files')).toEqual({ args: ["--root", "C:\\Program Files"], openQuote: '"' });
    expect(parseArgs("a 'b").openQuote).toBe("'");
    expect(parseArgs('a "b" c').openQuote).toBeNull();
  });
});

describe("joinArgs", () => {
  it("quotes only what needs it", () => {
    expect(joinArgs(["-y", "server", "C:\\Program Files\\Tool", ""])).toBe('-y server "C:\\Program Files\\Tool" ""');
    expect(joinArgs(['say "hi"'])).toBe(`'say "hi"'`);
    expect(joinArgs(["••••••", "TOKEN=••••••"])).toBe("•••••• TOKEN=••••••");
  });

  it("is read back by splitArgs exactly, whatever the arguments hold", () => {
    const lists: string[][] = [
      [],
      [""],
      ["", ""],
      ["plain"],
      ["two words", "three little words"],
      ["C:\\Program Files\\Tool\\data", "C:\\dir\\"],
      ["it's", 'say "hi"', `both "kinds" aren't rare`],
      ['"', "'", `"'`, `'"`, `""`, `''`, `"'"'`],
      [" leading", "trailing ", "  ", "\ttab"],
      ['a"b', "a'b", `a"b'c"d`, `""x''`],
      ["--name=two words", "--json={\"a\": \"b c\", 'd': 1}"],
      ["••••••", "https://••••••@host/path?key=••••••"],
      ["ünïcödé wörds", "日本語 の 引数"],
    ];
    for (const args of lists) {
      expect(splitArgs(joinArgs(args))).toEqual(args);
      expect(parseArgs(joinArgs(args)).openQuote).toBeNull();
    }
  });

  it("round-trips every short string over the characters that matter", () => {
    const alphabet = ["a", " ", '"', "'", "\\"];
    const words: string[] = [""];
    for (let length = 1; length <= 4; length += 1) {
      const longer: string[] = [];
      for (const word of words.filter((entry) => entry.length === length - 1)) {
        for (const char of alphabet) {
          longer.push(word + char);
        }
      }
      words.push(...longer);
    }
    // 781 strings; each alone, and each beside a neighbour.
    for (const [index, word] of words.entries()) {
      expect(splitArgs(joinArgs([word]))).toEqual([word]);
      const pair = [word, words[(index * 7 + 3) % words.length]];
      expect(splitArgs(joinArgs(pair))).toEqual(pair);
    }
  });
});
