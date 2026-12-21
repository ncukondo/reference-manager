import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reportWarning } from "./warnings";

describe("warnings", () => {
  const stderr = () => vi.mocked(process.stderr.write).mock.calls.map(([text]) => text);

  beforeEach(() => {
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes to stderr", () => {
    reportWarning("problem");
    expect(stderr()).toEqual(["Warning: problem\n"]);
  });
});
