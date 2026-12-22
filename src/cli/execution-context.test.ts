import { mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../config/defaults.js";
import type { Config } from "../config/schema.js";
import type { Library } from "../core/library.js";
import { createExecutionContext } from "./execution-context.js";
import { interruptionSignal } from "./interruption.js";

describe("createExecutionContext", () => {
  const items = [{ id: "a", type: "book" }];
  const loadLibrary = vi.fn(async () => ({ getAll: async () => items }) as unknown as Library);

  it("loads the configured library, with its backups and Ctrl+C", async () => {
    const config = defaultConfig;

    const context = await createExecutionContext(config, loadLibrary);

    expect(loadLibrary).toHaveBeenCalledWith(config.library, {
      backup: config.backup,
      signal: interruptionSignal,
    });
    expect(await context.library.getAll()).toEqual(items);
  });

  it("passes on that the library cannot be loaded", async () => {
    const load = vi.fn().mockRejectedValue(new Error("not valid JSON"));
    await expect(createExecutionContext(defaultConfig, load)).rejects.toThrow("not valid JSON");
  });

  describe("conflict copies beside the library", () => {
    let testDir: string;
    let config: Config;
    let stderr: MockInstance<typeof process.stderr.write>;
    const libraryItems = [{ id: "a", type: "book", custom: { uuid: "uuid-a" } }];
    const load = vi.fn(
      async () =>
        ({
          getAll: async () => libraryItems,
          getCurrentHash: () => "library-hash",
        }) as unknown as Library
    );

    const stderrText = () => stderr.mock.calls.map((call) => String(call[0])).join("");

    beforeEach(() => {
      testDir = realpathSync.native(mkdtempSync(join(tmpdir(), "context-conflicts-")));
      config = {
        ...defaultConfig,
        library: join(testDir, "library.json"),
        backup: { ...defaultConfig.backup, directory: join(testDir, "backups") },
      };
      writeFileSync(config.library, JSON.stringify(libraryItems));
      stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    });

    afterEach(() => {
      stderr.mockRestore();
      rmSync(testDir, { recursive: true, force: true });
    });

    it("warns about each copy with changes, on stderr", async () => {
      const changed = JSON.stringify([
        { id: "a", type: "book", custom: { uuid: "uuid-a" }, title: "x" },
      ]);
      writeFileSync(join(testDir, "library-DESKTOP-1AB2C3D.json"), changed);
      writeFileSync(join(testDir, "library (Taro's conflicted copy 2026-12-22).json"), changed);
      const [earlier, later] = [new Date(2026, 11, 1), new Date(2026, 11, 2)];
      utimesSync(join(testDir, "library-DESKTOP-1AB2C3D.json"), earlier, earlier);
      utimesSync(join(testDir, "library (Taro's conflicted copy 2026-12-22).json"), later, later);

      await createExecutionContext(config, load);

      expect(stderrText()).toBe(
        "Warning: library-DESKTOP-1AB2C3D.json beside the library may be a sync conflict copy with changes that are not in the library. Run 'ref conflicts' to see what to do.\n" +
          "Warning: library (Taro's conflicted copy 2026-12-22).json beside the library may be a sync conflict copy with changes that are not in the library. Run 'ref conflicts' to see what to do.\n"
      );
    });

    it("says nothing about files that are not a library", async () => {
      writeFileSync(
        join(testDir, "library-2024.json"),
        JSON.stringify([{ id: "x", type: "book" }])
      );

      await createExecutionContext(config, load);

      expect(stderrText()).toBe("");
    });

    it("warns about a copy that cannot be read", async () => {
      writeFileSync(join(testDir, "library-PC.json"), '[{"id": "a", "ti');

      await createExecutionContext(config, load);

      expect(stderrText()).toBe(
        "Warning: library-PC.json beside the library may be a sync conflict copy, but it cannot be read: it may be damaged or not yet synced completely. Run 'ref conflicts' to see what to do.\n"
      );
    });

    it("never fails the command", async () => {
      writeFileSync(join(testDir, "file"), "x");
      const broken = { ...config, library: join(testDir, "file", "library.json") };

      await expect(createExecutionContext(broken, load)).resolves.toBeDefined();
      expect(stderrText()).toBe("");
    });
  });
});
