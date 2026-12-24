import { describe, expect, it } from "vitest";
import { readCslRecord, readJalcRecord } from "./agency-record.js";

const journal = (title: string, type?: string, lang: string | null = "ja") => ({
  journal_title_name: title,
  ...(type && { type }),
  lang,
});

describe("readJalcRecord", () => {
  it("reads all languages, whatever lang and content_language say", () => {
    const record = readJalcRecord({
      content_type: "JA",
      content_language: null,
      title_list: [
        { lang: null, title: "架空の教育の研究", subtitle: "見本から" },
        { lang: "en", title: "A study of imaginary education" },
      ],
      creator_list: [
        {
          names: [
            { last_name: "見本", first_name: "太郎" },
            { lang: "en", last_name: "Mihon", first_name: "Taro" },
          ],
        },
        { names: [{ last_name: "架空学会" }] },
        { names: [{ first_name: "花子" }] },
        { names: [] },
      ],
      journal_title_name_list: [
        journal("架空教育", "full"),
        journal("Imaginary Education", "full", "en"),
        journal("kakukyo", "abbreviation"),
        journal("旧架空教育", "before"),
        journal("架空教育 = Education of Examples", undefined, null),
      ],
      publication_date: { publication_year: "2020", publication_month: "04", publication_day: "" },
      volume: "12",
      issue: 3,
      first_page: "45",
      last_page: "50",
      article_number: "e7",
    });

    expect(record).toEqual({
      type: "article-journal",
      titles: [
        { value: "架空の教育の研究 : 見本から" },
        { value: "A study of imaginary education", lacksSubtitle: true },
      ],
      authors: [
        [
          { family: "見本", given: "太郎" },
          { family: "Mihon", given: "Taro" },
        ],
        [{ family: "架空学会" }],
        [{ literal: "花子" }],
      ],
      journals: ["架空教育", "Imaginary Education"],
      otherJournals: [
        "kakukyo",
        "旧架空教育",
        "架空教育 = Education of Examples",
        "架空教育",
        "Education of Examples",
      ],
      issued: { "date-parts": [[2020, 4]] },
      volume: "12",
      issue: "3",
      pages: ["45-50", "e7"],
    });
  });

  it("reads a record with only the year and one page", () => {
    const publication_date = { publication_year: "1999" };
    expect(readJalcRecord({ publication_date, first_page: "5", last_page: "5" })).toMatchObject({
      issued: { "date-parts": [[1999]] },
      pages: ["5"],
    });
  });

  it.each([
    [{}],
    [{ title_list: "text", creator_list: [null, "x"], volume: " " }],
    [{ content_type: "JA", title_list: [{ title: "" }] }],
  ])("has nothing to compare in %j", (data) => {
    expect(readJalcRecord(data)).toBeUndefined();
  });
});

describe("readCslRecord", () => {
  const DOI = "10.99999/example";

  it("reads a record of DataCite, with a group as a family name", () => {
    const raw = {
      DOI: DOI.toUpperCase(),
      type: "software",
      title: "Example tool",
      author: [{ family: "Example Group" }, { family: "Sample", given: "Ann" }, { name: "Org" }],
      issued: { "date-parts": [[2021, 5, 6]] },
    };
    expect(readCslRecord(raw, DOI)).toEqual({
      type: "software",
      titles: [{ value: "Example tool" }],
      authors: [
        [{ family: "Example Group" }],
        [{ family: "Sample", given: "Ann" }],
        [{ literal: "Org" }],
      ],
      journals: [],
      otherJournals: [],
      issued: { "date-parts": [[2021, 5, 6]] },
      pages: [],
    });
  });

  it("takes lists, numbers and dates in other forms, and no type that is not there", () => {
    const raw = {
      title: ["Example"],
      "container-title": ["Example Journal"],
      volume: 5,
      issue: 2,
      issued: { "date-parts": ["2020", null] },
    };
    const record = readCslRecord(raw, DOI);
    expect(record).toMatchObject({
      titles: [{ value: "Example" }],
      journals: ["Example Journal"],
      volume: "5",
      issue: "2",
      issued: { "date-parts": [[2020]] },
    });
    expect(record).not.toHaveProperty("type");
  });

  it("has nothing to compare in a record of an identifier and a type", () => {
    expect(readCslRecord({ DOI, type: "article", author: [{}] }, DOI)).toBeUndefined();
  });
});
