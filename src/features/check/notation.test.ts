/** Which differences between two records are only notation (#209) */
import { describe, expect, it } from "vitest";
import {
  type AuthorName,
  isSameAuthors,
  isSameContainerTitle,
  isSameIssued,
  isSameNumber,
  isSamePage,
  isSameText,
} from "./notation.js";

type Pair = [local: string, remote: string];

/** Each pair in both directions, as either record may have either form */
function table(isSame: (a: string, b: string) => boolean, same: Pair[], different: Pair[]) {
  it.each(same)("takes %j and %j for the same", (a, b) => {
    expect([isSame(a, b), isSame(b, a)]).toEqual([true, true]);
  });
  it.each(different)("takes %j and %j for different", (a, b) => {
    expect([isSame(a, b), isSame(b, a)]).toEqual([false, false]);
  });
}

describe("text", () => {
  table(
    isSameText,
    [
      ["A study of machine learning", "A Study of Machine Learning"],
      ["STRASSE ΣΑΣ", "Straße σας"],
      ["X-ray findings", "X\u2010ray findings"],
      ["Risk 1990-2000", "Risk 1990\u20132000"],
      ["Outcome - a trial", "Outcome \u2014 a trial"],
      ['Kraepelin\'s "dementia"', "Kraepelin\u2019s \u201cdementia\u201d"],
      ["The 'good' doctor", 'The "good" doctor'],
      ["Kraepelin\u00b4s view", "Kraepelin's view"],
      ["Health\u00a0care  today", "Health care today"],
      ["Health care", "Health\n care"],
      ["Caf\u00e9", "Cafe\u0301"],
      ["\uff21\uff22\uff23 study", "ABC study"],
      ["Growth of E. coli in milk", "Growth of <i>E. coli</i> in milk"],
      ["Growth of E. coli in milk", "Growth of\n            <i>E. coli</i>\n            in milk"],
      ["Growth of E. coli in milk", "Growth of<i>E. coli</i>in milk"],
      ["H2O uptake", "H<sub>2</sub>O uptake"],
      ["H2O uptake", "H\n <jats:sub>2</jats:sub>\n O uptake"],
      ["Growth of E. coli", "Growth of &lt;i&gt;E. coli&lt;/i&gt;"],
      ["Research & Development", "Research &amp;amp; Development"],
      ["Caf\u00e9 \u2013 a study", "Caf&eacute; &#8211; a study"],
      ["Title: a subtitle", "Title : a subtitle"],
      ["Nosological entities?: Kraepelin's view", "NOSOLOGICAL ENTITIES ?: KRAEPELIN ' S VIEW"],
      ["A study.", "A study"],
      ["Does it work?", "Does it work"],
      ["soft\u00adware", "software"],
      ["10\u00b2 cells", "10<sup>2</sup> cells"],
      ["10\u207b\u2076 cells", "10\n <jats:sup>\u22126</jats:sup> cells"],
      ["per cm\u00b2", "per cm2"],
      ["Phase 2 18F-FDG", "Phase 2 <sup>18</sup>F-FDG"],
      ["per cm2", "per cm<sup>2</sup>"],
    ],
    [
      ["A study of rats", "A study of mice"],
      ["Therapist", "The rapist"],
      ["X-ray findings", "Xray findings"],
      ["M\u00fcller", "Muller"],
      ["Part 1", "Part 2"],
      ["Part I", "Part II"],
      ["A study", "A study: a randomized trial"],
      ["Effect of a < b and c > d", "Effect of a  d"],
      ["Diet and health", "Diet & health"],
      ["Angle of 5\u2032", "Angle of 5\u2033"],
      ["\u533b\u5b66\u6559\u80b2", "\u533b\u5b66 \u6559\u80b2"],
      ["?", "!"],
      ["C", "C++"],
      ["10\u00b2 cells", "102 cells"],
      ["10<sup>6</sup> cells", "106 cells"],
      ["10\u00b2 cells", "10\u00b3 cells"],
    ]
  );
});

