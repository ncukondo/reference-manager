import { describe, expect, it } from "vitest";
import { CSL_TYPES, findInvalidValues } from "./value-checks";

describe("findInvalidValues", () => {
  it("accepts valid values", () => {
    expect(
      findInvalidValues({
        id: "smith2024",
        type: "article-journal",
        issued: { "date-parts": [[2024, 2, 29]] },
        accessed: { "date-parts": [[2024], [2025, 12, 31]], season: "spring" },
        title: "",
      })
    ).toEqual([]);
  });

  it("accepts every CSL 1.0.2 type", () => {
    for (const type of CSL_TYPES) expect(findInvalidValues({ type })).toEqual([]);
    expect(CSL_TYPES).toContain("article-journal");
    expect(CSL_TYPES).toContain("software");
    expect(CSL_TYPES).toContain("legal_case");
  });

  it("rejects an unknown type and names some valid ones", () => {
    const [issue] = findInvalidValues({ type: "nonsense" });
    expect(issue?.field).toBe("type");
    expect(issue?.message).toContain('"nonsense" is not a CSL type');
    expect(issue?.message).toContain("article-journal");
  });

  it.each(["", "  "])("rejects the id %j", (id) => {
    expect(findInvalidValues({ id })).toEqual([{ field: "id", message: "must not be empty" }]);
  });

  it.each([
    [
      [[2021, 13, 45]],
      "month 13 is not between 1 and 12, nor a season (13–16, 21–24) without a day",
    ],
    [[[2021, 0]], "month 0 is not between 1 and 12, nor a season (13–16, 21–24) without a day"],
    [[[2021, 17]], "month 17 is not between 1 and 12, nor a season (13–16, 21–24) without a day"],
    [[[2021, 25]], "month 25 is not between 1 and 12, nor a season (13–16, 21–24) without a day"],
    [
      [[2021, 21, 1]],
      "month 21 is not between 1 and 12, nor a season (13–16, 21–24) without a day",
    ],
    [[[100, 2, 29]], "day 29 is not in 100-02"],
    [[[2021, 2, 29]], "day 29 is not in 2021-02"],
    [[[2021, 4, 31]], "day 31 is not in 2021-04"],
    [[[2021, 1, 0]], "day 0 is not in 2021-01"],
    [[[2021.5]], "2021.5 is not a whole number"],
    [[[2021, 1, 2, 3]], "a date has at most year, month and day"],
    [
      [[2020], [2021, 0]],
      "month 0 is not between 1 and 12, nor a season (13–16, 21–24) without a day",
    ],
  ])("rejects the date-parts %j", (parts, message) => {
    const issues = findInvalidValues({ issued: { "date-parts": parts } });
    expect(issues).toEqual([{ field: "issued", message }]);
  });

  it("checks a raw date that has the form YYYY-MM-DD", () => {
    expect(findInvalidValues({ accessed: { raw: "2021-13-45" } })).toEqual([
      {
        field: "accessed",
        message: "month 13 is not between 1 and 12, nor a season (13–16, 21–24) without a day",
      },
    ]);
    expect(findInvalidValues({ issued: { raw: "2021-02-28" } })).toEqual([]);
    // Other forms are left to the citation processor
    expect(findInvalidValues({ issued: { raw: "Spring 2021" } })).toEqual([]);
  });

  // As citeproc-js reads them: 13–16 (CSL) and 21–24 (EDTF) are spring, summer, autumn, winter
  it.each([13, 16, 21, 24])("accepts the season month %i without a day", (month) => {
    expect(findInvalidValues({ issued: { "date-parts": [[2021, month]] } })).toEqual([]);
    expect(findInvalidValues({ issued: { raw: `2021-${month}` } })).toEqual([]);
  });

  // Date.UTC would take years 0–99 for 1900–1999
  it.each([
    [0, 2, 29],
    [4, 2, 29],
    [2000, 2, 29],
  ])("accepts the leap day %i-%i-%i", (...parts) => {
    expect(findInvalidValues({ issued: { "date-parts": [parts] } })).toEqual([]);
  });

  it("accepts a raw leap day of the year 0", () => {
    expect(findInvalidValues({ issued: { raw: "0000-02-29" } })).toEqual([]);
  });

  it("leaves values of the wrong type to the schema", () => {
    expect(findInvalidValues({ id: 1, type: null, issued: "2021" })).toEqual([]);
  });

  it("checks only the fields given", () => {
    expect(findInvalidValues({ title: "x" })).toEqual([]);
  });
});
