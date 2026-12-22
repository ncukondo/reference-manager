import { describe, expect, it } from "vitest";
import { joinKeywords, splitKeywords } from "./keyword";

describe("splitKeywords", () => {
  it("splits the CSL-JSON string form on semicolons", () => {
    expect(splitKeywords("machine learning; deep learning")).toEqual([
      "machine learning",
      "deep learning",
    ]);
  });

  it("keeps a comma as part of a keyword", () => {
    expect(splitKeywords("Diabetes Mellitus, Type 2; insulin")).toEqual([
      "Diabetes Mellitus, Type 2",
      "insulin",
    ]);
  });

  it("takes each element of an array as a keyword", () => {
    expect(splitKeywords(["alpha", "Diabetes Mellitus, Type 2"])).toEqual([
      "alpha",
      "Diabetes Mellitus, Type 2",
    ]);
  });

  it("splits an array element that contains a semicolon, as the stored form would", () => {
    expect(splitKeywords(["alpha; beta", "gamma"])).toEqual(["alpha", "beta", "gamma"]);
  });

  it("trims keywords and drops empty ones", () => {
    expect(splitKeywords("  alpha ;; beta ; ")).toEqual(["alpha", "beta"]);
    expect(splitKeywords([" alpha ", "", "  "])).toEqual(["alpha"]);
  });

  it("returns undefined when no keyword is left", () => {
    expect(splitKeywords("")).toBeUndefined();
    expect(splitKeywords(" ; ")).toBeUndefined();
    expect(splitKeywords([])).toBeUndefined();
    expect(splitKeywords([""])).toBeUndefined();
  });
});

describe("joinKeywords", () => {
  it("joins keywords with a semicolon and a space", () => {
    expect(joinKeywords(["alpha", "Diabetes Mellitus, Type 2"])).toBe(
      "alpha; Diabetes Mellitus, Type 2"
    );
  });

  it("returns undefined for no keywords", () => {
    expect(joinKeywords([])).toBeUndefined();
    expect(joinKeywords(undefined)).toBeUndefined();
  });

  it("reads back to the same keywords", () => {
    const keywords = ["alpha", "Diabetes Mellitus, Type 2"];
    expect(splitKeywords(joinKeywords(keywords) ?? "")).toEqual(keywords);
  });
});
