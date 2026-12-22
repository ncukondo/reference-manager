import { describe, expect, it } from "vitest";
import { describeAmbiguity } from "./ambiguity.js";

const UUID = "11111111-1111-4111-8111-111111111111";

describe("describeAmbiguity", () => {
  it("names the references with the uuid and both ways to tell them apart", () => {
    expect(describeAmbiguity("a", { key: "uuid", value: UUID, ids: ["a", "a-copy"] })).toBe(
      [
        `References a, a-copy have the same uuid (${UUID}), so it is not certain which one "a" is.`,
        "Remove the copy that you do not need with `ref remove <id>`, or open the library file in a text",
        'editor and delete the "uuid" line of one of them: it gets a new uuid.',
      ].join(" ")
    );
  });

  it("does not suggest `ref remove` if the references have one id, too", () => {
    const message = describeAmbiguity("a", { key: "uuid", value: UUID, ids: ["a", "a"] });
    expect(message).toContain("2 references with the id a have the same uuid");
    expect(message).not.toContain("ref remove");
    expect(message).toContain('delete the "uuid" line of one of them');
  });

  it("asks to run the command again if only an earlier read had the uuid twice", () => {
    expect(describeAmbiguity("a", { key: "uuid", value: UUID, ids: ["a"] })).toBe(
      'Another reference had the same uuid as "a" when this command read the library, so it is not ' +
        "certain which one is meant. Run the command again."
    );
  });

  it("says how to change an id that occurs twice without a uuid", () => {
    expect(describeAmbiguity("a", { key: "id", value: "a", ids: ["a", "a"] })).toBe(
      '2 references have the id "a" and no uuid in the library file, so it is not certain which one ' +
        "is meant. Open the library file in a text editor and give one of them another id."
    );
  });
});
