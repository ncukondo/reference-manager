/** How Japanese titles, names and numbers are written (#194). All are made up. */
import { describe, expect, it } from "vitest";
import type { CslItem } from "../../core/csl-json/types.js";
import { compareWithRecord } from "./agency-comparator.js";
import { type AgencyRecord, readJalcRecord } from "./agency-record.js";
import { compareMetadata } from "./metadata-comparator.js";
import { type Likeness, compareTitles } from "./metadata-similarity.js";
import { isSameContainerTitle, isSameNumber, isSameText } from "./notation.js";

describe("only another notation", () => {
  it.each([
    ["a space between kanji", "架空の教育 見本の研究", "架空の教育見本の研究"],
    ["a space in a short title", "医学教育", "医学 教育"],
    ["an ideographic space", "架空の教育\u3000見本の研究", "架空の教育見本の研究"],
    ["a space after a long vowel mark", "データー 見本", "データー見本"],
    ["a space next to a kanji", "AI の架空 第 1 報", "AIの架空第1報"],
    ["wave dash and fullwidth tilde", "架空\u301c見本から\u301c", "架空\uff5e見本から\uff5e"],
    ["wave dash and dash, as before", "架空\u301c見本", "架空-見本"],
    ["fullwidth tilde and tilde, as before", "架空\uff5e見本", "架空~見本"],
  ])("%s", (_name, a, b) => {
    expect(isSameText(a, b)).toBe(true);
    expect(isSameText(b, a)).toBe(true);
    expect(isSameContainerTitle(a, b)).toBe(true);
  });

  it.each([
    ["a space between English words", "Imaginary education", "Imaginaryeducation"],
    ["a space between English words of a Japanese title", "架空の Open Data", "架空の OpenData"],
    ["a space between digits", "第1 2報", "第12報"],
    ["tilde and dash in English", "About ~10 samples", "About -10 samples"],
    ["another number", "架空の研究 第1報", "架空の研究 第2報"],
    ["the long vowel mark", "コンピュータ", "コンピューター"],
    ["an old character", "架空學會", "架空学会"],
    ["the middle dot", "架空・見本", "架空見本"],
  ])("not %s", (_name, a, b) => {
    expect(isSameText(a, b)).toBe(false);
  });

  it.each([
    ["volume", "第61巻", "61", true],
    ["volume", "61巻", "61", true],
    ["volume", "第 ６１ 巻", "61", true],
    ["issue", "22号", "22", true],
    ["issue", "第3号", "3", true],
    ["issue", "第1-2号", "1-2", true],
    ["volume", "第61巻", "62", false],
    ["issue", "第3号", "13", false],
    ["issue", "第3巻", "3", false],
    ["volume", "第61巻第3号", "61", false],
    ["issue", "特別号", "1", false],
  ] as const)("%s %s and %s: %s", (field, a, b, expected) => {
    expect(isSameNumber(field, a, b)).toBe(expected);
    expect(isSameNumber(field, b, a)).toBe(expected);
  });
});

const REST = { volume: "12", first_page: "45", publication_date: { publication_year: "2020" } };
const LOCAL = { volume: "12", page: "45", issued: { "date-parts": [[2020]] } };
const OTHER = { volume: "88", page: "901", issued: { "date-parts": [[2001]] } };

function classify(fields: Partial<CslItem>, data: Record<string, unknown>) {
  const item = { id: "ref", type: "article-journal", ...fields } as CslItem;
  return compareWithRecord(item, readJalcRecord(data) as AgencyRecord);
}

describe("a Japanese title", () => {
  it.each([
    ["the long vowel mark", "コンピュータの架空教育", "コンピューターの架空教育"],
    ["the long vowel mark alone", "コンピュータ", "コンピューター"],
    ["old characters", "架空學會の研究", "架空学会の研究"],
    ["the middle dot", "架空・見本", "架空見本"],
    ["another part", "架空の教育に関する研究 第1報", "架空の教育に関する研究 第2報"],
    ["a subtitle left out", "架空の教育", "架空の教育 : 見本の学校における例示と模型の比較"],
  ])("with %s is outdated, not a mismatch", (_name, a, b) => {
    for (const [title, remote] of [
      [a, b],
      [b, a],
    ]) {
      const alone = classify({ title }, { title_list: [{ title: remote }] });
      expect(alone).toMatchObject({
        classification: "metadata_outdated",
        changedFields: ["title"],
      });
      const withRest = classify({ title, ...LOCAL }, { title_list: [{ title: remote }], ...REST });
      expect(withRest.classification).toBe("metadata_outdated");
    }
  });

  it.each([
    ["with the same end", "看護師の離職に関する研究", "大腸癌の治療に関する研究"],
    [
      "with the same beginning and end",
      "日本における高齢者の転倒予防に関する研究",
      "日本における若年者の喫煙防止に関する研究",
    ],
    ["short", "架空の話", "見本の話"],
    ["in katakana", "カメラの歴史", "テレビの構造"],
    ["with the same English word", "AIによる架空の診断", "AIと見本の著作権"],
  ])("of another work %s is a mismatch", (_name, title, remote) => {
    expect(classify({ title }, { title_list: [{ title: remote }] }).classification).toBe(
      "metadata_mismatch"
    );
    expect(
      classify({ title, ...LOCAL }, { title_list: [{ title: remote }], ...REST }).classification
    ).toBe("metadata_mismatch");
  });

  it("that is half the same is a mismatch if the other fields differ, too", () => {
    const data = { title_list: [{ title: "栄養教育の研究" }], ...REST };
    const title = "看護教育の研究";
    expect(classify({ title, ...OTHER }, data).classification).toBe("metadata_mismatch");
    expect(classify({ title, ...LOCAL }, data).classification).toBe("metadata_outdated");
  });

  it("is compared in this way with Crossref, too", () => {
    const local = { title: "架空學會の研究" };
    expect(compareMetadata(local, { title: "架空学会の研究" }).classification).toBe(
      "metadata_outdated"
    );
  });
});

