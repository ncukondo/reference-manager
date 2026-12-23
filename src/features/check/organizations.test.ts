/**
 * Organizations as authors, which Crossref gives as `name` (#187)
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { queryCrossref } from "./crossref-client.js";
import { compareMetadata } from "./metadata-comparator.js";

vi.mock("../import/rate-limiter.js", () => ({
  getRateLimiter: () => ({ acquire: () => Promise.resolve() }),
}));

const WHO = "World Health Organization";
const TITLE = "A Study of Something";

/** The metadata read from a Crossref record with these authors */
async function remoteWith(author: unknown[]) {
  vi.stubGlobal("fetch", async () =>
    Response.json({ status: "ok", message: { DOI: "10.1234/test", title: [TITLE], author } })
  );
  const result = await queryCrossref("10.1234/test");
  if (!result.success || !result.metadata) throw new Error("no metadata");
  return result.metadata;
}

describe("organizations in check (#187)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("should read the name of an organization as a literal", async () => {
    const remote = await remoteWith([
      { family: "Smith", given: "John", sequence: "first" },
      { name: WHO, sequence: "additional", affiliation: [] },
    ]);
    expect(remote.author).toEqual([{ family: "Smith", given: "John" }, { literal: WHO }]);
  });

  it("should find no change when both have the organization", async () => {
    const remote = await remoteWith([{ name: WHO }, { family: "Smith", given: "John" }]);
    const author = [{ literal: WHO }, { family: "Smith", given: "John" }];
    expect(compareMetadata({ title: TITLE, author }, remote).classification).toBe("no_change");
  });

  it("should find no change for an organization stored as a family name", async () => {
    const remote = await remoteWith([{ name: WHO }]);
    const local = { title: TITLE, author: [{ family: WHO }] };
    expect(compareMetadata(local, remote).classification).toBe("no_change");
  });

  it("should show organizations in the difference", async () => {
    const remote = await remoteWith([{ name: WHO }, { family: "Smith", given: "John" }]);
    const result = compareMetadata({ title: TITLE, author: [{ literal: WHO }] }, remote);
    expect(result.classification).toBe("metadata_outdated");
    expect(result.fieldDiffs).toEqual([
      { field: "author", local: WHO, remote: `${WHO}; Smith, John` },
    ]);
  });

  it("should report an organization stored as a person, and another one, as a mismatch", async () => {
    const remote = await remoteWith([{ name: WHO }]);
    for (const [name, local] of [
      [{ family: "Organization", given: "World Health" }, "Organization, World Health"],
      [{ literal: "Example Society" }, "Example Society"],
    ] as const) {
      const result = compareMetadata({ title: TITLE, author: [name] }, remote);
      expect(result.classification).toBe("metadata_mismatch");
      expect(result.fieldDiffs).toEqual([{ field: "author", local, remote: WHO }]);
    }
  });
});
