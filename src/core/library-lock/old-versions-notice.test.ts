import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reportOldVersionsOnce } from "./old-versions-notice";

let directory: string;
let stderr: string;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "old-versions-"));
  stderr = "";
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("reportOldVersionsOnce", () => {
  it("should name what to end, only the first time", () => {
    reportOldVersionsOnce(directory);
    expect(stderr).toMatch(/older version/);
    expect(stderr).toMatch(/MCP/);
    expect(stderr).toMatch(/`ref server`/);
    expect(fs.readdirSync(directory)).toHaveLength(1);

    stderr = "";
    reportOldVersionsOnce(directory);
    expect(stderr).toBe("");
  });

  it("should not fail if the marker cannot be written", () => {
    expect(() => reportOldVersionsOnce(path.join(directory, "missing"))).not.toThrow();
  });
});
