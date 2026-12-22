import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KEEP_EDIT_TEXT_DAYS,
  createTempFile,
  deleteTempFile,
  getEditTextDirectory,
  openEditor,
  prepareEditTextDirectory,
  readTempFile,
  removeOldEditTexts,
} from "./edit-session.js";

const isWindows = process.platform === "win32";

// Mock child_process
vi.mock("node:child_process", () => ({
  spawnSync: vi.fn(),
}));

describe("edit-session", () => {
  let tempFiles: string[] = [];

  beforeEach(() => {
    tempFiles = [];
  });

  afterEach(() => {
    // Cleanup any temp files created during tests
    for (const file of tempFiles) {
      try {
        fs.unlinkSync(file);
      } catch {
        // Ignore cleanup errors
      }
    }
  });

  describe("createTempFile", () => {
    it("creates a temp file with yaml extension", () => {
      const content = "- id: test";
      const filePath = createTempFile(content, "yaml");
      tempFiles.push(filePath);

      expect(filePath).toMatch(/\.yaml$/);
      expect(fs.existsSync(filePath)).toBe(true);
      expect(fs.readFileSync(filePath, "utf-8")).toBe(content);
    });

    it("creates a temp file with json extension", () => {
      const content = '[{"id": "test"}]';
      const filePath = createTempFile(content, "json");
      tempFiles.push(filePath);

      expect(filePath).toMatch(/\.json$/);
      expect(fs.existsSync(filePath)).toBe(true);
      expect(fs.readFileSync(filePath, "utf-8")).toBe(content);
    });

    it("creates file in system temp directory", () => {
      const filePath = createTempFile("test", "yaml");
      tempFiles.push(filePath);

      const tmpDir = os.tmpdir();
      expect(filePath.startsWith(tmpDir)).toBe(true);
    });

    it("creates the file in the folder of the account in the temp directory", () => {
      const filePath = createTempFile("test", "yaml");
      tempFiles.push(filePath);

      expect(path.dirname(filePath)).toBe(getEditTextDirectory());
    });

    it.skipIf(isWindows)("creates the file for the account only (0600)", () => {
      const filePath = createTempFile("test", "yaml");
      tempFiles.push(filePath);

      expect(fs.statSync(filePath).mode & 0o777).toBe(0o600);
    });

    it("creates file with ref-edit prefix", () => {
      const filePath = createTempFile("test", "yaml");
      tempFiles.push(filePath);

      const fileName = path.basename(filePath);
      expect(fileName).toMatch(/^ref-edit-/);
    });

    it("gives two edits started in the same millisecond their own files", () => {
      const now = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
      try {
        const first = createTempFile("first", "yaml");
        const second = createTempFile("second", "yaml");
        tempFiles.push(first, second);

        expect(second).not.toBe(first);
        expect(fs.readFileSync(first, "utf-8")).toBe("first");
        expect(fs.readFileSync(second, "utf-8")).toBe("second");
      } finally {
        now.mockRestore();
      }
    });
  });

  describe("openEditor", () => {
    it("spawns editor with file path", async () => {
      const { spawnSync } = await import("node:child_process");
      const mockSpawnSync = vi.mocked(spawnSync);
      mockSpawnSync.mockReturnValue({ status: 0 } as ReturnType<typeof spawnSync>);

      const exitCode = openEditor("vim", "/tmp/test.yaml");

      expect(mockSpawnSync).toHaveBeenCalledWith('vim "/tmp/test.yaml"', {
        stdio: "inherit",
        shell: true,
      });
      expect(exitCode).toBe(0);
    });

    it("returns non-zero exit code on error", async () => {
      const { spawnSync } = await import("node:child_process");
      const mockSpawnSync = vi.mocked(spawnSync);
      mockSpawnSync.mockReturnValue({ status: 1 } as ReturnType<typeof spawnSync>);

      const exitCode = openEditor("vim", "/tmp/test.yaml");
      expect(exitCode).toBe(1);
    });

    it("returns 1 when status is null", async () => {
      const { spawnSync } = await import("node:child_process");
      const mockSpawnSync = vi.mocked(spawnSync);
      mockSpawnSync.mockReturnValue({ status: null } as ReturnType<typeof spawnSync>);

      const exitCode = openEditor("vim", "/tmp/test.yaml");
      expect(exitCode).toBe(1);
    });
  });

  describe("readTempFile", () => {
    it("reads content from temp file", () => {
      const content = "test content";
      const filePath = path.join(os.tmpdir(), `test-${Date.now()}.yaml`);
      fs.writeFileSync(filePath, content, "utf-8");
      tempFiles.push(filePath);

      const result = readTempFile(filePath);
      expect(result).toBe(content);
    });
  });

  describe("deleteTempFile", () => {
    it("deletes the temp file", () => {
      const filePath = path.join(os.tmpdir(), `test-${Date.now()}.yaml`);
      fs.writeFileSync(filePath, "test", "utf-8");

      expect(fs.existsSync(filePath)).toBe(true);
      deleteTempFile(filePath);
      expect(fs.existsSync(filePath)).toBe(false);
    });

    it("does not throw if file does not exist", () => {
      const filePath = "/tmp/nonexistent-file.yaml";
      expect(() => deleteTempFile(filePath)).not.toThrow();
    });
  });

  describe("removeOldEditTexts", () => {
    const DAY = 24 * 60 * 60 * 1000;
    const now = new Date("2026-12-22T12:00:00Z").getTime();
    let directory: string;

    /** A file in the folder, last changed `days` days before `now` */
    function file(name: string, days: number): string {
      const filePath = path.join(directory, name);
      fs.writeFileSync(filePath, "text");
      const time = new Date(now - days * DAY);
      fs.utimesSync(filePath, time, time);
      return filePath;
    }

    beforeEach(() => {
      directory = fs.mkdtempSync(path.join(os.tmpdir(), "edit-texts-"));
    });

    afterEach(() => {
      fs.rmSync(directory, { recursive: true, force: true });
    });

    it("keeps texts for 7 days", () => {
      expect(KEEP_EDIT_TEXT_DAYS).toBe(7);
    });

    it("deletes the texts that were last changed more than 7 days ago", () => {
      const old = file("ref-edit-1700000000000-0a1b2c3d.yaml", 8);
      const oldJson = file("ref-edit-1700000000001-0a1b2c3d.json", 30);
      const recent = file("ref-edit-1800000000000-0a1b2c3d.yaml", 6);

      expect(removeOldEditTexts(directory, now).sort()).toEqual([old, oldJson].sort());
      expect(fs.existsSync(old)).toBe(false);
      expect(fs.existsSync(oldJson)).toBe(false);
      expect(fs.existsSync(recent)).toBe(true);
    });

    it("leaves other files and folders alone, however old", () => {
      const other = file("notes.yaml", 100);
      const otherExtension = file("ref-edit-1700000000000-0a1b2c3d.txt", 100);
      const folder = path.join(directory, "ref-edit-folder.yaml");
      fs.mkdirSync(folder);
      const time = new Date(now - 100 * DAY);
      fs.utimesSync(folder, time, time);

      expect(removeOldEditTexts(directory, now)).toEqual([]);
      expect(fs.existsSync(other)).toBe(true);
      expect(fs.existsSync(otherExtension)).toBe(true);
      expect(fs.existsSync(folder)).toBe(true);
    });

    it("does nothing if the folder does not exist", () => {
      expect(removeOldEditTexts(path.join(directory, "missing"), now)).toEqual([]);
    });
  });

  describe("getEditTextDirectory", () => {
    it.skipIf(isWindows)("names the account, as accounts can share the temp directory", () => {
      const uid = (process.getuid as () => number)();
      expect(getEditTextDirectory()).toBe(
        path.join(os.tmpdir(), `reference-manager-${uid}`, "edit")
      );
    });

    // Windows gives each account a temp directory of its own (%LOCALAPPDATA%\Temp)
    it.runIf(isWindows)("uses the temp directory of the account on Windows", () => {
      expect(getEditTextDirectory()).toBe(path.join(os.tmpdir(), "reference-manager", "edit"));
    });
  });

  describe("prepareEditTextDirectory", () => {
    let base: string;
    let directory: string;

    beforeEach(() => {
      base = fs.mkdtempSync(path.join(os.tmpdir(), "edit-dir-"));
      directory = path.join(base, "account", "edit");
    });

    afterEach(() => {
      vi.restoreAllMocks();
      fs.rmSync(base, { recursive: true, force: true });
    });

    it("creates the folder and its parent if they do not exist", () => {
      expect(prepareEditTextDirectory(directory)).toBe(directory);
      expect(fs.statSync(directory).isDirectory()).toBe(true);
      expect(prepareEditTextDirectory(directory)).toBe(directory);
    });

    describe.skipIf(isWindows)("on systems with file modes", () => {
      it("creates both for the account only (0700)", () => {
        prepareEditTextDirectory(directory);

        expect(fs.statSync(directory).mode & 0o777).toBe(0o700);
        expect(fs.statSync(path.dirname(directory)).mode & 0o777).toBe(0o700);
      });

      it("refuses a folder that others can write to", () => {
        fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
        fs.chmodSync(directory, 0o777);

        expect(() => prepareEditTextDirectory(directory)).toThrow(directory);
      });

      it("refuses a folder in a parent that others can write to", () => {
        fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
        fs.chmodSync(path.dirname(directory), 0o775);

        expect(() => prepareEditTextDirectory(directory)).toThrow(path.dirname(directory));
      });

      it("refuses a link in place of the folder", () => {
        const elsewhere = path.join(base, "elsewhere");
        fs.mkdirSync(elsewhere, { mode: 0o700 });
        fs.mkdirSync(path.dirname(directory), { mode: 0o700 });
        fs.symlinkSync(elsewhere, directory);

        expect(() => prepareEditTextDirectory(directory)).toThrow(directory);
      });

      it("refuses a folder of another account", () => {
        prepareEditTextDirectory(directory);
        const uid = (process.getuid as () => number)();
        vi.spyOn(process, "getuid").mockReturnValue(uid + 1);

        expect(() => prepareEditTextDirectory(directory)).toThrow(/Cannot keep the text to edit/);
      });
    });
  });
});
