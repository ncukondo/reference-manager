import { describe, expect, it } from "vitest";
import { generateId } from "../../core/identifier/generator.js";
import { formatBibtex } from "../format/bibtex.js";
import { parseBibtex, parseNbib, parseRis } from "./parser.js";

const SPACE = "\u3000";
/** `_` stands for U+3000 */
const wide = (text: string) => text.replaceAll("_", SPACE);

const bibtexItem = (fields: string) => {
  const result = parseBibtex(wide(`@book{key, title = {T}, ${fields}}`));
  expect(result.error).toBeUndefined();
  return result.items[0];
};
const bibtexAuthors = (author: string) => bibtexItem(`author = {${author}}`)?.author;

const risAuthors = (...names: string[]) => {
  const lines = names.map((name) => `AU  - ${wide(name)}`).join("\n");
  const result = parseRis(`TY  - JOUR\nTI  - T\n${lines}\nER  - \n`);
  expect(result.error).toBeUndefined();
  return result.items[0]?.author;
};

const WHO = "World Health Organization";

describe("organizations in BibTeX (#187)", () => {
  it.each([
    ["{World Health Organization}", WHO],
    ["{{World Health Organization}}", WHO],
    ["{UNESCO}", "UNESCO"],
    [" {World Health\n  Organization} ", WHO],
    ["{ World Health Organization }", WHO],
    ["{Ministry of Health, Labour and Welfare}", "Ministry of Health, Labour and Welfare"],
    ["{R\\&D {G}roup}", "R&D Group"],
    ["{{\\'E}cole Example}", "École Example"],
    ["{\\'Ecole Example}", "École Example"],
    ["{Set \\{A\\} Group}", "Set {A} Group"],
    ["{山田 太郎}", "山田 太郎"],
    ["{山田_太郎}", wide("山田_太郎")],
    ["{Example_Group}", wide("Example_Group")],
  ])("should read %s as a literal", (author, literal) => {
    expect(bibtexAuthors(author)).toEqual([{ literal }]);
  });

  it("should read a quoted value and an abbreviation as a literal", () => {
    expect(bibtexItem('author = "{World Health Organization}"')?.author).toEqual([
      { literal: WHO },
    ]);
    const { items } = parseBibtex(
      "@string{who = {{World Health Organization}}}\n@book{a, title = {T}, author = who # { and Doe, Jane}}"
    );
    expect(items[0]?.author).toEqual([{ literal: WHO }, { family: "Doe", given: "Jane" }]);
  });

  it("should read several, mixed with persons, in their order", () => {
    expect(
      bibtexAuthors(
        "Smith, John and {World Health Organization} AND\n {Health and Safety Group} and Jane Doe"
      )
    ).toEqual([
      { family: "Smith", given: "John" },
      { literal: WHO },
      { literal: "Health and Safety Group" },
      { family: "Doe", given: "Jane" },
    ]);
  });

  it.each([
    ["{van der Berg}, Jan", { family: "van der Berg", given: "Jan" }],
    ["Jan {van der Berg}", { family: "van der Berg", given: "Jan" }],
    ["{Smith}, {John}", { family: "Smith", given: "John" }],
    ["{Jane} {Doe}", { family: "Doe", given: "Jane" }],
    ["{\\'E}mile", { family: "Émile" }],
    ["World Health Organization", { family: "Organization", given: "World Health" }],
    ["UNESCO", { family: "UNESCO" }],
  ])("should leave %s a person", (author, expected) => {
    expect(bibtexAuthors(author)).toEqual([expected]);
  });

  it("should read editors and translators the same way", () => {
    const item = bibtexItem(
      "editor = {{Example Society} and Roe, Richard}, Translator = {{Example Office}}"
    );
    expect(item?.editor).toEqual([
      { literal: "Example Society" },
      { family: "Roe", given: "Richard" },
    ]);
    expect(item?.translator).toEqual([{ literal: "Example Office" }]);
  });

  it("should leave no mark in any value, also after a command that swallows a space", () => {
    const result = parseBibtex("@book{a, title = {{T}}, author = {Fo\\o and {WHO} and {}}}");
    expect(JSON.stringify(result)).not.toMatch(/[\ue000-\uf8ff]/);
  });

  it("should not show the mark in an error", () => {
    const { error } = parseBibtex("@book{a, title = {T}, author = {{WHO} and $x}}");
    expect(error).toContain("{WHO} and $x");
    expect(error).not.toMatch(/[\ue000-\uf8ff]/);
  });

  it("should not read private-use characters of the input as a mark", () => {
    expect(bibtexAuthors("\ue001\ue002\ue003, A and {\ue001 B}")).toEqual([
      { family: "\ue001\ue002\ue003", given: "A" },
      { literal: "\ue001 B" },
    ]);
  });

  it("should give the same author and editor after export and import", () => {
    const names = [
      { literal: WHO },
      { literal: "UNESCO" },
      { literal: "Ministry of Health, Labour and Welfare" },
      { literal: "山田 太郎" },
      { family: "山田", given: "太郎" },
      { family: "Berg", given: "Jan", "non-dropping-particle": "van der" },
      { family: "Smith", given: "John", suffix: "Jr" },
      { family: "King", suffix: "Jr" },
    ];
    const items = [{ id: "a", type: "book", title: "T", author: names, editor: names }];
    const [item] = parseBibtex(formatBibtex(items)).items;
    expect(item?.author).toEqual(names);
    expect(item?.editor).toEqual(names);
  });

  const berg = { family: "Berg", given: "Jan" };
  it.each([
    [{ family: "King", given: "Ann", suffix: "MD, PhD" }],
    [{ family: "King", suffix: "MD, PhD" }],
    [{ family: "King", given: "Ann", suffix: "MD and PhD" }],
    [{ family: "King", given: "Ann", suffix: "and" }],
    [{ family: "King", given: "Ann", suffix: "a=b" }],
    [{ family: "King, Esq", given: "Ann, B", suffix: "Jr" }],
    [{ family: "Rock and Roll", given: "and", suffix: "Jr" }],
    [{ family: "King, Esq", given: "Ann" }],
    [{ family: "King", given: "Ann and Bob" }],
    [{ family: "Berg, X", given: "Jan", "non-dropping-particle": "van der" }],
    [{ family: "Anderson", given: "Andy", suffix: "Jr" }],
  ])("should give the same name after export and import: %j", (name) => {
    const names = [berg, name, berg];
    const items = [{ id: "a", type: "book", title: "T", author: names, editor: names }];
    const [item] = parseBibtex(formatBibtex(items)).items;
    expect(item?.author).toEqual(names);
    expect(item?.editor).toEqual(names);
  });

  it("should keep the text of a particle with a separator, and the other parts", () => {
    const name = { ...berg, "dropping-particle": "van, der", suffix: "Jr" };
    const items = [{ id: "a", type: "book", title: "T", author: [name, berg] }];
    expect(parseBibtex(formatBibtex(items)).items[0]?.author).toEqual([
      { family: "van, der Berg", given: "Jan", suffix: "Jr" },
      berg,
    ]);
  });

  // Far below a second; the limit is for slow machines
  it("should read long lists fast", () => {
    const start = performance.now();
    const spaces = " ".repeat(50_000);
    expect(bibtexAuthors(`{A${spaces}B}${spaces}and${spaces}C, D`)).toHaveLength(2);
    expect(bibtexAuthors(Array(5_000).fill("{A B} and 山田 太郎").join(" and "))).toHaveLength(
      10_000
    );
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});

describe("Japanese names without a comma (#187)", () => {
  const cases: Array<[string, string, string]> = [
    ["山田 太郎", "山田", "太郎"],
    ["山田_太郎", "山田", "太郎"],
    ["山田 _太郎", "山田", "太郎"],
    ["佐々木 のぞみ", "佐々木", "のぞみ"],
    ["タナカ ユーコ", "タナカ", "ユーコ"],
    ["ﾔﾏﾀﾞ ﾀﾛｰ", "ﾔﾏﾀﾞ", "ﾀﾛｰ"],
    ["髙橋 𠮷雄", "髙橋", "𠮷雄"],
    ["葛\u{e0100}城 か\u3099く", "葛\u{e0100}城", "か\u3099く"],
  ];

  it.each(cases)("should read %s as family and given name in BibTeX and RIS", (name, f, given) => {
    expect(bibtexAuthors(name)).toEqual([{ family: f, given }]);
    expect(risAuthors(name)).toEqual([{ family: f, given }]);
  });

  it("should read them in a list, with commas and as editors", () => {
    expect(bibtexAuthors("山田 太郎_and_鈴木, 花子 and John Smith and 見本_一郎")).toEqual([
      { family: "山田", given: "太郎" },
      { family: "鈴木", given: "花子" },
      { family: "Smith", given: "John" },
      { family: "見本", given: "一郎" },
    ]);
    expect(bibtexItem("editor = {山田~太郎}")?.editor).toEqual([{ family: "山田", given: "太郎" }]);
    const ris = parseRis("TY  - CHAP\nTI  - T\nA2  - 山田 太郎\nER  - \n");
    expect(ris.items[0]?.editor).toEqual([{ family: "山田", given: "太郎" }]);
  });

  it("should leave names of one or three parts, and of mixed scripts, as they were", () => {
    expect(risAuthors("山田太郎", "架空 学会 本部", "架空_学会_本部")).toEqual([
      { family: "山田太郎" },
      { literal: "架空 学会 本部" },
      { family: wide("架空_学会_本部") },
    ]);
    expect(bibtexAuthors("山田太郎 and 架空_学会_本部 and 山田_Taro")).toEqual([
      { family: "山田太郎" },
      { family: wide("架空_学会_本部") },
      { family: wide("山田_Taro") },
    ]);
  });

  it("should not touch a name with a comma in RIS", () => {
    expect(risAuthors("山田, 太郎", "山田,_太郎")).toEqual([
      { family: "山田", given: "太郎" },
      { family: "山田", given: "太郎" },
    ]);
  });
});

describe("Latin names with U+3000 (#187)", () => {
  it("should split them in BibTeX like those with a space", () => {
    expect(bibtexAuthors("John_Smith and Smith, John_A and Jan_{van_der Berg}")).toEqual([
      { family: "Smith", given: "John" },
      { family: "Smith", given: "John A" },
      { family: wide("van_der Berg"), given: "Jan" },
    ]);
  });

  it("should read them in RIS like those with a space", () => {
    expect(risAuthors("World_Health_Organization", "John Smith_Jr", "Smith,_John_A")).toEqual([
      { literal: WHO },
      { literal: "John Smith Jr" },
      { family: "Smith", given: "John A" },
    ]);
  });
});

describe("long values of RIS and NBIB", () => {
  // Far below a second; the limit is for slow machines
  it("should be read fast", () => {
    const spaces = " ".repeat(100_000);
    const start = performance.now();
    const ris = parseRis(
      `TY  - JOUR\nTI  - 題\nAU  - A${spaces}B\nAU  - A${"\t".repeat(100_000)}B\nER  - \n`
    );
    expect(ris.items[0]?.author).toHaveLength(2);
    const nbib = parseNbib(
      `PMID- 1\nTI  - 題\nFAU - A${spaces}B\nCN  - C${spaces}D\nAID - 1${spaces}x\nLID - 1${spaces}x\nIS  - 1${spaces}x\n`
    );
    expect(nbib.items[0]?.author).toHaveLength(2);
    expect(performance.now() - start).toBeLessThan(5_000);
  });

  it("should read a value with a line separator (U+2028)", () => {
    const spaces = " ".repeat(100_000);
    const start = performance.now();
    const { items } = parseNbib(`PMID- 1\nTI  - ${spaces}x\u2028y\nAB  - z\n`);
    expect(items[0]).toMatchObject({ PMID: "1", title: "x\u2028y", abstract: "z" });
    expect(performance.now() - start).toBeLessThan(5_000);
  });

  it("should keep the identifiers without what follows them", () => {
    const [item] = parseNbib(
      "PMID- 1\nTI  - T\nAID - S1  [pii]\nAID - 10.1000/a   [doi] x [doi]\nIS  - 1234-5678   (Print)\n"
    ).items;
    expect(item).toMatchObject({ DOI: "10.1000/a", ISSN: "1234-5678" });
  });
});

describe("organizations in RIS (#187)", () => {
  it("should read several words without a comma as a literal, and nothing else", () => {
    expect(risAuthors(WHO, "UNESCO", "Ministry of Health, Labour and Welfare")).toEqual([
      { literal: WHO },
      { family: "UNESCO" },
      { family: "Ministry of Health", given: "Labour and Welfare" },
    ]);
  });
});

describe("NBIB collective authors and entries (#187)", () => {
  it("should add CN as a literal, in its place among the authors", () => {
    const { items } = parseNbib(`PMID- 1
TI  - T
FAU - Smith, John A
AU  - Smith JA
CN  - Example Trial, Safety and
      Outcome Group
FAU - Doe, Jane
AU  - Doe J
CN  - UNESCO
CN  - 架空 学会
CN  -
`);
    expect(items[0]?.author).toEqual([
      { family: "Smith", given: "John A" },
      { literal: "Example Trial, Safety and Outcome Group" },
      { family: "Doe", given: "Jane" },
      { literal: "UNESCO" },
      { literal: "架空 学会" },
    ]);
  });

  it.each([",", ",,Jr", ", ,", ",,,", "Example  - x"])(
    "should keep the authors around the malformed name %s",
    (name) => {
      const { items } = parseNbib(
        `PMID- 1\nTI  - T\nFAU - ${name}\nCN  - ${WHO}\nFAU - Doe, J\nCN  - UNESCO\n`
      );
      expect(items[0]?.author?.slice(-3)).toEqual([
        { literal: WHO },
        { family: "Doe", given: "J" },
        { literal: "UNESCO" },
      ]);
    }
  );

  it.each([
    "PMID- 1\nPMID- \n",
    "PMID- 1\nPMID- 1\n",
    "PMID- \nPMID- 1\n",
    "PMID- 1\nPMID-\nPMID- 1\n",
  ])("should read one entry from %j", (pmids) => {
    const { records, items } = parseNbib(`${pmids}TI  - T\nPMID- 2\nTI  - U\n`);
    expect(records).toHaveLength(2);
    expect(items).toMatchObject([
      { PMID: "1", title: "T" },
      { PMID: "2", title: "U" },
    ]);
  });

  it("should not take a private-use character of a name for an organization", () => {
    const { items } = parseNbib(`PMID- 1\nTI  - T\nFAU - \ue0000\nAU  - \ue0010\nCN  - ${WHO}\n`);
    expect(items[0]?.author).toEqual([
      { family: "\ue0000" },
      { family: "\ue0010" },
      { literal: WHO },
    ]);
  });

  it("should start an entry when a whole entry is repeated", () => {
    expect(parseNbib("PMID- 1\nTI  - T\nPMID- 1\nTI  - T\n").items).toHaveLength(2);
  });

  it("should generate the id from a CN that is the only author", () => {
    const { items } = parseNbib(`PMID- 1\nTI  - T\nCN  - ${WHO}\nDP  - 2020 Jan\n`);
    expect(items[0]?.author).toEqual([{ literal: WHO }]);
    expect(generateId(items[0] as never)).toBe("world_health_organization-2020");
  });

  it("should start an entry at a second PMID without a blank line", () => {
    const { records, items } = parseNbib(
      "PMID- 1\nTI  - A\nAU  - Smith J\nPMID- 2\nTI  - B\nCN  - UNESCO\n\nPMID- 3\nTI  - C\n"
    );
    expect(records).toHaveLength(3);
    expect(items).toMatchObject([
      { PMID: "1", title: "A", author: [{ literal: "Smith J" }] },
      { PMID: "2", title: "B", author: [{ literal: "UNESCO" }] },
      { PMID: "3", title: "C" },
    ]);
  });

  it("should not start an entry at a PMID named in a wrapped value", () => {
    const { items } = parseNbib("PMID- 1\nTI  - A\nCIN - Example J. 2020;1:2.\n      PMID- 2\n");
    expect(items).toHaveLength(1);
    expect(items[0]?.PMID).toBe("1");
  });
});
