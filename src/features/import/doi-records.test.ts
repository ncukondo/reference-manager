import { describe, expect, it } from "vitest";
import { JALC_API_RESPONSE, JALC_DOI, JALC_TITLE } from "../../../test-fixtures/jalc-doi.js";
import { JALC_SUBTITLE_SEPARATOR, jalcToCsl, normalizeDoiRecord } from "./doi-records.js";

/** A JaLC record as the fetcher makes it: mapped, then normalized */
function fromJalc(changes: Record<string, unknown>): Record<string, unknown> {
  const data = { ...JALC_API_RESPONSE.data, ...changes };
  return normalizeDoiRecord(jalcToCsl(data, JALC_DOI), JALC_DOI, {
    subtitleSeparator: JALC_SUBTITLE_SEPARATOR,
  });
}

describe("normalizeDoiRecord", () => {
  it("joins a subtitle with ': ' unless the title already holds it", () => {
    expect(normalizeDoiRecord({ title: "T", subtitle: "S" }, "10.1/x").title).toBe("T: S");
    expect(normalizeDoiRecord({ title: "T: S", subtitle: ["S"] }, "10.1/x").title).toBe("T: S");
    expect(normalizeDoiRecord({ subtitle: "S" }, "10.1/x").title).toBe("S");
    expect(normalizeDoiRecord({ title: "T", subtitle: "S" }, "10.1/x")).not.toHaveProperty(
      "subtitle"
    );
  });

  it("keeps the first of several ISSNs, written NNNN-NNNN", () => {
    expect(normalizeDoiRecord({ ISSN: ["1234567x", "8765-4321"] }, "10.1/x").ISSN).toBe(
      "1234-567X"
    );
    expect(normalizeDoiRecord({ ISSN: "not an issn" }, "10.1/x").ISSN).toBe("not an issn");
  });

  it("takes the first of a list of original titles", () => {
    expect(normalizeDoiRecord({ "original-title": ["O", "P"] }, "10.1/x")["original-title"]).toBe(
      "O"
    );
  });

  it("names Crossref's blog posts as citation-js does", () => {
    const record = { type: "posted-content", subtype: "other", member: "31795" };
    expect(normalizeDoiRecord(record, "10.1/x").type).toBe("post-weblog");
  });
});

describe("JaLC records", () => {
  it("join the subtitle as JaLC does at doi.org", () => {
    expect(fromJalc({}).title).toBe(JALC_TITLE);
  });

  it("take the print ISSN first, as doi.org does", () => {
    const journal_id_list = [
      { journal_id: "2185-0453", type: "ISSN", issn_type: "online" },
      { journal_id: "0386-9644", type: "ISSN", issn_type: "print" },
    ];
    expect(fromJalc({ journal_id_list }).ISSN).toBe("0386-9644");
  });

  it.each([
    ["01", "book"],
    ["02", "report"],
    ["03", "thesis"],
    ["04", "book"],
    [undefined, "book"],
  ])("name a book of classification %s a %s", (book_classification, type) => {
    expect(fromJalc({ content_type: "BK", book_classification }).type).toBe(type);
  });

  it("name research data a dataset", () => {
    expect(fromJalc({ content_type: "RD" }).type).toBe("dataset");
  });

  it.each([
    ["a string", "978-4-00-000000-0"],
    ["a list", ["978-4-00-000000-0", "4-00-000000-0"]],
    ["a list of entries", [{ isbn: "978-4-00-000000-0" }]],
  ])("keep the ISBN given as %s", (_label, isbn) => {
    expect(fromJalc({ content_type: "BK", isbn }).ISBN).toBe("978-4-00-000000-0");
  });

  it("keep an ISBN of the identifier list", () => {
    const journal_id_list = [{ journal_id: "978-4-00-000000-0", type: "ISBN" }];
    expect(fromJalc({ content_type: "BK", journal_id_list }).ISBN).toBe("978-4-00-000000-0");
  });

  it("put the article number in page when there are no pages", () => {
    const record = fromJalc({ first_page: undefined, last_page: undefined, article_number: "e12" });
    expect(record.page).toBe("e12");
    expect(record).not.toHaveProperty("number");
  });

  it("keep the pages when there are both pages and an article number", () => {
    expect(fromJalc({ article_number: "e12" }).page).toBe("318-319");
  });
});
