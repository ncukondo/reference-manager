import { describe, expect, it, vi } from "vitest";
import { confirmRemoveIfNeeded } from "./remove.js";

const mocks = vi.hoisted(() => ({ prompts: [] as string[] }));
vi.mock("../helpers.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../helpers.js")>()),
  isTTY: () => true,
  readConfirmation: async (prompt: string) => {
    mocks.prompts.push(prompt);
    return true;
  },
}));

describe("confirmation of remove", () => {
  it("should name organizations and persons among the authors (#187)", async () => {
    const author = [{ literal: "World Health Organization" }, { family: "Smith", given: "John" }];
    await confirmRemoveIfNeeded({ id: "a", type: "book", title: "T", author }, false);
    expect(mocks.prompts[0]).toContain("Authors: World Health Organization; Smith, J.\n");
  });
});
