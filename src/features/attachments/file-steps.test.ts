import * as fs from "node:fs";
import * as fsPromises from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FilesNotAnsweringError,
  TimeLimit,
  asideName,
  copyIntoFolder,
  deleteStaleWorkingFiles,
  hasPendingFileOperation,
  isSameFile,
  isWorkingName,
  renameIfFree,
  temporaryName,
} from "./file-steps.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return { ...original, copyFile: vi.fn(original.copyFile) };
});

let directory: string;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "file-steps-"));
});

afterEach(() => {
  vi.mocked(fsPromises.copyFile).mockRestore();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("working names", () => {
  it("should tell temporary and set-aside names from others", () => {
    expect(isWorkingName(temporaryName())).toBe(true);
    expect(isWorkingName(asideName())).toBe(true);
    expect(temporaryName()).not.toBe(temporaryName());
    expect(isWorkingName("fulltext.pdf")).toBe(false);
    expect(isWorkingName(".refmgr-notes.tmp")).toBe(false);
  });

  it("should delete those older than a day, and nothing else", async () => {
    const old = Date.now() / 1000 - 25 * 60 * 60;
    const names = { oldTemporary: temporaryName(), oldAside: asideName(), recent: asideName() };
    for (const name of [...Object.values(names), "fulltext.pdf"]) {
      fs.writeFileSync(path.join(directory, name), name);
    }
    for (const name of [names.oldTemporary, names.oldAside, "fulltext.pdf"]) {
      fs.utimesSync(path.join(directory, name), old, old);
    }
    // The time of the last change of the entry itself counts too: a copy can keep its old date
    const now = Date.now() + 25 * 60 * 60 * 1000;
    await deleteStaleWorkingFiles(directory);
    expect(fs.readdirSync(directory).sort()).toEqual(
      [names.oldTemporary, names.oldAside, names.recent, "fulltext.pdf"].sort()
    );
    await deleteStaleWorkingFiles(directory, now);
    expect(fs.readdirSync(directory)).toEqual(["fulltext.pdf"]);
  });

  it("should not fail for a missing folder", async () => {
    await expect(deleteStaleWorkingFiles(path.join(directory, "none"))).resolves.toBeUndefined();
  });
});

describe("TimeLimit", () => {
  it("should give the steps of one write their time together, then fail and touch nothing more", async () => {
    const limit = new TimeLimit("/folder", 300);
    expect(new TimeLimit("/folder")).toMatchObject({ timeoutMs: 5000 });
    await limit.run(() => new Promise((resolve) => setTimeout(resolve, 200)));
    let answer: () => void = () => {};
    const hanging = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const started = performance.now();

    await expect(limit.run(() => hanging)).rejects.toThrow(
      "The folder /folder did not answer within 0.3 s. The result is unknown"
    );
    expect(performance.now() - started).toBeLessThan(250);
    expect(limit.hasTimedOut).toBe(true);
    expect(hasPendingFileOperation()).toBe(true);

    const next = vi.fn(async () => {});
    await expect(limit.run(next)).rejects.toThrow(FilesNotAnsweringError);
    expect(next).not.toHaveBeenCalled();

    answer();
    await hanging;
    await new Promise((resolve) => setImmediate(resolve));
    expect(hasPendingFileOperation()).toBe(false);
  });

  it("should pass on the result and the errors of a step", async () => {
    const limit = new TimeLimit("/folder");
    expect(await limit.run(async () => 42)).toBe(42);
    await expect(limit.run(() => Promise.reject(new Error("EPERM")))).rejects.toThrow("EPERM");
  });
});

describe("renameIfFree", () => {
  it("should rename to a free name", async () => {
    fs.writeFileSync(path.join(directory, "a"), "a");
    await renameIfFree(path.join(directory, "a"), path.join(directory, "b"));
    expect(fs.readdirSync(directory)).toEqual(["b"]);
  });

  it("should refuse a name that is taken, with EEXIST", async () => {
    fs.writeFileSync(path.join(directory, "a"), "a");
    fs.writeFileSync(path.join(directory, "b"), "b");
    await expect(
      renameIfFree(path.join(directory, "a"), path.join(directory, "b"))
    ).rejects.toMatchObject({ code: "EEXIST" });
    expect(fs.readFileSync(path.join(directory, "b"), "utf-8")).toBe("b");
  });
});

describe("isSameFile", () => {
  it("should tell whether two paths lead to one file", async () => {
    fs.writeFileSync(path.join(directory, "a"), "a");
    fs.writeFileSync(path.join(directory, "b"), "a");
    expect(await isSameFile(path.join(directory, "a"), path.join(directory, ".", "a"))).toBe(true);
    expect(await isSameFile(path.join(directory, "a"), path.join(directory, "b"))).toBe(false);
    expect(await isSameFile(path.join(directory, "a"), path.join(directory, "none"))).toBe(false);
  });
});

describe("copyIntoFolder", () => {
  it("should copy under a temporary name, creating the folder", async () => {
    const source = path.join(directory, "source.pdf");
    fs.writeFileSync(source, "pdf");
    const folder = path.join(directory, "ref-1");

    const copy = await copyIntoFolder(source, folder);

    expect(path.dirname(copy)).toBe(folder);
    expect(isWorkingName(path.basename(copy))).toBe(true);
    expect(fs.readFileSync(copy, "utf-8")).toBe("pdf");
  });

  it("should create the folder again if a parallel remove deletes it", async () => {
    const source = path.join(directory, "source.pdf");
    fs.writeFileSync(source, "pdf");
    const folder = path.join(directory, "ref-1");
    const { copyFile } = await vi.importActual<typeof fsPromises>("node:fs/promises");
    vi.mocked(fsPromises.copyFile).mockImplementationOnce(async (from, to, mode) => {
      fs.rmdirSync(folder);
      return copyFile(from, to, mode);
    });

    const copy = await copyIntoFolder(source, folder);

    expect(fs.readFileSync(copy, "utf-8")).toBe("pdf");
  });

  it("should fail for a missing source, and leave nothing", async () => {
    const folder = path.join(directory, "ref-1");
    fs.mkdirSync(folder);
    await expect(copyIntoFolder(path.join(directory, "none"), folder)).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(fs.readdirSync(folder)).toEqual([]);
  });
});