describe("container-title", () => {
  table(
    isSameContainerTitle,
    [
      ["Med. Teach.", "Medical Teacher"],
      ["Med Teach", "Medical Teacher"],
      ["J. Am. Chem. Soc.", "Journal of the American Chemical Society"],
      ["J Clin Med", "Journal of Clinical Medicine"],
      ["J.Clin.Med.", "Journal of Clinical Medicine"],
      ["Lancet", "The Lancet"],
      ["The Lancet Infect. Dis.", "Lancet Infectious Diseases"],
      ["Health & Place", "Health and Place"],
      ["Health &amp; Place", "Health & Place"],
      ["BMJ open", "BMJ Open"],
      ["J Phys A", "Journal of Physics A"],
      ["Z. Psychol.", "Zeitschrift f\u00fcr Psychologie"],
      ["Psycho-Oncol", "Psycho\u2010Oncology"],
      // Common single letters
      ["N Engl J Med", "The New England Journal of Medicine"],
      ["N Z Med J", "New Zealand Medical Journal"],
      ["Ann N Y Acad Sci", "Annals of the New York Academy of Sciences"],
      ["J R Soc Med", "Journal of the Royal Society of Medicine"],
      ["R. Soc. Open Sci.", "Royal Society Open Science"],
      ["Proc R Soc B", "Proceedings of the Royal Society B"],
      ["Am J Med", "American Journal of Medicine"],
      ["Eur Heart J", "European Heart Journal"],
      ["Bone Joint J", "The Bone & Joint Journal"],
      ["Q J Exp Psychol", "Quarterly Journal of Experimental Psychology"],
      ["S Afr Med J", "South African Medical Journal"],
      ["Example Q.", "The Example Quarterly"],
      ["Hum. Resour. Dev. Q.", "Human Resource Development Quarterly"],
      ["Med. Clin. N. Am.", "Medical Clinics of North America"],
      // Only two letters are left out
      ["Lancet Digit Health", "The Lancet Digital Health"],
      ["Glob Pediatr Health", "Global Pediatric Health"],
      ["JMIR Ment Health", "JMIR Mental Health"],
      // A trademark at the end
      ["Example Medicine", "Example Medicine\u2122"],
      ["Ex. Med.", "Example Medicine<sup>&reg;</sup>"],
      ["Example Medicine", "Example Medicine\u00ae (Basel)"],
      // A subtitle in the form of the NLM
      ["Example Medicine", "Example medicine : official journal of the Example Society"],
      ["Ex. Med.", "Example medicine : official journal of the Example Society"],
      ["Example Medicine", "Example medicine (Oxford, England) : a journal"],
      // The place of publication
      ["Diagnosis", "Diagnosis (Berl)"],
      ["Cancers", "Cancers (Basel)"],
      ["Example Med", "Example Medicine (Hoboken, N.J.)"],
      ["Spine", "Spine (Phila Pa 1976)"],
      ["Example Med (Basel)", "Example Medicine (Basel)."],
      ["Example Medicine", "Example Medicine (Basel, Switzerland)"],
      ["Example Medicine", "Example Medicine (London, England)"],
      ["Example Medicine", "Example Medicine (Lond)"],
      ["Example Medicine", "Example Medicine (Dordr)"],
      ["Example Medicine", "Example Medicine (New York, N.Y.)"],
      ["Example Medicine", "Example Medicine (Williston Park, NY)"],
      ["Example Medicine", "Example Medicine (Washington, D.C.)"],
      ["Example Medicine", "Example Medicine (Toronto, Ont.)"],
      ["Example Medicine", "Example Medicine (Chicago, Ill. : 1960)"],
      ["Example Medicine", "Example Medicine (Oxford, England : 1990)"],
      [
        "Journal of the Example Medical Informatics Association",
        "Journal of the Example Medical Informatics Association : JEMIA",
      ],
      ["J Ex Med Inform Assoc", "Journal of the Example Medical Informatics Association : JEMIA"],
      ["Example Medicine", "Example medicine : a publication of the Example Society"],
      ["Example Medicine", "Example medicine : the journal of examples"],
      ["J Experimental Medicine", "Journal of Experimental Medicine"],
    ],
    [
      ["J Clin Med", "J Clin Medicine Res"],
      ["J Clin Med", "Journal of Clinical Oncology"],
      ["Med Clin", "Clinical Medicine"],
      // First letters: several journals share them
      ["BMJ", "British Medical Journal"],
      ["J A P", "Journal of Applied Physics"],
      ["JAMA", "JAMA Network Open"],
      // Titles of one word are not abbreviated, and these are different journals
      ["Cancer", "Cancers"],
      ["Age", "Ageing"],
      ["The Cancer", "Cancers"],
      ["Journal of Physics A", "Journal of Physics B"],
      ["Journal of Physics A", "Journal of Physics"],
      ["Acta Part 1", "Acta Part 12"],
      ["Education and Health", "Education for Health"],
      ["J Clinical Med", "Journal Clin Medicine"],
      ["\u65e5\u672c \u533b\u5b66", "\u65e5\u672c \u533b\u5b66\u6559\u80b2"],
      // A letter that can name a series
      ["Physical Review A", "Physical Review Applied"],
      ["Journal of Physics C", "Journal of Physics Communications"],
      ["Phys Rev E", "Physical Review Energy"],
      ["Med R", "Medical Royal"],
      ["Med N", "Medical New"],
      ["Med Z", "Medizinische Zeitschrift"],
      ["Example Q Health", "Example Quarterly Health"],
      ["Example N Health", "Example North Health"],
      ["Example N", "Example North"],
      // A plural or one more letter only
      ["Rheumatic Disease Clinics", "Rheumatic Diseases Clinics"],
      ["Example Process", "Example Processes"],
      ["Medical Science", "Medical Sciences"],
      ["Journal of Medical Science", "The Journal of Medical Sciences"],
      ["J Medical Science", "Journal of Medical Sciences"],
      ["European Journal of Pain", "European Journal of Paint"],
      // Subtitles in another form, or of both
      ["Journal A", "Journal A: Section B"],
      ["Example Medicine", "Example medicine : Section D"],
      ["Example Medicine", "Example medicine : Part 2"],
      ["Example Medicine", "Example medicine : Series B, a journal"],
      ["Example Medicine", "Example medicine : Supplement"],
      ["Example Medicine", "Example medicine : B"],
      ["Example Medicine", "Example medicine : 2"],
      ["Example Medicine", "Example medicine : II"],
      ["Example Medicine", "Example medicine : Heart Failure"],
      ["Example Medicine", "Example medicine : condensed matter"],
      ["Example Medicine", "Example medicine : theory and practice"],
      ["Example Medicine", "Example medicine : ABC"],
      ["Example Medicine", "Other medicine : a journal"],
      ["Journal A : one", "Journal A : two"],
      // Not the place, or another one
      ["Example Medicine (Basel)", "Example Medicine (Berlin)"],
      ["Example Medicine (Berl)", "Example Medicine (Berlin)"],
      ["Example Physics", "Example Physics (A)"],
      ["Example Physics", "Example Physics (Section A)"],
      ["Example Medicine", "Example Medicine (1985)"],
      ["Example Medicine", "Example Medicine (Clin Res Ed)"],
      ["Example Medicine", "Example Medicine (Online)"],
      ["Example Medicine", "Example Medicine (English)"],
      ["Example Medicine", "Example Medicine (British Volume)"],
      ["Example Medicine", "Example Medicine (Br)"],
      ["Example Medicine", "Example Medicine (European Volume)"],
      ["Example Medicine", "Example Medicine (Volume 2)"],
      ["Example Medicine", "Example Medicine (Pt B)"],
      ["Example Medicine", "Example Medicine (II)"],
      ["Example Medicine", "Example Medicine (CD-ROM)"],
      ["Example Medicine", "Example Medicine (Nursing)"],
      ["Example Medicine", "Example Medicine (Italian)"],
      ["Example Medicine", "Example Medicine (Letters)"],
      ["Example Medicine", "Example Medicine (Proceedings)"],
      ["Example Medicine", "Example Medicine (Moscow)"],
      ["Example Medicine", "Example Medicine (Taipei)"],
      ["Example Medicine", "Example Medicine (Bristol, England)"],
      ["Example Medicine", "Example Medicine (Japan)"],
      ["Example Medicine", "Example Medicine (Web)"],
      ["Example Medicine", "Example Medicine (1993-2005)"],
      ["Example Medicine", "Example Medicine (Basel, Example)"],
      ["Example Medicine", "Example Medicine (ACGME)"],
      ["Cancer", "Cancers (Basel)"],
      // Not the beginning of the word
      ["Natl Med", "National Medicine"],
    ]
  );
});

