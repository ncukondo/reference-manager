import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../config/schema.js";
import { Library } from "../core/library.js";
import { getLibraryBackupDirectory, listBackups } from "../utils/backup.js";
import { readWarningsHeader } from "../utils/warnings.js";
import { createServer, startServerWithFileWatcher } from "./index.js";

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

describe("Server", () => {
  let testLibraryPath: string;
  let testPortfilePath: string;
  let library: Library;
  let config: Config;

  beforeAll(async () => {
    // Create test library
    const tmpDir = os.tmpdir();
    testLibraryPath = path.join(tmpDir, `test-library-server-${Date.now()}.json`);
    testPortfilePath = path.join(tmpDir, `test-server-${Date.now()}.port`);

    // Initialize with empty library file
    await fs.writeFile(testLibraryPath, "[]", "utf-8");
    library = await Library.load(testLibraryPath);

    // Create minimal config
    config = {
      library: testLibraryPath,
      logLevel: "info",
      backup: { maxGenerations: 5, maxAgeDays: 30, directory: os.tmpdir() },
      watch: {
        debounceMs: 1000,
        pollIntervalMs: 5000,
        retryIntervalMs: 200,
        maxRetries: 10,
      },
      server: { autoStart: false, autoStopMinutes: 0 },
      citation: {
        defaultStyle: "apa",
        cslDirectory: [],
        defaultLocale: "en-US",
        defaultFormat: "text",
      },
      pubmed: {},
      fulltext: { directory: os.tmpdir() },
    };
  });

  afterAll(async () => {
    // Clean up
    try {
      await fs.unlink(testLibraryPath);
      await fs.unlink(testPortfilePath);
    } catch {
      // Ignore
    }
  });

  it("should create a Hono app", () => {
    const app = createServer(library, config);
    expect(app).toBeDefined();
    expect(typeof app.fetch).toBe("function");
  });

  it("should have health route at /health", async () => {
    const app = createServer(library, config);
    const req = new Request("http://localhost/health");
    const res = await app.fetch(req);

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toEqual({ status: "ok" });
  });

  it("should have references routes at /api/references", async () => {
    const app = createServer(library, config);
    const req = new Request("http://localhost/api/references");
    const res = await app.fetch(req);

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(Array.isArray(data)).toBe(true);
  });

  it("should have add route at /api/add", async () => {
    const app = createServer(library, config);
    const req = new Request("http://localhost/api/add", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ inputs: [] }),
    });
    const res = await app.fetch(req);

    // Empty inputs should return 400
    expect(res.status).toBe(400);
  });
});

