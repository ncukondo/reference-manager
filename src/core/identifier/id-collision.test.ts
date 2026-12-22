import { describe, expect, it } from "vitest";
import { resolveIdCollision } from "./id-collision";

describe("resolveIdCollision", () => {
  it("keeps a free id", () => {
    expect(resolveIdCollision("Smith-2020", new Set(["Doe-2021"]))).toBe("Smith-2020");
  });

  it("gives the first free suffix", () => {
    expect(resolveIdCollision("x", new Set(["x"]))).toBe("xa");
    expect(resolveIdCollision("x", new Set(["x", "xa", "xb"]))).toBe("xc");
  });

  it("goes on after z with two letters", () => {
    const taken = new Set(
      ["x", ..."abcdefghijklmnopqrstuvwxyz"].map((s) => (s === "x" ? "x" : `x${s}`))
    );
    taken.add("xx");
    expect(resolveIdCollision("x", taken)).toBe("xaa");
  });
});
