import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  collectWarnings,
  formatWarningsHeader,
  readWarningsHeader,
  reportWarning,
} from "./warnings";

describe("warnings", () => {
  const stderr = () => vi.mocked(process.stderr.write).mock.calls.map(([text]) => text);

  beforeEach(() => {
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes to stderr outside of a collected operation", () => {
    reportWarning("problem");
    expect(stderr()).toEqual(["Warning: problem\n"]);
  });

  it("gives overlapping operations only their own warnings, without duplicates", async () => {
    const operation = (name: string, ms: number) =>
      collectWarnings(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
        reportWarning(name);
        reportWarning(name);
        return name;
      });

    const results = await Promise.all([operation("a", 10), operation("b", 1)]);

    expect(results).toEqual([
      { result: "a", warnings: ["a"] },
      { result: "b", warnings: ["b"] },
    ]);
  });

  it("can skip stderr while still informing the operation", async () => {
    const { warnings } = await collectWarnings(async () =>
      reportWarning("repeated", { log: false })
    );
    expect(warnings).toEqual(["repeated"]);
    expect(stderr()).toEqual([]);
  });

  it("round-trips any text through an HTTP header", () => {
    const warnings = ["日本語のパス, with comma", "line\nbreak", "100%"];
    const headers = new Headers({ x: formatWarningsHeader(warnings) });
    const value = headers.get("x") ?? "";
    expect(readWarningsHeader(new Headers({ "X-Reference-Manager-Warnings": value }))).toEqual(
      warnings
    );
  });

  it("ignores a missing or malformed header", () => {
    expect(readWarningsHeader(new Headers())).toEqual([]);
    expect(readWarningsHeader(new Headers({ "X-Reference-Manager-Warnings": "%" }))).toEqual([]);
    expect(readWarningsHeader(undefined)).toEqual([]);
  });
});
