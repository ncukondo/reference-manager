import { describe, expect, it } from "vitest";
import { chooseStandIn, protectKeySpaces } from "./bibtex-spaces.js";
import { parseBibtex } from "./parser.js";

const SPACE = "\u3000";
/** `_` stands for U+3000 */
const bib = (text: string) => text.replaceAll("_", SPACE);
const read = (fields: string) => {
  const result = parseBibtex(bib(`@article{key, ${fields}}`));
  expect(result.error).toBeUndefined();
  return result.items[0];
};

describe("ideographic spaces of BibTeX (#186)", () => {
  // Shaped like the export of a Japanese literature database, with made-up data
  it("should keep them in a Japanese export", () => {
    const { items } = parseBibtex(
      bib(`@article{1000000000000001,
_author="例山_太郎 and 見本_花子",
_title="医療_安全の{\\"o}研究_:_第1報",
_journal="架空_医学雑誌",
_publisher="架空_学会",
_year="2020",
_volume="12",
_number="3",
_pages="1-9",
_keywords="医療_安全,_看護 , 医療&#x3000;事故",
_note="特集_記事"
}`)
    );

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: "1000000000000001",
      author: [
        { family: "例山", given: "太郎" },
        { family: "見本", given: "花子" },
      ],
      title: bib("医療_安全のö研究_:_第1報"),
      "container-title": bib("架空_医学雑誌"),
      publisher: bib("架空_学会"),
      issued: { "date-parts": [[2020]] },
      volume: "12",
      issue: "3",
      page: "1-9",
      keyword: [bib("医療_安全"), "看護", bib("医療_事故")],
      note: bib("特集_記事"),
    });
  });

  it("should keep them in the key", () => {
    const { items } = parseBibtex(
      bib("@string{j_=_{学会_誌}}\n@article{_山田_2020_, title = {A}, journal = j}")
    );
    expect(items[0]).toMatchObject({ id: bib("山田_2020"), "container-title": bib("学会_誌") });
    expect(items[0]?.["citation-key"]).toBe(bib("山田_2020"));
  });

  it.each([
    ["@article{a_b_c , title = {T}}", "@article{a*b*c , title = {T}}"],
    ["@article{a_b__\n,", "@article{a*b__\n,"],
    ["@a{x_y @b(_z_w,", "@a{x_y @b(_z*w,"],
    ["@a{x_@b{y_z,", "@a{x*@b{y*z,"],
    ["@a{x@b{y_z,", "@a{x@b{y*z,"],
    ["@a{x_y@b{z,", "@a{x*y@b{z,"],
    ["@string{a_b, @comment{a_b, @a{a_b}", "@string{a_b, @comment{a_b, @a{a_b}"],
  ])("should find the keys in %s", (content, expected) => {
    expect(protectKeySpaces(bib(content), "*")).toBe(bib(expected));
  });

  // Far below a second; the limit is for slow machines
  it("should read long lines fast", () => {
    const content = bib("@a{x_y".repeat(50_000));
    const start = performance.now();
    expect(protectKeySpaces(content, "*")).toBe(content);
    expect(performance.now() - start).toBeLessThan(5_000);
  });

  it("should read them as spaces around the separators of names and lists", () => {
    const item = read(
      "author = {鈴木,_花子_and_{架空_学会,_本部}_AND Smith, John_A}, publisher = {A_社_and_B}"
    );
    expect(item?.author).toEqual([
      { family: "鈴木", given: "花子" },
      { literal: bib("架空_学会,_本部") },
      { family: "Smith", given: "John A" },
    ]);
    expect(item?.publisher).toBe(bib("A_社"));
  });

  it("should separate the languages of a list", () => {
    expect(read("title = {A}, language = {日本語_and_English}")?.language).toBe(
      read("title = {A}, language = {日本語 and English}")?.language
    );
  });

  it("should leave no space at the ends of a name", () => {
    expect(read("author = {鈴木 _一郎 and {_架空_学会_} and _見本_, _花子_}")?.author).toEqual([
      { family: "鈴木", given: "一郎" },
      { literal: bib("架空_学会") },
      { family: "見本", given: "花子" },
    ]);
  });

  it.each([
    ["\\url_{http://a.example/x}", "http://a.example/x"],
    ["\\href_{http://a.example/{x}} _{Title_A}_B", "http://a.example/{x}_B"],
    ["a_\\textit_{b_c}_{d}", "a_<i>b_c</i>_d"],
    ["\\href{\\url_{http://a.example/}}_{b}_c", "http://a.example/_c"],
    ["\\textbf{\\emph_{b}}", "<b><i>b</i></b>"],
    ["\\LaTeX_{x}", "\\LaTeX_x"],
    ["a\\&_b\\_c", undefined],
  ])("should read them next to the LaTeX command of %s", (note, expected) => {
    const result = parseBibtex(
      `@article{a, note = {${note.replace(/(?<!\\)_/g, SPACE)}}}\n@article{b, title = {B}}`
    );
    expect(result.error).toBeUndefined();
    expect(result.items).toHaveLength(2);
    expect(result.items[0]?.note).toBe(
      expected === undefined ? `a&${SPACE}b_c` : bib(expected).replace("{x}", "x")
    );
  });

  it("should not change dates and URLs", () => {
    const item = read("title = {A}, year = {2020_}, url = {https://example.com/a_b}");
    expect(item?.issued).toEqual({ "date-parts": [[2020]] });
    expect(item?.URL).toBe("https://example.com/a%E3%80%80b");
  });

  it("should not change private-use characters of the input", () => {
    const item = read("title = {A_\ue001\ue002}, note = {\ue003}, keywords = {x_&#xE004;}");
    expect(item?.title).toBe(bib("A_\ue001\ue002"));
    expect(item?.note).toBe("\ue003");
    expect(item?.keyword).toEqual([bib("x_\ue004")]);
  });

  it("should not show the stand-in in an error", () => {
    const result = parseBibtex(bib("@article{a_b, title = {x_y}, note = $_}"));
    expect(result.success).toBe(false);
    expect(result.error).not.toMatch(/[\ue000-\uf8ff]/);
  });

  it("should choose no stand-in when the input holds all of them", () => {
    const all = Array.from({ length: 0xf8ff - 0xe001 + 1 }, (_, i) =>
      String.fromCharCode(0xe001 + i)
    ).join("");
    expect(chooseStandIn(all)).toBeUndefined();
    expect(parseBibtex(`@article{a, title = {${all}}}`).items[0]?.title).toBe(all);
  });
});
