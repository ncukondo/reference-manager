import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ILibraryOperations } from "../features/operations/library-operations.js";
import { getLibraryBackupDirectory, listBackups } from "../utils/backup.js";
import { createMcpContext } from "./context.js";

/**
 * Poll a predicate until it returns a truthy value or the timeout elapses.
 * Used instead of a fixed setTimeout to avoid timing-sensitive flakes when
 * waiting for debounced/async reloads after FileWatcher emits a change.
 */
async function waitFor<T>(
  fn: () => Promise<T | undefined | null | false> | T | undefined | null | false,
  options: { timeoutMs?: number; pollMs?: number; label?: string } = {}
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 2000;
  const pollMs = options.pollMs ?? 10;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await fn();
    if (result) return result as T;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  throw new Error(
    `waitFor timed out after ${timeoutMs}ms${options.label ? ` (${options.label})` : ""}`
  );
}

describe("McpContext", () => {
  let tempDir: string;
  let libraryPath: string;
  let configPath: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-context-test-"));
    libraryPath = path.join(tempDir, "references.json");
    configPath = path.join(tempDir, "config.toml");

    // Create empty library file
    await fs.writeFile(libraryPath, "[]", "utf-8");

    // Create config file (library is a string, not an object)
    await fs.writeFile(
      configPath,
      `library = "${libraryPath.replace(/\\/g, "/")}"
`,
      "utf-8"
    );
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe("createMcpContext", () => {
    it("should create context with libraryOperations, config, and file watcher", async () => {
      const ctx = await createMcpContext({ configPath });

      try {
        expect(ctx).toBeDefined();
        expect(ctx.libraryOperations).toBeDefined();
        expect(ctx.config).toBeDefined();
        expect(ctx.fileWatcher).toBeDefined();
      } finally {
        await ctx.dispose();
      }
    });

    it("should load library from config path", async () => {
      // Add a reference to the library
      const ref = {
        id: "test2024",
        type: "article-journal",
        title: "Test Article",
      };
      await fs.writeFile(libraryPath, JSON.stringify([ref]), "utf-8");

      const ctx = await createMcpContext({ configPath });

      try {
        const items = await ctx.libraryOperations.getAll();
        expect(items).toHaveLength(1);
        expect(items[0].id).toBe("test2024");
      } finally {
        await ctx.dispose();
      }
    });

    it("should allow library path override", async () => {
      const overridePath = path.join(tempDir, "override.json");
      const ref = {
        id: "override2024",
        type: "article-journal",
        title: "Override",
      };
      await fs.writeFile(overridePath, JSON.stringify([ref]), "utf-8");

      const ctx = await createMcpContext({
        configPath,
        libraryPath: overridePath,
      });

      try {
        const items = await ctx.libraryOperations.getAll();
        expect(items).toHaveLength(1);
        expect(items[0].id).toBe("override2024");
      } finally {
        await ctx.dispose();
      }
    });

    it("should initialize file watcher for library file", async () => {
      const ctx = await createMcpContext({ configPath });

      try {
        // FileWatcher should be watching the library file
        expect(ctx.fileWatcher).toBeDefined();
      } finally {
        await ctx.dispose();
      }
    });

    it("should dispose file watcher on dispose()", async () => {
      const ctx = await createMcpContext({ configPath });
      await ctx.dispose();

      // After dispose, the file watcher should be stopped
      // This mainly ensures no errors occur during dispose
      expect(true).toBe(true);
    });
  });

  describe("McpContext type", () => {
    it("should have libraryOperations property implementing ILibraryOperations", async () => {
      const ctx = await createMcpContext({ configPath });

      try {
        // Verify ILibrary methods (inherited)
        expect(typeof ctx.libraryOperations.getAll).toBe("function");
        expect(typeof ctx.libraryOperations.find).toBe("function");
        expect(typeof ctx.libraryOperations.add).toBe("function");
        // Verify ILibraryOperations methods
        expect(typeof ctx.libraryOperations.search).toBe("function");
        expect(typeof ctx.libraryOperations.list).toBe("function");
        expect(typeof ctx.libraryOperations.cite).toBe("function");
        expect(typeof ctx.libraryOperations.import).toBe("function");
        // Type check - should satisfy ILibraryOperations
        const _typeCheck: ILibraryOperations = ctx.libraryOperations;
        expect(_typeCheck).toBe(ctx.libraryOperations);
      } finally {
        await ctx.dispose();
      }
    });

    it("should have config property of type Config", async () => {
      const ctx = await createMcpContext({ configPath });

      try {
        // Verify Config has library (string path)
        expect(typeof ctx.config.library).toBe("string");
      } finally {
        await ctx.dispose();
      }
    });
  });

  describe("watch config wiring", () => {
    it("runs the stat fallback with the default poll interval", async () => {
      const ctx = await createMcpContext({ configPath });

      try {
        expect(ctx.fileWatcher.getPollIntervalMs()).toBe(ctx.config.watch.pollIntervalMs);
        expect(ctx.fileWatcher.isStatPollingActive()).toBe(true);
      } finally {
        await ctx.dispose();
      }
    });

    it("forwards watch.poll_interval_ms and watch.use_polling from config", async () => {
      await fs.appendFile(
        configPath,
        `
[watch]
poll_interval_ms = 1234
use_polling = true
`,
        "utf-8"
      );
      const ctx = await createMcpContext({ configPath });

      try {
        expect(ctx.config.watch.usePolling).toBe(true);
        expect(ctx.fileWatcher.getPollIntervalMs()).toBe(1234);
        expect(ctx.fileWatcher.isStatPollingActive()).toBe(false);
      } finally {
        await ctx.dispose();
      }
    });

    it("reloads an external write with no manual change event", async () => {
      await fs.writeFile(
        libraryPath,
        JSON.stringify([{ id: "initial2024", type: "article-journal", title: "Initial" }]),
        "utf-8"
      );
      await fs.appendFile(
        configPath,
        `
[watch]
poll_interval_ms = 50
debounce_ms = 20
`,
        "utf-8"
      );
      const ctx = await createMcpContext({ configPath });

      try {
        expect(await ctx.libraryOperations.find("initial2024")).toBeDefined();

        await fs.writeFile(
          libraryPath,
          JSON.stringify([{ id: "synced2024", type: "article-journal", title: "Synced" }]),
          "utf-8"
        );

        await waitFor(async () => (await ctx.libraryOperations.find("synced2024")) ?? null, {
          label: "reload picks up synced2024",
        });
        expect(await ctx.libraryOperations.find("initial2024")).toBeUndefined();
      } finally {
        await ctx.dispose();
      }
    });
  });

  describe("backup", () => {
    const updateAndCountBackups = async (
      options: Partial<Parameters<typeof createMcpContext>[0]>,
      directory: string
    ) => {
      const item = { id: "a", type: "book", title: "Before" };
      await fs.writeFile(libraryPath, JSON.stringify([item]), "utf-8");
      const ctx = await createMcpContext({ configPath, ...options });
      try {
        await ctx.libraryOperations.update("a", { title: "After" });
        await ctx.libraryOperations.save();
      } finally {
        await ctx.dispose();
      }
      return listBackups(getLibraryBackupDirectory(libraryPath, directory)).length;
    };

    beforeEach(async () => {
      const directory = path.join(tempDir, "configured").replace(/\\/g, "/");
      await fs.appendFile(configPath, `\n[backup]\ndirectory = "${directory}"\n`, "utf-8");
    });

    it("backs up to the configured directory before a write", async () => {
      expect(await updateAndCountBackups({}, path.join(tempDir, "configured"))).toBe(1);
    });

    it("applies command-line backup overrides", async () => {
      const directory = path.join(tempDir, "override");
      expect(await updateAndCountBackups({ backup: { directory } }, directory)).toBe(1);
      expect(
        await updateAndCountBackups(
          { backup: { enabled: false } },
          path.join(tempDir, "configured")
        )
      ).toBe(0);
    });
  });

  describe("file change handling", () => {
    it("should reload library on external file change", async () => {
      // Initial library with one reference
      const initialRef = {
        id: "initial2024",
        type: "article-journal",
        title: "Initial Article",
      };
      await fs.writeFile(libraryPath, JSON.stringify([initialRef]), "utf-8");

      const ctx = await createMcpContext({ configPath });

      try {
        expect(await ctx.libraryOperations.getAll()).toHaveLength(1);
        expect(await ctx.libraryOperations.find("initial2024")).toBeDefined();

        // Simulate external file change
        const newRef = {
          id: "external2024",
          type: "article-journal",
          title: "Externally Added",
        };
        await fs.writeFile(libraryPath, JSON.stringify([newRef]), "utf-8");

        // Emit change event manually (simulating file watcher)
        ctx.fileWatcher.emit("change");

        // Poll until the async reload visible effect lands. A fixed
        // setTimeout against the debounce window is timing-sensitive under
        // shared-machine load.
        await waitFor(async () => (await ctx.libraryOperations.find("external2024")) ?? null, {
          label: "reload picks up external2024",
        });

        // Library should be reloaded with new content
        expect(await ctx.libraryOperations.getAll()).toHaveLength(1);
        expect(await ctx.libraryOperations.find("external2024")).toBeDefined();
        expect(await ctx.libraryOperations.find("initial2024")).toBeUndefined();
      } finally {
        await ctx.dispose();
      }
    });

    it("should skip reload for self-write (hash matches)", async () => {
      const ref = {
        id: "test2024",
        type: "article-journal",
        title: "Test Article",
      };
      await fs.writeFile(libraryPath, JSON.stringify([ref]), "utf-8");

      const ctx = await createMcpContext({ configPath });

      try {
        // Add a reference and save (self-write)
        const newItem = {
          id: "added2024",
          type: "article-journal" as const,
          title: "Added Item",
        };
        await ctx.libraryOperations.add(newItem);
        await ctx.libraryOperations.save();

        expect(await ctx.libraryOperations.getAll()).toHaveLength(2);

        // Emit change event (as if file watcher detected the self-write)
        ctx.fileWatcher.emit("change");

        // Wait for async reload attempt
        await new Promise((resolve) => setTimeout(resolve, 50));

        // Library should NOT be reloaded (self-write detected)
        // Both references should still be present
        expect(await ctx.libraryOperations.getAll()).toHaveLength(2);
        expect(await ctx.libraryOperations.find("test2024")).toBeDefined();
        expect(await ctx.libraryOperations.find("added2024")).toBeDefined();
      } finally {
        await ctx.dispose();
      }
    });
  });
});
