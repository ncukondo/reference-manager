/** The comparison with the record of an agency other than Crossref (#194). All records are made up. */
import { describe, expect, it } from "vitest";
import type { CslItem } from "../../core/csl-json/types.js";
import { compareWithRecord } from "./agency-comparator.js";
import { type AgencyRecord, readCslRecord, readJalcRecord } from "./agency-record.js";

const JA = "架空の教育に関する研究";
const EN = "A study of imaginary education";
const jaName = { last_name: "見本", first_name: "太郎" };
const enName = { last_name: "Mihon", first_name: "Taro" };
const taro = { family: "見本", given: "太郎" };
const mihon = { family: "Mihon", given: "Taro" };

const full = (title: string) => ({ journal_title_name: title, type: "full" });
const jalc = (data: Record<string, unknown>) => readJalcRecord(data) as AgencyRecord;
const csl = (data: Record<string, unknown>) => readCslRecord(data, "10.99999/x") as AgencyRecord;
const item = (fields: Partial<CslItem>) =>
  ({ id: "ref", type: "article-journal", ...fields }) as CslItem;

/** The fields that differ, those that are not compared, and those that differ in notation */
function compare(fields: Partial<CslItem>, record: AgencyRecord) {
  const result = compareWithRecord(item(fields), record);
  return {
    differ: result.changedFields,
    not: result.notCompared.map(({ field }) => field),
    notation: result.notationDiffs.map(({ field }) => field),
    result,
  };
}

const SAME = { differ: [], not: [] };
const differs = (field: string) => ({ differ: [field], not: [] });
const notCompared = (field: string) => ({ differ: [], not: [field] });

describe("title", () => {
  const both = { title_list: [{ title: JA }, { title: EN }] };
  const onlyJa = { title_list: [{ title: JA }], volume: "1" };
  const onlyEn = { title_list: [{ title: EN }], volume: "1" };
  const subtitleInJa = { title_list: [{ title: JA, subtitle: "見本から" }, { title: EN }] };

  it.each([
    ["the Japanese one of both", JA, both, SAME],
    ["the English one of both", EN, both, SAME],
    ["lang that says the contrary", EN, { title_list: [{ title: EN, lang: "ja" }] }, SAME],
    [
      "the second one of a language",
      EN,
      { title_list: [{ title: "Another" }, { title: EN }] },
      SAME,
    ],
    ["another Japanese one", "別の架空の話", both, differs("title")],
    ["another English one", "Cooking with samples", both, differs("title")],
    ["English, the record only in Japanese", EN, onlyJa, notCompared("title")],
    ["Japanese, the record only in English", JA, onlyEn, notCompared("title")],
    ["with the subtitle", `${JA}: 見本から`, subtitleInJa, SAME],
    ["without the subtitle", JA, subtitleInJa, differs("title")],
    ["with a subtitle only the other language has", `${EN}: from samples`, subtitleInJa, SAME],
    ["with such a subtitle after a dash", `${EN} - from samples -`, subtitleInJa, SAME],
    ["another one with a subtitle", "Cooking: from samples", subtitleInJa, differs("title")],
    ["a subtitle that no language has", `${EN}: from samples`, both, differs("title")],
  ])("%s", (_name, title, data, expected) => {
    const withVolume = "volume" in data ? { volume: "1" } : {};
    expect(compare({ title, ...withVolume }, jalc(data))).toMatchObject(expected);
  });

  it("offers the value in the language of the reference, never the other one", () => {
    const title = "A study of imaginary educations";
    const { result } = compare({ title }, jalc(both));
    expect(result.fieldDiffs).toEqual([{ field: "title", local: title, remote: EN }]);
    expect(result.values).toEqual({ title: EN });
    expect(compare({ title: "別の話" }, jalc(both)).result.values).toEqual({ title: JA });
    expect(compare({ title: EN }, jalc(onlyJa)).result.values).toEqual({ volume: "1" });
  });

  it("offers for a missing one that in the language of the rest of the reference", () => {
    const names = [{ names: [jaName, enName] }];
    const record = jalc({ ...both, creator_list: names });
    expect(compare({ author: [mihon] }, record).result.values.title).toBe(EN);
    expect(compare({ author: [taro] }, record).result.values.title).toBe(JA);
    expect(compare({ author: [mihon] }, jalc({ ...onlyJa, creator_list: names }))).toMatchObject({
      differ: ["volume"],
      not: ["title"],
    });
  });
});

