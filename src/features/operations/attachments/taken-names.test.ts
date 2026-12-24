import { describe, expect, it } from "vitest";
import { TakenNames } from "./taken-names.js";

describe("TakenNames", () => {
  it("keeps a free name", () => {
    expect(new TakenNames(["other.pdf"]).firstFree("supplement-a.pdf")).toBe("supplement-a.pdf");
  });

  it.each([
    ["supplement-a.pdf", ["supplement-a.pdf"], "supplement-a-2.pdf"],
    ["supplement-a.pdf", ["supplement-a.pdf", "Supplement-A-2.PDF"], "supplement-a-3.pdf"],
    ["supplement-\u00e9.pdf", ["supplement-e\u0301.pdf"], "supplement-\u00e9-2.pdf"],
    ["supplement-a.tar.gz", ["supplement-a.tar.gz"], "supplement-a-2.tar.gz"],
    ["supplement-Makefile", ["supplement-makefile"], "supplement-Makefile-2"],
    ["supplement-v1.2", ["supplement-v1.2"], "supplement-v1-2.2"],
  ])("gives %s, with %j taken, a number before the extension", (name, taken, expected) => {
    expect(new TakenNames(taken).firstFree(name)).toBe(expected);
  });

  it("does not count the present name of the file itself, but others that look like it", () => {
    const taken = new TakenNames(["Supplement-a.pdf"]);
    expect(taken.firstFree("supplement-a.pdf", "Supplement-a.pdf")).toBe("supplement-a.pdf");
    taken.add("SUPPLEMENT-A.pdf");
    expect(taken.firstFree("supplement-a.pdf", "Supplement-a.pdf")).toBe("supplement-a-2.pdf");
  });
});
