import { describe, expect, it } from "vitest";
import { compareTitles, isAuthorSimilar } from "./metadata-similarity.js";

describe("compareTitles", () => {
  it("should return similar for identical titles", () => {
    const result = compareTitles(
      "Effect of Drug X on Blood Pressure",
      "Effect of Drug X on Blood Pressure"
    );
    expect(result).toBe("similar");
  });

  it("should return similar when subtitle is added", () => {
    const result = compareTitles(
      "Effect of Drug X on Blood Pressure",
      "Effect of Drug X on Blood Pressure: A Randomized Trial"
    );
    expect(result).toBe("similar");
  });

  it("should return similar when title is significantly extended", () => {
    const result = compareTitles(
      "Deep Learning Methods",
      "Deep Learning Methods for Natural Language Processing and Computer Vision"
    );
    expect(result).toBe("similar");
  });

  it("should return mismatched for completely different titles", () => {
    const result = compareTitles(
      "Quantum Mechanics in Modern Physics",
      "Economic Growth in Developing Countries"
    );
    expect(result).toBe("different");
  });

  it("should return mismatched for same-field different papers", () => {
    const result = compareTitles(
      "Deep Learning for Image Classification",
      "Reinforcement Learning for Image Segmentation"
    );
    expect(result).toBe("different");
  });

  it("should return similar for typo corrections", () => {
    const result = compareTitles(
      "Effect of Drg X on Blod Pressure in Hypertensive Patients",
      "Effect of Drug X on Blood Pressure in Hypertensive Patients"
    );
    expect(result).toBe("similar");
  });

  it("should return mismatched for short title with coincidental overlap", () => {
    // Short titles where overlap is coincidental
    const result = compareTitles("Machine Learning", "Machine Translation");
    expect(result).toBe("different");
  });

  it("should handle empty local title gracefully", () => {
    const result = compareTitles("", "Some Remote Title");
    expect(result).toBe("similar");
  });

  it("should handle empty remote title gracefully", () => {
    const result = compareTitles("Some Local Title", "");
    expect(result).toBe("similar");
  });

  it("should handle both titles empty", () => {
    const result = compareTitles("", "");
    expect(result).toBe("similar");
  });

  it("should handle undefined titles gracefully", () => {
    expect(compareTitles(undefined, "Remote Title")).toBe("similar");
    expect(compareTitles("Local Title", undefined)).toBe("similar");
    expect(compareTitles(undefined, undefined)).toBe("similar");
  });

  it("should ignore case and diacritics differences", () => {
    const result = compareTitles(
      "Étude des Propriétés Magnétiques",
      "Etude des Proprietes Magnetiques"
    );
    expect(result).toBe("similar");
  });

  it("should ignore punctuation differences", () => {
    const result = compareTitles("Effect of Drug X: A Study", "Effect of Drug X - A Study");
    expect(result).toBe("similar");
  });
});

describe("isAuthorSimilar", () => {
  it("should return similar when co-authors are added", () => {
    const local = [{ family: "Smith" }, { family: "Jones" }];
    const remote = [{ family: "Smith" }, { family: "Jones" }, { family: "Brown" }];
    expect(isAuthorSimilar(local, remote)).toBe(true);
  });

  it("should return mismatched for completely different authors", () => {
    const local = [{ family: "Smith" }, { family: "Jones" }];
    const remote = [{ family: "Brown" }, { family: "Davis" }];
    expect(isAuthorSimilar(local, remote)).toBe(false);
  });

  it("should return similar when one author replaced out of three", () => {
    const local = [{ family: "Smith" }, { family: "Jones" }, { family: "Brown" }];
    const remote = [{ family: "Smith" }, { family: "Jones" }, { family: "Davis" }];
    // 2/3 overlap >= 0.5
    expect(isAuthorSimilar(local, remote)).toBe(true);
  });

  it("should return similar for single author match", () => {
    const local = [{ family: "Smith" }];
    const remote = [{ family: "Smith" }];
    expect(isAuthorSimilar(local, remote)).toBe(true);
  });

  it("should return mismatched for single author mismatch", () => {
    const local = [{ family: "Smith" }];
    const remote = [{ family: "Jones" }];
    expect(isAuthorSimilar(local, remote)).toBe(false);
  });

  it("should handle diacritics difference", () => {
    const local = [{ family: "García" }, { family: "López" }];
    const remote = [{ family: "Garcia" }, { family: "Lopez" }];
    expect(isAuthorSimilar(local, remote)).toBe(true);
  });

  it("should skip comparison when local authors are empty", () => {
    const remote = [{ family: "Smith" }];
    expect(isAuthorSimilar([], remote)).toBe(true);
  });

  it("should skip comparison when remote authors are empty", () => {
    const local = [{ family: "Smith" }];
    expect(isAuthorSimilar(local, [])).toBe(true);
  });

  it("should skip comparison when both are empty", () => {
    expect(isAuthorSimilar([], [])).toBe(true);
  });

  it("should skip comparison when undefined", () => {
    expect(isAuthorSimilar(undefined, undefined)).toBe(true);
    expect(isAuthorSimilar(undefined, [{ family: "Smith" }])).toBe(true);
    expect(isAuthorSimilar([{ family: "Smith" }], undefined)).toBe(true);
  });

  it("should handle literal authors for similarity comparison", () => {
    const local = [{ literal: "World Health Organization" }];
    const remote = [{ literal: "World Health Organization" }];
    expect(isAuthorSimilar(local, remote)).toBe(true);
  });

  it("should detect mismatch for different literal authors", () => {
    const local = [{ literal: "World Health Organization" }];
    const remote = [{ literal: "United Nations" }];
    expect(isAuthorSimilar(local, remote)).toBe(false);
  });

  it("should handle authors without family names", () => {
    const local = [{ given: "John" }, { family: "Smith" }];
    const remote = [{ family: "Smith" }, { family: "Jones" }];
    // Only "Smith" has family name in local, 1/1 matches
    expect(isAuthorSimilar(local, remote)).toBe(true);
  });
});
