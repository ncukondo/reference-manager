import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getLockDirectory, getLockFileName } from "./lock-place";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getLockDirectory", () => {
  // Only the path is computed here: nothing is read or written there
  it.each([undefined, ""])("should be in the account's home if the variable is %j", (value) => {
    vi.stubEnv("REFERENCE_MANAGER_LOCK_DIR", value);
    vi.stubEnv("HOME", os.tmpdir());
    vi.stubEnv("USERPROFILE", os.tmpdir());
    expect(getLockDirectory()).toBe(
      path.join(os.userInfo().homedir, ".reference-manager", "locks")
    );
  });

  it("should be the directory in REFERENCE_MANAGER_LOCK_DIR", () => {
    const directory = path.join(os.tmpdir(), "my locks");
    vi.stubEnv("REFERENCE_MANAGER_LOCK_DIR", directory);
    expect(getLockDirectory()).toBe(directory);
  });

  it.each(["locks", "./locks", "~/locks"])(
    "should refuse %s, which means another directory in each working directory",
    (directory) => {
      vi.stubEnv("REFERENCE_MANAGER_LOCK_DIR", directory);
      expect(() => getLockDirectory()).toThrow(/REFERENCE_MANAGER_LOCK_DIR.*absolute/);
    }
  );
});

describe.runIf(process.platform === "win32")("getLockDirectory on Windows", () => {
  it.each(["\\locks", "/locks", "C:locks"])(
    "should refuse %s, which depends on the current drive or its current directory",
    (directory) => {
      vi.stubEnv("REFERENCE_MANAGER_LOCK_DIR", directory);
      expect(() => getLockDirectory()).toThrow(/absolute/);
    }
  );

  it.each(["C:\\locks", "c:/locks", "\\\\server\\share\\locks"])(
    "should accept %s",
    (directory) => {
      vi.stubEnv("REFERENCE_MANAGER_LOCK_DIR", directory);
      expect(getLockDirectory()).toBe(directory);
    }
  );
});

describe("getLockFileName", () => {
  it("should be the same for every spelling of a path that some file system treats as equal", () => {
    const composed = "/data/R\u00e9f\u00e9rences/library.json";
    const name = getLockFileName(composed);
    expect(getLockFileName(composed.normalize("NFD"))).toBe(name);
    expect(getLockFileName(composed.toUpperCase())).toBe(name);
  });

  it("should be one of 256 names", () => {
    const names = new Set<string>();
    for (let i = 0; i < 5000; i++) names.add(getLockFileName(`/data/${i}/library.json`));
    expect(names.size).toBe(256);
    for (const name of names) expect(name).toMatch(/^library-[0-9a-f]{2}\.sqlite$/);
  });

  it("should never change, as another version would then use another lock", () => {
    expect(getLockFileName("/data/library.json")).toBe("library-29.sqlite");
  });
});