describe("startServerWithFileWatcher", () => {
  let tempDir: string;
  let libraryPath: string;
  let config: Config;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "server-file-watcher-test-"));
    libraryPath = path.join(tempDir, "references.json");

    // Create empty library file
    await fs.writeFile(libraryPath, "[]", "utf-8");

    // Create config
    config = {
      library: libraryPath,
      logLevel: "info",
      backup: { maxGenerations: 5, maxAgeDays: 30, directory: tempDir },
      watch: {
        debounceMs: 100,
        pollIntervalMs: 5000,
        retryIntervalMs: 200,
        maxRetries: 10,
      },
      server: { autoStart: false, autoStopMinutes: 0 },
      citation: {
        defaultStyle: "apa",
        cslDirectory: [],
        defaultLocale: "en-US",
        defaultFormat: "text",
      },
      pubmed: {},
      fulltext: { directory: tempDir },
    };
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it("should create server with file watcher", async () => {
    const result = await startServerWithFileWatcher(libraryPath, config);

    try {
      expect(result.app).toBeDefined();
      expect(result.library).toBeDefined();
      expect(result.fileWatcher).toBeDefined();
      expect(typeof result.dispose).toBe("function");
    } finally {
      await result.dispose();
    }
  });

  it("should start file watcher watching the library file", async () => {
    const result = await startServerWithFileWatcher(libraryPath, config);

    try {
      expect(result.fileWatcher.isWatching()).toBe(true);
      expect(result.fileWatcher.getPath()).toBe(libraryPath);
    } finally {
      await result.dispose();
    }
  });

  it("should back up the library before a write through the API", async () => {
    await fs.writeFile(
      libraryPath,
      JSON.stringify([{ id: "a", type: "book", title: "Before" }]),
      "utf-8"
    );
    const result = await startServerWithFileWatcher(libraryPath, config);

    try {
      const response = await result.app.request("/api/references/id/a", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updates: { title: "After" } }),
      });
      expect(response.status).toBe(200);

      const backupDir = getLibraryBackupDirectory(libraryPath, config.backup.directory);
      expect(listBackups(backupDir)).toHaveLength(1);
    } finally {
      await result.dispose();
    }
  });

  it("should return backup warnings in a header and leave the body alone", async () => {
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const item = { id: "a", type: "book", title: "Before" };
    await fs.writeFile(libraryPath, JSON.stringify([item]), "utf-8");
    const blocked = path.join(tempDir, "ファイル");
    await fs.writeFile(blocked, "");
    config.backup.directory = blocked;
    config.attachments = { directory: path.join(tempDir, "attachments") };
    const result = await startServerWithFileWatcher(libraryPath, config);

    try {
      const update = (title: string) =>
        result.app.request("/api/references/id/a", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ updates: { title } }),
        });
      for (const title of ["First", "Second"]) {
        const response = await update(title);
        expect(response.status).toBe(200);
        expect(Object.keys(await response.json())).not.toContain("warnings");
        expect(readWarningsHeader(response.headers)).toEqual([
          expect.stringContaining(`Failed to back up ${libraryPath} to ${blocked}`),
        ]);
      }
      const list = await result.app.request("/api/references");
      expect(readWarningsHeader(list.headers)).toEqual([]);

      const removal = await result.app.request("/api/references/id/a", { method: "DELETE" });
      expect(await removal.json()).toMatchObject({ removed: true, removedItem: { id: "a" } });
      expect(readWarningsHeader(removal.headers)).toEqual([
        expect.stringContaining(`Failed to back up ${libraryPath} to ${blocked}`),
      ]);
    } finally {
      await result.dispose();
      vi.restoreAllMocks();
    }
  });

  it("should reload library on external file change", async () => {
    // Initial library with one reference
    const initialRef = {
      id: "initial2024",
      type: "article-journal",
      title: "Initial Article",
    };
    await fs.writeFile(libraryPath, JSON.stringify([initialRef]), "utf-8");

    const result = await startServerWithFileWatcher(libraryPath, config);

    try {
      expect(await result.library.getAll()).toHaveLength(1);
      expect(await result.library.find("initial2024")).toBeDefined();

      // Simulate external file change
      const newRef = {
        id: "external2024",
        type: "article-journal",
        title: "Externally Added",
      };
      await fs.writeFile(libraryPath, JSON.stringify([newRef]), "utf-8");

      // Emit change event manually (simulating file watcher)
      result.fileWatcher.emit("change");

      // Poll until the async reload visible effect lands. A fixed
      // setTimeout against the debounce window is timing-sensitive under
      // shared-machine load.
      await waitFor(async () => (await result.library.find("external2024")) ?? null, {
        label: "reload picks up external2024",
      });

      // Library should be reloaded with new content
      expect(await result.library.getAll()).toHaveLength(1);
      expect(await result.library.find("external2024")).toBeDefined();
      expect(await result.library.find("initial2024")).toBeUndefined();
    } finally {
      await result.dispose();
    }
  });

  it("should skip reload for self-write (hash matches)", async () => {
    const ref = {
      id: "test2024",
      type: "article-journal",
      title: "Test Article",
    };
    await fs.writeFile(libraryPath, JSON.stringify([ref]), "utf-8");

    const result = await startServerWithFileWatcher(libraryPath, config);

    try {
      // Add a reference and save (self-write)
      const newItem = {
        id: "added2024",
        type: "article-journal" as const,
        title: "Added Item",
      };
      await result.library.add(newItem);
      await result.library.save();

      expect(await result.library.getAll()).toHaveLength(2);

      // Emit change event (as if file watcher detected the self-write)
      result.fileWatcher.emit("change");

      // Wait for async reload attempt
      await new Promise((resolve) => setTimeout(resolve, 50));

      // Library should NOT be reloaded (self-write detected)
      // Both references should still be present
      expect(await result.library.getAll()).toHaveLength(2);
      expect(await result.library.find("test2024")).toBeDefined();
      expect(await result.library.find("added2024")).toBeDefined();
    } finally {
      await result.dispose();
    }
  });

  it("should stop file watcher on dispose", async () => {
    const result = await startServerWithFileWatcher(libraryPath, config);

    expect(result.fileWatcher.isWatching()).toBe(true);

    await result.dispose();

    expect(result.fileWatcher.isWatching()).toBe(false);
  });

  describe("watch config wiring", () => {
    it("forwards pollIntervalMs and runs the stat fallback by default", async () => {
      config.watch.pollIntervalMs = 1234;
      const result = await startServerWithFileWatcher(libraryPath, config);

      try {
        expect(result.fileWatcher.getPollIntervalMs()).toBe(1234);
        expect(result.fileWatcher.isStatPollingActive()).toBe(true);
      } finally {
        await result.dispose();
      }
    });

    it("switches to chokidar polling when watch.usePolling is on", async () => {
      config.watch.usePolling = true;
      const result = await startServerWithFileWatcher(libraryPath, config);

      try {
        expect(result.fileWatcher.isWatching()).toBe(true);
        expect(result.fileWatcher.isStatPollingActive()).toBe(false);
      } finally {
        await result.dispose();
      }
    });

    it.each([
      ["native events + stat fallback", false],
      ["chokidar polling", true],
    ])("reloads an external write with no manual change event (%s)", async (_label, usePolling) => {
      await fs.writeFile(
        libraryPath,
        JSON.stringify([{ id: "initial2024", type: "article-journal", title: "Initial" }]),
        "utf-8"
      );
      config.watch.usePolling = usePolling;
      config.watch.pollIntervalMs = 50;
      config.watch.debounceMs = 20;
      const result = await startServerWithFileWatcher(libraryPath, config);

      try {
        expect(await result.library.find("initial2024")).toBeDefined();

        await fs.writeFile(
          libraryPath,
          JSON.stringify([{ id: "synced2024", type: "article-journal", title: "Synced" }]),
          "utf-8"
        );

        await waitFor(async () => (await result.library.find("synced2024")) ?? null, {
          label: `reload picks up synced2024 (${_label})`,
        });
        expect(await result.library.find("initial2024")).toBeUndefined();
      } finally {
        await result.dispose();
      }
    });
  });

  it("should persist in-memory changes on dispose", async () => {
    // The on-disk file is "[]" (from beforeEach). We mutate the library in
    // memory without calling save(), which simulates the state we care about:
    // unflushed, in-memory pending changes at shutdown time.
    //
    // Note: we intentionally do NOT rewrite the file from the outside here,
    // because an external write would race with FileWatcher's debounced
    // reload — any future tightening of debounceMs could make the in-memory
    // state get clobbered by a reload before dispose() gets a chance to save.
    const result = await startServerWithFileWatcher(libraryPath, config);

    await result.library.add({
      type: "article-journal",
      title: "Unflushed Item",
      author: [{ family: "Doe", given: "Jane" }],
    });

    // Sanity check: on-disk file is still the pre-mutation "[]", so the test
    // really is observing whether dispose() flushes in-memory state, not just
    // echoing what was already on disk.
    const beforeDispose = JSON.parse(await fs.readFile(libraryPath, "utf-8"));
    expect(beforeDispose).toEqual([]);

    await result.dispose();

    const contents = await fs.readFile(libraryPath, "utf-8");
    const persisted = JSON.parse(contents) as Array<{ title?: string }>;
    expect(persisted).toHaveLength(1);
    expect(persisted[0].title).toBe("Unflushed Item");
  });

  it("should skip save() on dispose when no mutations occurred", async () => {
    // Without a dirty-flag short-circuit, dispose() would unconditionally
    // rewrite the library file on every shutdown, wasting I/O and tripping
    // FileWatcher self-write detection for no benefit. Verify that a
    // mutation-free dispose does NOT call save().
    const result = await startServerWithFileWatcher(libraryPath, config);

    const saveSpy = vi.spyOn(result.library, "save");

    try {
      await result.dispose();
      expect(saveSpy).not.toHaveBeenCalled();
    } finally {
      saveSpy.mockRestore();
    }
  });

  it("should call save() on dispose when a mutation occurred", async () => {
    // The complement of the above: after an add() the library is dirty, so
    // dispose() must flush. (The existing 'should persist in-memory changes
    // on dispose' test covers the file contents; this one pins the spy call
    // so a future refactor cannot skip save() unconditionally.)
    const result = await startServerWithFileWatcher(libraryPath, config);

    await result.library.add({
      type: "article-journal",
      title: "Dirty Marker",
    });

    const saveSpy = vi.spyOn(result.library, "save");

    try {
      await result.dispose();
      expect(saveSpy).toHaveBeenCalledTimes(1);
    } finally {
      saveSpy.mockRestore();
    }
  });

  it("should set process.exitCode to 1 when save fails on dispose", async () => {
    const result = await startServerWithFileWatcher(libraryPath, config);

    // Mutate the library so dispose() will attempt to flush — the dirty
    // short-circuit would otherwise skip save() entirely on a clean library
    // and the spy below would never fire.
    await result.library.add({
      type: "article-journal",
      title: "Flush Me",
    });

    const originalExitCode = process.exitCode;
    const saveSpy = vi.spyOn(result.library, "save").mockRejectedValue(new Error("disk full"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      // Reset exitCode so the assertion is unambiguous.
      process.exitCode = undefined;

      // dispose() must NOT throw even when save rejects — throwing would abort
      // watcher cleanup and leave resources dangling. Surfacing the failure
      // via process.exitCode lets the CLI exit non-zero without that risk.
      await expect(result.dispose()).resolves.toBeUndefined();

      expect(process.exitCode).toBe(1);

      // Watcher cleanup must still run even though save failed.
      expect(result.fileWatcher.isWatching()).toBe(false);

      // Error should be surfaced on stderr (via console.error).
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      process.exitCode = originalExitCode;
      saveSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("should serve requests with reloaded library data", async () => {
    const initialRef = {
      id: "server2024",
      type: "article-journal",
      title: "Server Test",
    };
    await fs.writeFile(libraryPath, JSON.stringify([initialRef]), "utf-8");

    const result = await startServerWithFileWatcher(libraryPath, config);

    try {
      // Verify initial data via API
      const req1 = new Request("http://localhost/api/references");
      const res1 = await result.app.fetch(req1);
      const data1 = await res1.json();
      expect(data1).toHaveLength(1);
      expect(data1[0].id).toBe("server2024");

      // Simulate external file change
      const newRef = {
        id: "updated2024",
        type: "article-journal",
        title: "Updated Article",
      };
      await fs.writeFile(libraryPath, JSON.stringify([newRef]), "utf-8");

      // Emit change event
      result.fileWatcher.emit("change");

      // Poll the API until the reload is visible.
      const data2 = await waitFor(
        async () => {
          const req = new Request("http://localhost/api/references");
          const res = await result.app.fetch(req);
          const body = (await res.json()) as Array<{ id: string }>;
          return body.length === 1 && body[0].id === "updated2024" ? body : null;
        },
        { label: "API serves reloaded updated2024" }
      );

      expect(data2).toHaveLength(1);
      expect(data2[0].id).toBe("updated2024");
    } finally {
      await result.dispose();
    }
  });
});
