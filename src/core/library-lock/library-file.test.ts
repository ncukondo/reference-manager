import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLibraryFile } from "./library-file";

vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs")>();
  return {
    ...original,
    linkSync: vi.fn(original.linkSync),
    rmSync: vi.fn(original.rmSync),
    writeFileSync: vi.fn(original.writeFileSync),
  };
});

const fail = (code: string) => () => {
  throw Object.assign(new Error(code), { code });
};

let directory: string;
let library: string;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "library-file-"));
  library = path.join(directory, "library.json");
});

afterEach(() => {
  vi.mocked(fs.linkSync).mockRestore();
  vi.mocked(fs.rmSync).mockRestore();
  vi.mocked(fs.writeFileSync).mockRestore();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("createLibraryFile", () => {
  it("should create an empty library, with its directory and nothing else", () => {
    const file = path.join(directory, "new", "folder", "library.json");
    expect(createLibraryFile(file)).toBe(true);
    expect(fs.readFileSync(file, "utf-8")).toBe("[]");
    expect(fs.readdirSync(path.dirname(file))).toEqual(["library.json"]);
  });

  it("should leave an existing file alone", () => {
    fs.writeFileSync(library, "content");
    expect(createLibraryFile(library)).toBe(false);
    expect(fs.readFileSync(library, "utf-8")).toBe("content");
    expect(fs.readdirSync(directory)).toEqual(["library.json"]);
  });

  it("should show the file only once it is complete", () => {
    vi.mocked(fs.linkSync).mockImplementationOnce((source, target) => {
      expect(target).toBe(library);
      expect(fs.existsSync(library)).toBe(false);
      expect(fs.readFileSync(source, "utf-8")).toBe("[]");
      fs.copyFileSync(source, target);
    });
    expect(createLibraryFile(library)).toBe(true);
    expect(fs.linkSync).toHaveBeenCalledTimes(1);
  });

  it("should succeed even if the temporary file cannot be deleted", () => {
    // On Windows, for example while a virus scanner reads it
    vi.mocked(fs.rmSync).mockImplementation(fail("EBUSY"));
    expect(createLibraryFile(library)).toBe(true);
    expect(createLibraryFile(library)).toBe(false);
    expect(fs.readFileSync(library, "utf-8")).toBe("[]");
  });

  it("should leave nothing behind if the disk is full", () => {
    vi.mocked(fs.writeFileSync).mockImplementation(fail("ENOSPC"));
    expect(() => createLibraryFile(library)).toThrow("ENOSPC");
    expect(fs.readdirSync(directory)).toEqual([]);
  });

  describe("where hard links are not supported", () => {
    beforeEach(() => {
      vi.mocked(fs.linkSync).mockImplementation(fail("EPERM"));
    });

    it("should create the library", () => {
      expect(createLibraryFile(library)).toBe(true);
      expect(fs.readFileSync(library, "utf-8")).toBe("[]");
      expect(fs.readdirSync(directory)).toEqual(["library.json"]);
    });

    it("should not replace a file that appeared in the meantime", () => {
      vi.mocked(fs.linkSync).mockImplementation(() => {
        fs.writeFileSync(library, "content");
        return fail("EPERM")();
      });
      expect(createLibraryFile(library)).toBe(false);
      expect(fs.readFileSync(library, "utf-8")).toBe("content");
    });

    it("should leave nothing behind if the disk becomes full", () => {
      vi.mocked(fs.linkSync).mockImplementation(() => {
        vi.mocked(fs.writeFileSync).mockImplementation(fail("ENOSPC"));
        return fail("EPERM")();
      });
      expect(() => createLibraryFile(library)).toThrow("ENOSPC");
      expect(fs.readdirSync(directory)).toEqual([]);
    });
  });

  it.skipIf(process.platform === "win32")(
    "should refuse a symbolic link whose target is missing",
    () => {
      const target = path.join(directory, "not mounted", "library.json");
      fs.symlinkSync(target, library);
      expect(() => createLibraryFile(library)).toThrow(/symbolic link.*not mounted/);
      expect(fs.readlinkSync(library)).toBe(target);
      expect(fs.existsSync(target)).toBe(false);
    }
  );
});
