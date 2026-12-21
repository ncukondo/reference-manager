import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeHash } from "../utils/hash";
import {
  LibrarySaveError,
  deleteStaleTemporaryFiles,
  replaceLibraryFile,
} from "./replace-library-file";

vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs")>();
  return {
    ...original,
    fchownSync: vi.fn(original.fchownSync),
    fsyncSync: vi.fn(original.fsyncSync),
    readFileSync: vi.fn(original.readFileSync),
    renameSync: vi.fn(original.renameSync),
    statSync: vi.fn(original.statSync),
  };
});

const isWindows = process.platform === "win32";
const NEVER = new AbortController().signal;
const OLD = "[]";
const NEW = '[{"id":"new"}]';

const refuse = (code: string) => () => {
  throw Object.assign(new Error(`${code}: refused, rename 'x' -> 'y'`), { code });
};

let directory: string;
let library: string;

const replace = (signal = NEVER) => replaceLibraryFile(library, NEW, computeHash(OLD), signal);
const read = () => fs.readFileSync(library, "utf-8");

beforeEach(() => {
  directory = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "replace-library-")));
  library = path.join(directory, "library.json");
  fs.writeFileSync(library, OLD);
});

afterEach(() => {
  for (const mock of [fs.fchownSync, fs.fsyncSync, fs.readFileSync, fs.renameSync, fs.statSync]) {
    vi.mocked(mock).mockRestore();
  }
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("replaceLibraryFile", () => {
  it("should replace the content and leave no other file", async () => {
    expect(await replace()).toBe(true);
    expect(read()).toBe(NEW);
    expect(fs.readdirSync(directory)).toEqual(["library.json"]);
  });

  it("should write and sync a file beside the library before it renames it", async () => {
    vi.mocked(fs.renameSync).mockImplementationOnce((from, to) => {
      expect(path.dirname(String(from))).toBe(directory);
      expect(to).toBe(library);
      expect(fs.readFileSync(from, "utf-8")).toBe(NEW);
      expect(fs.fsyncSync).toHaveBeenCalledTimes(1);
      expect(read()).toBe(OLD);
    });
    await replace();
    expect(fs.renameSync).toHaveBeenCalledTimes(1);
  });

  it.skipIf(isWindows)("should keep the mode", async () => {
    fs.chmodSync(library, 0o664);
    const umask = process.umask(0o077);
    try {
      await replace();
    } finally {
      process.umask(umask);
    }
    expect(fs.statSync(library).mode & 0o777).toBe(0o664);
  });

  it.skipIf(isWindows)("should give the new file the owner of the library", async () => {
    const { statSync } = await vi.importActual<typeof fs>("node:fs");
    vi.mocked(fs.statSync).mockImplementation(((file: string, options: object) => {
      const stats = statSync(file, options);
      if (stats && file === library) Object.assign(stats, { uid: 12345, gid: 54321 });
      return stats;
    }) as typeof fs.statSync);
    vi.mocked(fs.fchownSync).mockReturnValue(undefined);
    await replace();
    expect(fs.fchownSync).toHaveBeenCalledWith(expect.any(Number), 12345, 54321);

    // Only root may give files away. That must not make the library read-only
    fs.writeFileSync(library, OLD);
    vi.mocked(fs.fchownSync).mockImplementation(refuse("EPERM"));
    expect(await replace()).toBe(true);
  });

  describe("when the library is not the expected one any more", () => {
    const expectUntouched = async (content: string | null) => {
      expect(await replace()).toBe(false);
      expect(fs.renameSync).not.toHaveBeenCalled();
      expect(fs.readdirSync(directory)).toEqual(content === null ? [] : ["library.json"]);
      if (content !== null) expect(read()).toBe(content);
    };

    it("should not replace other content, also not of the same size and time", async () => {
      const { atime, mtime } = fs.statSync(library);
      fs.writeFileSync(library, "{}");
      fs.utimesSync(library, atime, mtime);
      await expectUntouched("{}");
    });

    it("should not replace a file that changes while it is read", async () => {
      const { readFileSync } = await vi.importActual<typeof fs>("node:fs");
      vi.mocked(fs.readFileSync).mockImplementationOnce((file) => {
        const content = readFileSync(file);
        fs.writeFileSync(library, "[1]");
        return content;
      });
      await expectUntouched("[1]");
    });

    it("should not replace a file that was replaced while it was read", async () => {
      const { readFileSync } = await vi.importActual<typeof fs>("node:fs");
      vi.mocked(fs.readFileSync).mockImplementationOnce((file) => {
        const content = readFileSync(file);
        const { atime, mtime } = fs.statSync(library);
        fs.writeFileSync(`${library}.sync`, "{}");
        fs.utimesSync(`${library}.sync`, atime, mtime);
        fs.renameSync(`${library}.sync`, library);
        vi.mocked(fs.renameSync).mockClear();
        return content;
      });
      await expectUntouched("{}");
    });

    it("should not put a file where the library was deleted", async () => {
      fs.rmSync(library);
      await expectUntouched(null);
    });
  });

  describe("when the rename is refused, as on Windows while a program has the file open", () => {
    it.each(["EPERM", "EBUSY", "EACCES"])("should try again after %s", async (code) => {
      vi.mocked(fs.renameSync)
        .mockImplementationOnce(refuse(code))
        .mockImplementationOnce(refuse(code));
      expect(await replace()).toBe(true);
      expect(read()).toBe(NEW);
      expect(fs.readdirSync(directory)).toEqual(["library.json"]);
    });

    it("should look at the library again before each attempt", async () => {
      vi.mocked(fs.renameSync).mockImplementationOnce(() => {
        fs.writeFileSync(library, "[1]");
        return refuse("EPERM")();
      });
      expect(await replace()).toBe(false);
      expect(read()).toBe("[1]");
      expect(fs.renameSync).toHaveBeenCalledTimes(1);
    });

    it("should give up after 2 s and leave everything as it was", async () => {
      vi.mocked(fs.renameSync).mockImplementation(refuse("EBUSY"));
      const start = performance.now();
      const error = await replace().catch((caught) => caught);
      expect(performance.now() - start).toBeGreaterThan(1900);
      expect(performance.now() - start).toBeLessThan(4000);
      expect(error).toBeInstanceOf(LibrarySaveError);
      expect(error.message).toMatch(/^Cannot save .*library\.json.*EBUSY.*not changed/);
      expect(read()).toBe(OLD);
      expect(fs.readdirSync(directory)).toEqual(["library.json"]);
    });

    it("should stop trying when it is interrupted", async () => {
      const controller = new AbortController();
      vi.mocked(fs.renameSync).mockImplementation(() => {
        controller.abort(new Error("interrupted"));
        return refuse("EBUSY")();
      });
      await expect(replace(controller.signal)).rejects.toThrow("interrupted");
      expect(fs.renameSync).toHaveBeenCalledTimes(1);
      expect(fs.readdirSync(directory)).toEqual(["library.json"]);
    });

    it("should not try again after another error", async () => {
      vi.mocked(fs.renameSync).mockImplementation(refuse("ENOSPC"));
      await expect(replace()).rejects.toThrow(LibrarySaveError);
      expect(fs.renameSync).toHaveBeenCalledTimes(1);
      expect(fs.readdirSync(directory)).toEqual(["library.json"]);
    });
  });

  it("should delete the temporary file if it cannot be completed", async () => {
    vi.mocked(fs.fsyncSync).mockImplementationOnce(refuse("ENOSPC"));
    await expect(replace()).rejects.toThrow(/Cannot save .*ENOSPC/);
    expect(read()).toBe(OLD);
    expect(fs.readdirSync(directory)).toEqual(["library.json"]);
  });
});

describe("deleteStaleTemporaryFiles", () => {
  it("should delete only temporary files of this library that are older than a day", () => {
    const uuid = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const otherUuid = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
    const write = (name: string, ageInHours: number) => {
      const time = Date.now() / 1000 - ageInHours * 3600;
      fs.writeFileSync(path.join(directory, name), "");
      fs.utimesSync(path.join(directory, name), time, time);
    };
    write(`library.json.${uuid}.tmp`, 25);
    const kept = [
      `library.json.${otherUuid}.tmp`,
      `other.json.${uuid}.tmp`,
      `libraryxjson.${uuid}.tmp`,
      "library.json.bak.tmp",
      "library.json.1234567",
    ];
    for (const [i, name] of kept.entries()) write(name, i === 0 ? 23 : 25);

    deleteStaleTemporaryFiles(library);
    expect(fs.readdirSync(directory).sort()).toEqual(["library.json", ...kept].sort());
  });

  it("should ignore errors", () => {
    expect(() => deleteStaleTemporaryFiles(path.join(directory, "missing", "x"))).not.toThrow();
  });
});