describe("authors", () => {
  const second = [
    { last_name: "例示", first_name: "花子" },
    { last_name: "Reiji", first_name: "Hanako" },
  ];
  const both = { creator_list: [{ names: [jaName, enName] }, { names: second }] };
  const onlyJa = {
    creator_list: [{ names: [jaName] }, { names: second.slice(0, 1) }],
    volume: "1",
  };
  const mixed = { creator_list: [{ names: [jaName] }, { names: second.slice(1) }], volume: "1" };
  const hanako = { family: "例示", given: "花子" };
  const reiji = { family: "Reiji", given: "Hanako" };

  it.each([
    ["Japanese", [taro, hanako], both, SAME],
    ["romanized", [mihon, reiji], both, SAME],
    ["with initials", [{ family: "Mihon", given: "T." }, reiji], both, SAME],
    ["in both languages", [taro, reiji], both, SAME],
    ["in both languages, as the record", [taro, reiji], mixed, SAME],
    ["another Japanese one", [{ family: "別人", given: "太郎" }, hanako], both, differs("author")],
    [
      "another romanized one",
      [mihon, { family: "Betsu", given: "Hanako" }],
      both,
      differs("author"),
    ],
    ["in another order", [reiji, mihon], both, differs("author")],
    ["one less", [mihon], both, differs("author")],
    ["one less, Japanese", [taro], onlyJa, differs("author")],
    ["romanized, the record only in Japanese", [mihon, reiji], onlyJa, notCompared("author")],
    ["romanized, the record partly", [mihon, reiji], mixed, notCompared("author")],
    ["one less, the record only in Japanese", [mihon], onlyJa, notCompared("author")],
  ])("%s", (_name, author, data, expected) => {
    const withVolume = "volume" in data ? { volume: "1" } : {};
    expect(compare({ author, ...withVolume }, jalc(data))).toMatchObject(expected);
  });

  it("offers each author in the language it has in the reference", () => {
    const author = [taro, { family: "Reiji", given: "Jiro" }];
    expect(compare({ author }, jalc(both)).result.values.author).toEqual([taro, reiji]);
  });

  it.each([
    ["the whole name in one field", { literal: "Ann B. Sample" }, [], ["author"]],
    ["the family name first, so written the same", { literal: "Sample, Ann B." }, [], []],
    ["another given name", { literal: "Anna B. Sample" }, ["author"], []],
    ["another accent", { literal: "Ann B. Sámple" }, ["author"], []],
  ])("%s", (_name, author, differ, notation) => {
    const record = csl({
      author: [{ family: "Sample", given: "Ann B." }, { family: "Example Group" }],
    });
    expect(compare({ author: [author, { literal: "Example Group" }] }, record)).toMatchObject({
      differ,
      notation,
    });
  });

  it.each(["見本 太郎", "見本太郎"])("%s in one field is the same", (literal) => {
    const record = jalc({ creator_list: [{ names: [jaName, enName] }] });
    expect(compare({ author: [{ literal }] }, record)).toMatchObject({
      ...SAME,
      notation: ["author"],
    });
    expect(compare({ author: [{ literal: "見本次郎" }] }, record)).toMatchObject(differs("author"));
  });

  it("finds one author that is missing among names in one field without calling it another work", () => {
    const names = ["Ann Sample", "Ben Example", "Cid Mockup"];
    const author = names.slice(0, 2).map((literal) => ({ literal }));
    const record = csl({
      title: EN,
      author: names.map((name) => ({ given: name.split(" ")[0], family: name.split(" ")[1] })),
    });
    const { result } = compare({ title: EN, author }, record);
    expect(result).toMatchObject({
      classification: "metadata_outdated",
      changedFields: ["author"],
    });
  });

  it("is quick with thousands of authors", () => {
    const names = Array.from({ length: 5000 }, (_, i) => ({ family: `Sample${i}`, given: "Ann" }));
    const author = names.map(({ family, given }) => ({ literal: `${given} ${family}` }));
    const start = performance.now();
    expect(compare({ author }, csl({ author: names }))).toMatchObject(SAME);
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

describe("journal", () => {
  const list = {
    journal_title_name_list: [
      full("架空教育"),
      full("Journal of Imaginary Education"),
      { journal_title_name: "kakukyo", type: "abbreviation" },
      { journal_title_name: "旧架空教育", type: "before" },
      { journal_title_name: "見本教育 = Education of Samples" },
    ],
  };
  const onlyJa = { journal_title_name_list: [full("架空教育")] };

  it.each([
    ["Japanese", "架空教育", list, SAME],
    ["English", "Journal of Imaginary Education", list, SAME],
    ["abbreviated", "J Imaginary Educ", list, SAME],
    ["the abbreviation of the record", "KAKUKYO", list, SAME],
    ["the earlier title", "旧架空教育", list, SAME],
    ["one side of =", "Education of Samples", list, SAME],
    ["the other side of =", "見本教育", list, SAME],
    ["another Japanese one", "別教育", list, differs("container-title")],
    ["another English one", "Journal of Cooking", list, differs("container-title")],
    [
      "English, the record only in Japanese",
      "Journal of Cooking",
      onlyJa,
      notCompared("container-title"),
    ],
    [
      "without a full title in the record",
      "Journal of Cooking",
      { journal_title_name_list: [{ journal_title_name: "kakukyo", type: "abbreviation" }] },
      notCompared("container-title"),
    ],
  ])("%s", (_name, title, data, expected) => {
    expect(compare({ "container-title": title }, jalc(data))).toMatchObject(expected);
  });

  it("offers only a full title, and leaves an earlier title as it is", () => {
    const valueFor = (title: string) =>
      compare({ "container-title": title }, jalc(list)).result.values["container-title"];
    expect(valueFor("別教育")).toBe("架空教育");
    const earlier = compare({ "container-title": "旧架空教育。" }, jalc(list));
    expect(earlier.notation).toEqual([]);
    expect(earlier.result.values["container-title"]).toBe("旧架空教育。");
  });
});

describe("the other fields", () => {
  const data = {
    title_list: [{ title: JA }],
    volume: "12",
    issue: "3",
    first_page: "45",
    last_page: "50",
    article_number: "e7",
    publication_date: { publication_year: "2020" },
  };
  const fields = {
    title: EN,
    volume: "12",
    issue: "3",
    page: "45-50",
    issued: { "date-parts": [[2020, 4]] },
  };

  it.each([
    ["the same", {}, []],
    ["in another notation", { volume: "Vol. 12", issue: "03", page: "45\u201350" }, []],
    ["the article number", { page: "E7" }, []],
    ["another volume", { volume: "13" }, ["volume"]],
    ["another issue", { issue: "4" }, ["issue"]],
    ["another page", { page: "46-50" }, ["page"]],
    ["another year", { issued: { "date-parts": [[2017]] } }, ["issued"]],
    ["another type: those of the agencies are coarse", { type: "paper-conference" }, []],
  ] as [string, Partial<CslItem>, string[]][])("%s", (_name, changed, expected) => {
    const { differ, not } = compare({ ...fields, ...changed }, jalc(data));
    expect({ differ, not }).toEqual({ differ: expected, not: ["title"] });
  });

  it.each([
    ["software", "book", []],
    ["article", "dataset", []],
    ["article", "software", []],
    ["article", "book", ["issued"]],
  ])("the date of the record %s for the reference %s", (type, ofReference, expected) => {
    const record = csl({ title: EN, type, issued: { "date-parts": [[2024]] } });
    const fields = { title: EN, type: ofReference, issued: { "date-parts": [[2019]] } };
    expect(compare(fields, record)).toMatchObject({ differ: expected, not: [] });
  });

  it("does not count a record of which nothing can be compared as compared", () => {
    expect(compare({ title: EN }, jalc({ title_list: [{ title: JA }] })).result).toMatchObject({
      isCompared: false,
      classification: "no_change",
      notCompared: [{ field: "title", reason: "only_in_japanese" }],
    });
  });
});

describe("the wrong registration of an English reference whose record is only in Japanese", () => {
  const data = {
    title_list: [{ title: JA }],
    creator_list: [{ names: [jaName] }],
    journal_title_name_list: [full("架空教育")],
    volume: "12",
    issue: "3",
    first_page: "45",
    publication_date: { publication_year: "2020" },
  };
  const fields = {
    title: EN,
    author: [mihon],
    "container-title": "Imaginary Education",
    volume: "12",
    issue: "3",
    page: "45-50",
    issued: { "date-parts": [[2020]] },
  };
  const other = { volume: "88", page: "901-910", issued: { "date-parts": [[2005]] } };

  it.each([
    ["no difference: never from the language alone", {}, "no_change"],
    ["another volume, but the same page and year", { volume: "13" }, "metadata_outdated"],
    ["all others missing", { volume: undefined, page: undefined }, "metadata_outdated"],
    [
      "only the year differs, the others missing",
      { volume: undefined, page: undefined, issued: other.issued },
      "metadata_outdated",
    ],
    [
      "another volume and page, but the same year",
      { ...other, issued: fields.issued },
      "metadata_outdated",
    ],
    ["volume, page and year differ, the issue by chance not", other, "metadata_mismatch"],
  ] as [string, Partial<CslItem>, string][])("%s", (_name, changed, expected) => {
    const { result } = compare({ ...fields, ...changed }, jalc(data));
    expect(result.classification).toBe(expected);
    expect(result.notCompared.map(({ field }) => field)).toEqual([
      "title",
      "author",
      "container-title",
    ]);
  });

  it("is a mismatch if the authors can be compared and are others", () => {
    const record = jalc({ ...data, creator_list: [{ names: [jaName, enName] }] });
    const author = [{ family: "Betsu", given: "Jiro" }];
    expect(compare({ ...fields, author }, record).result.classification).toBe("metadata_mismatch");
    expect(compare({ ...fields, ...other }, record).result.classification).toBe(
      "metadata_outdated"
    );
  });
});