describe("author", () => {
  const person = (family: string, given?: string): AuthorName => ({
    family,
    ...(given !== undefined && { given }),
  });
  const same: [AuthorName[], AuthorName[]][] = [
    [[person("Smith", "Megan J")], [person("Smith", "Megan J.")]],
    [[person("Smith", "Megan J")], [person("Smith", "M. J.")]],
    [[person("Smith", "Megan J")], [person("Smith", "MJ")]],
    [[person("Smith", "M.J.")], [person("Smith", "M J")]],
    [[person("Sartre", "Jean-Paul")], [person("Sartre", "J.-P.")]],
    [[person("Sartre", "Jean-Paul")], [person("Sartre", "JP")]],
    [[person("SMITH", "JOHN")], [person("Smith", "John")]],
    [[person("O'Brien", "Ann")], [person("O\u2019Brien", "A")]],
    [[person("Garc\u00eda", "Ana")], [person("Garc&iacute;a", "Ana")]],
    [[person("Smith")], [person("Smith", " ")]],
    [[person("Example Society")], [{ literal: "Example society" }]],
    // The initials in the field of the family name
    [[{ literal: "Good T.L." }], [person("Good", "Thomas Lee")]],
    [[person("Yeung S.S.")], [person("Yeung", "S. S.")]],
    [[person("de Vries B.")], [person("de Vries", "Bram")]],
    [[{ literal: "Good T. L." }], [person("Good", "TL")]],
    [[{ literal: "Good TL" }], [{ literal: "Good T.L." }]],
    [[{ literal: "Good, T.-L." }], [person("Good", "Tom-Lee")]],
  ];
  const different: [AuthorName[], AuthorName[]][] = [
    [[person("Smith", "Megan J")], [person("Smith", "M. K.")]],
    [[person("Smith", "Megan")], [person("Smith", "Mary")]],
    [[person("Smith", "Megan")], [person("Smith", "Megan J")]],
    [[person("Smith", "Megan")], [person("Smith", "J")]],
    [[person("Smith", "Megan")], [person("Smith")]],
    [[person("Smith", "Meg")], [person("Smith", "Megan")]],
    [[person("Smith", "Al")], [person("Smith", "A. L.")]],
    [[person("Smith", "M")], [person("Smythe", "M")]],
    [[person("Smith", "M")], [person("Smith", "M"), person("Jones", "A")]],
    [
      [person("Smith", "M"), person("Jones", "A")],
      [person("Jones", "A"), person("Smith", "M")],
    ],
    [[{ literal: "Good T.L." }], [person("Good", "Lee Thomas")]],
    [[{ literal: "Good T.L." }], [person("Good", "Thomas")]],
    [[{ literal: "Good T.L." }], [person("Goode", "Thomas Lee")]],
    [[{ literal: "Good T.L." }], [person("Good")]],
    [[{ literal: "Smith III" }], [person("Smith", "Ian Ivan Igor")]],
    [[{ literal: "Study Group A" }], [{ literal: "Study Group B" }]],
    [[{ literal: "Good Thomas" }], [person("Good", "Thomas")]],
    // The whole given name, not an initial
    [[person("\u738b", "\u660e")], [person("\u738b", "\u660e\u83ef")]],
    [[person("Organization", "World Health")], [{ literal: "World Health Organization" }]],
  ];
  it.each(same)("takes %j and %j for the same", (a, b) => {
    expect([isSameAuthors(a, b), isSameAuthors(b, a)]).toEqual([true, true]);
  });
  it.each(different)("takes %j and %j for different", (a, b) => {
    expect([isSameAuthors(a, b), isSameAuthors(b, a)]).toEqual([false, false]);
  });
});