it.each([
  ["Nursing education", "Nutrition education", "different"],
  ["Education", "Educations", "different"],
  ["A study of samples", "A study of examples", "similar"],
] as [string, string, Likeness][])(
  "English titles are compared by words as before: %s, %s",
  (a, b, expected) => {
    expect(compareTitles(a, b)).toBe(expected);
  }
);

describe("one author", () => {
  const title = "架空の教育に関する研究";
  const record = (last_name: string, first_name = "太郎", others = {}) => ({
    title_list: [{ title }],
    creator_list: [{ names: [{ last_name, first_name }] }],
    ...REST,
    ...others,
  });
  const person = (family: string, given = "太郎") => ({ author: [{ family, given }] });

  it.each([
    ["another form of a character", person("髙見本"), record("高見本")],
    ["another form in a short name", person("髙橋"), record("高橋")],
    ["another romanization", person("Omihon", "Taro"), record("Ohmihon", "Taro")],
    ["ou and o", person("Mihonou", "T."), record("Mihono", "Taro")],
    ["si and shi", person("Reisi", "Taro"), record("Reishi", "Taro")],
    [
      "the whole name in one field",
      { author: [{ literal: "Taro Omihon" }] },
      record("Ohmihon", "Taro"),
    ],
  ])("in %s is outdated", (_name, fields, data) => {
    expect(classify({ title, ...LOCAL, ...fields }, data)).toMatchObject({
      classification: "metadata_outdated",
      changedFields: ["author"],
    });
  });

  it.each([
    ["Japanese", person("別人"), record("見本")],
    ["another given name, too", person("髙橋", "花子"), record("高橋")],
    ["romanized", person("Betsujin", "Taro"), record("Mihon", "Taro")],
    ["with one other letter", person("Kato", "Taro"), record("Sato", "Taro")],
    ["with h before a vowel", person("Ohara", "Taro"), record("Oara", "Taro")],
  ])("who is another person, %s, is a mismatch", (_name, fields, data) => {
    expect(classify({ title, ...LOCAL, ...fields }, data).classification).toBe("metadata_mismatch");
  });

  it("with one other character is a mismatch if the rest is of another work", () => {
    const data = { ...record("見元"), title_list: [{ title: "Cooking with samples" }] };
    expect(classify({ title, ...OTHER, ...person("見本") }, data).classification).toBe(
      "metadata_mismatch"
    );
  });

  it("is written with or without a space", () => {
    const { changedFields } = classify(
      { title, ...LOCAL, author: [{ family: "架空 学会" }] },
      { ...record("架空学会"), creator_list: [{ names: [{ last_name: "架空学会" }] }] }
    );
    expect(changedFields).toEqual([]);
  });

  it("is compared with Crossref as before", () => {
    const local = { title: "T", author: [{ family: "Omihon", given: "Taro" }] };
    const remote = { title: "T", author: [{ family: "Ohmihon", given: "Taro" }] };
    expect(compareMetadata(local, remote).classification).toBe("metadata_mismatch");
  });
});

it("does not take a journal in old characters for a sign of another work", () => {
  const fields = { title: "Imaginary", "container-title": "架空學會雑誌", volume: "13" };
  const data = {
    title_list: [{ title: "架空" }],
    journal_title_name_list: [{ journal_title_name: "架空学会雑誌", type: "full" }],
    volume: "12",
  };
  expect(classify(fields, data).classification).toBe("metadata_outdated");
});

describe("a journal with a similar name, if neither title nor authors can be compared", () => {
  const fields = { title: "Imaginary", author: [{ family: "Mihon", given: "Taro" }] };
  const data = (journal_title_name: string) => ({
    title_list: [{ title: "架空" }],
    creator_list: [{ names: [{ last_name: "見本", first_name: "太郎" }] }],
    journal_title_name_list: [{ journal_title_name, type: "full" }],
    ...REST,
  });
  const NAMES = [
    ["架空内科学会雑誌", "架空外科学会雑誌"],
    ["看護教育", "医学教育"],
  ] as const;

  it.each(NAMES)("%s and %s: a mismatch if the other fields differ, too", (local, remote) => {
    const other = { ...fields, "container-title": local, ...OTHER };
    expect(classify(other, data(remote)).classification).toBe("metadata_mismatch");
    // Two of the others are enough
    const { issued: _issued, ...withoutDate } = other;
    expect(classify(withoutDate, data(remote)).classification).toBe("metadata_mismatch");
  });

  it.each([...NAMES, ["架空學會雑誌", "架空学会雑誌"]])(
    "%s and %s: outdated if another field is the same, or only one differs",
    (local, remote) => {
      const same = { ...fields, "container-title": local, ...LOCAL };
      for (const change of [{}, { volume: "88" }, { volume: "88", page: "901" }]) {
        expect(classify({ ...same, ...change }, data(remote)).classification).toBe(
          "metadata_outdated"
        );
      }
      const onlyVolume = { ...fields, "container-title": local, volume: "88" };
      expect(classify(onlyVolume, data(remote)).classification).toBe("metadata_outdated");
    }
  );
});
