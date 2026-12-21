import { readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/** The default lock directory ignores HOME, so only the variable keeps tests out of the real one. */
describe("isolation from the user's lock directory", () => {
  it("should run every test with a temporary lock directory", () => {
    const directory = process.env.REFERENCE_MANAGER_LOCK_DIR ?? "";
    expect(directory).not.toBe("");
    expect(relative(tmpdir(), directory)).not.toMatch(/^\.\./);
  });

  const scripts = readdirSync("test-fixtures").filter((name) => name.endsWith(".sh"));
  it.each(scripts)("should set a lock directory in %s", (name) => {
    const script = readFileSync(join("test-fixtures", name), "utf-8");
    // Not `export NAME="$(mktemp -d)"`: it hides a failure, and empty means the real directory
    expect(script).toMatch(/^\s*export .*\bREFERENCE_MANAGER_LOCK_DIR="\$[A-Z]/m);
  });
});
