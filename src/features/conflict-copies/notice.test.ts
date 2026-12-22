import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CslItem } from "../../core/csl-json/types";
import { withLibraryLock } from "../../core/library-lock";
import { getLibraryBackupDirectory } from "../../utils/backup";
import { computeHash } from "../../utils/hash";
import { noticeConflictCopies } from "./notice";

const reference = (title: string) =>
  ({
    id: "a",
    type: "book",
    title,
    custom: { uuid: "0a1b2c3d-1111-4222-8333-444455556666" },
  }) as CslItem;

/** Hold the library's lock, as another command would, until the function returned is called */
async function holdLock(libraryPath: string): Promise<() => Promise<void>> {
  return new Promise((resolve, reject) => {
    const held = withLibraryLock(
      libraryPath,
      { signal: new AbortController().signal },
      () =>
        new Promise<void>((done) => {
          resolve(async () => {
            done();
            await held;
          });
        })
    );
    held.catch(reject);
  });
}

describe("noticeConflictCopies", () => {
  let testDir: string;
  let libraryPath: string;
  let backupDirectory: string;
  let stderr: MockInstance<typeof process.stderr.write>;
  const err = () => stderr.mock.calls.map((call) => String(call[0])).join("");
  const options = () => ({
    libraryPath,
    backupDirectory,
    library: {
      getCurrentHash: () => computeHash(readFileSync(libraryPath)),
      getAll: async () => [reference("Library")],
    },
  });
  const cachePath = () =>
    join(getLibraryBackupDirectory(libraryPath, backupDirectory), "conflict-copies.json");

  beforeEach(() => {
    testDir = realpathSync.native(mkdtempSync(join(tmpdir(), "conflict-notice-")));
    libraryPath = join(testDir, "library.json");
    backupDirectory = join(testDir, "backups");
    writeFileSync(libraryPath, JSON.stringify([reference("Library")]));
    writeFileSync(join(testDir, "library-PC.json"), JSON.stringify([reference("Changed")]));
    stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  afterEach(() => {
    stderr.mockRestore();
    rmSync(testDir, { recursive: true, force: true });
  });

  it("warns about a copy with changes", async () => {
    await noticeConflictCopies(options());

    expect(err()).toBe(
      "Warning: library-PC.json beside the library may be a sync conflict copy with changes that are not in the library. Run 'ref conflicts' to see what to do.\n"
    );
    expect(existsSync(cachePath())).toBe(true);
  });

  it("warns without waiting long, or telling about it, while another command holds the lock", async () => {
    const release = await holdLock(libraryPath);
    try {
      const start = performance.now();
      await noticeConflictCopies({ ...options(), lockTimeoutMs: 100 });

      expect(performance.now() - start).toBeLessThan(1500);
      expect(err()).toContain("library-PC.json beside the library may be");
      expect(err()).not.toContain("Waiting");
      // Saved by a later command instead
      expect(existsSync(cachePath())).toBe(false);
    } finally {
      await release();
    }
    stderr.mockClear();

    await noticeConflictCopies(options());

    expect(existsSync(cachePath())).toBe(true);
  });
});
