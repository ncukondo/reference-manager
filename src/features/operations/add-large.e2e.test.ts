/** Adding many references to a large library: other processes must not wait long (ADR-018). */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createReferences } from "../../../test-fixtures/large-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import * as lock from "../../core/library-lock/index.js";
import { Library } from "../../core/library.js";
import { detectDuplicate } from "../duplicate/detector.js";
import { addReferences } from "./add.js";

vi.mock("../../core/library-lock/index.js", async (importOriginal) => {
  const original = await importOriginal<typeof lock>();
  return { ...original, withLibraryLock: vi.fn(original.withLibraryLock) };
});

let directory: string;
let library: string;

beforeAll(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "add-large-"));
  library = path.join(directory, "library.json");
});

afterAll(() => {
  fs.rmSync(directory, { recursive: true, force: true });
});

/**
 * The goal is 1 s on an ordinary computer (it takes 0.5-0.8 s). CI can be slower, and other test files
 * run at the same time, hence more here. The search without an index takes at least 20 s (about 50 ms
 * for each of the 1,000 references), so a limit far below that still fails if the index is not used.
 *
 * The Windows runner of GitHub Actions takes 1.5-3 times as long as Linux with the same commit: 1.5-3 s,
 * and in one run 7.1, 3.7 and 3.3 s, where Linux took 1-1.8 s (#161). The runner is slower, not the
 * code: the time is measured inside the lock, so the limit there is twice as high.
 */
const MAX_LOCK_MS = process.platform === "win32" ? 6000 : 3000;
const MAX_ATTEMPTS = 3;

/** How long each call has held the lock */
function measureLock(): number[] {
  const { withLibraryLock } = lock;
  const times: number[] = [];
  vi.mocked(lock.withLibraryLock).mockImplementation((file, options, action) => {
    vi.mocked(lock.withLibraryLock).mockRestore();
    return withLibraryLock(file, options, async (...args) => {
      const start = performance.now();
      try {
        return await action(...args);
      } finally {
        times.push(performance.now() - start);
      }
    });
  });
  return times;
}

it("holds the lock only briefly to add 1,000 references to 7,700, and finds the same duplicates", async () => {
  const existing = createReferences(7700, "old");
  // Every fifth is a duplicate, by its DOI, its PMID, or its title with authors and year
  const types = ["doi", "pmid", "title-author-year"] as const;
  const originalOf = (i: number) => existing[i * 6 + 1] as CslItem;
  const imported = createReferences(1000, "new").map((item, i): CslItem => {
    const { DOI, PMID, ...old } = originalOf(i) as CslItem & { DOI: string; PMID: string };
    const duplicates = [
      { ...item, DOI },
      { ...item, PMID },
      { ...old, id: item.id },
    ];
    return (i % 5 === 0 && duplicates[(i / 5) % 3]) || item;
  });
  const file = path.join(directory, "import.json");
  fs.writeFileSync(file, JSON.stringify(imported));
  const add = async () => {
    fs.writeFileSync(library, JSON.stringify(existing, null, 2));
    const instance = await Library.load(library, {
      backup: { directory: path.join(directory, "backups"), maxGenerations: 50, maxAgeDays: 365 },
    });
    const held = measureLock();
    const result = await addReferences([file], instance, {});
    expect(held).toHaveLength(1);
    return { result, held: held[0] as number };
  };

  const attempts = [await add()];
  while (attempts.every(({ held }) => held >= MAX_LOCK_MS) && attempts.length < MAX_ATTEMPTS) {
    attempts.push(await add());
  }
  const { result } = attempts[0] as (typeof attempts)[0];

  const expected = Array.from({ length: 200 }, (_, i) => ({
    source: file,
    existingId: originalOf(i * 5).id,
    duplicateType: types[i % 3],
  }));
  expect(result.skipped).toEqual(expected);
  // The search through all takes about 50 ms per item, so only some of them
  for (const [i, { existingId, duplicateType }] of expected.slice(0, 30).entries()) {
    const [match] = detectDuplicate(imported[i * 5] as CslItem, existing).matches;
    expect([match?.existing.id, match?.type]).toEqual([existingId, duplicateType]);
  }
  expect(result.added).toHaveLength(800);
  expect(JSON.parse(fs.readFileSync(library, "utf-8"))).toHaveLength(8500);
  const times = attempts.map(({ held }) => Math.round(held));
  console.log(`Lock held for ${times} ms`);
  expect(Math.min(...times)).toBeLessThan(MAX_LOCK_MS);
}, 120000);
