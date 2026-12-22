/**
 * `completion install` calls tabtab's installer by its path, not through tabtab's main module
 * (completion.ts). Its unit tests mock it: this one loads the real module, so that a tabtab that
 * moves or hides it fails here and not at the user's.
 */
import { describe, expect, it } from "vitest";

describe("tabtab/lib/installer.js", () => {
  it("should give an install function", async () => {
    const installer = await import("tabtab/lib/installer.js");
    expect(typeof installer.install).toBe("function");
  });
});