describe("issued", () => {
  it.each([
    [[2016, 7, 1], [2016, 7], true],
    [[2016, 7, 1], [2016], true],
    [["2016", "07"], [2016, 7], true],
    [[2016, 7, 1], [2016, 8], false],
    [[2016, 7, 1], [2016, 7, 2], false],
    [[2016], [2017, 1], false],
    [[2016], [], false],
  ])("compares %j with %j: %s", (a, b, expected) => {
    expect([isSameIssued(a, b), isSameIssued(b, a)]).toEqual([expected, expected]);
  });
});

describe("page", () => {
  table(
    isSamePage,
    [
      ["123-129", "123\u2013129"],
      ["123-129", "123 -- 129"],
      ["123-129", "123-9"],
      ["123-129", "123-29"],
      ["S12-S19", "S12-9"],
      ["S12-S19", "s12-s19"],
      ["S9-S10", "S9-10"],
      ["1-5, 10-12", "1-5,10-2"],
      ["1", "1-1"],
      ["e10", "e10-e10"],
    ],
    [
      ["e123", "123"],
      ["123-129", "123-139"],
      ["129-3", "129-133"],
      ["12-19", "112-119"],
      ["12 34", "1234"],
      ["S12-S19", "12-19"],
      ["1-5", "1-5, 10-12"],
    ]
  );
});

describe("the first page only", () => {
  it.each([
    ["581-587", "581", true],
    ["S581-7", "S581", true],
    ["581", "581-587", false],
    ["581-587", "587", false],
    ["581-587", "58", false],
    ["581-0", "581", false],
    ["581-587, 590", "581", false],
  ])("is nothing new in the remote record: %j and %j are the same: %s", (local, remote, same) => {
    expect(isSamePage(local, remote)).toBe(same);
  });
});

describe.each(["volume", "issue"] as const)("%s", (field) => {
  const label = field === "volume" ? "Volume" : "Issue";
  table(
    (a, b) => isSameNumber(field, a, b),
    [
      ["13", `${label} 13`],
      ["13", field === "volume" ? "Vol. 13" : "No. 13"],
      ["3", "03"],
      ["1-2", "1\u20132"],
      ["1-2", "01-02"],
      ["Suppl 1", "SUPPL 1"],
    ],
    [
      ["13", "31"],
      ["0", "10"],
      ["3", "30"],
      ["3.05", "3.5"],
      ["1", "1-2"],
      ["1", "Suppl 1"],
      ["13", field === "volume" ? "Issue 13" : "Volume 13"],
    ]
  );
});
