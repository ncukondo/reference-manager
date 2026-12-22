import { describe, expect, it } from "vitest";
import {
  type AttachmentFile,
  type Attachments,
  RESERVED_ROLES,
  checkFulltext,
  isFulltextFormat,
  isFulltextName,
  isReservedRole,
  isValidArchiveFiles,
} from "./types.js";

describe("AttachmentFile interface", () => {
  it("should allow valid attachment file with required fields", () => {
    const file: AttachmentFile = {
      filename: "fulltext.pdf",
      role: "fulltext",
    };
    expect(file.filename).toBe("fulltext.pdf");
    expect(file.role).toBe("fulltext");
    expect(file.label).toBeUndefined();
  });

  it("should allow attachment file with optional label", () => {
    const file: AttachmentFile = {
      filename: "supplement-table-s1.xlsx",
      role: "supplement",
      label: "Table S1",
    };
    expect(file.label).toBe("Table S1");
  });
});

describe("Attachments interface", () => {
  it("should allow valid attachments container", () => {
    const attachments: Attachments = {
      directory: "Smith-2024-PMID12345678-123e4567",
      files: [
        { filename: "fulltext.pdf", role: "fulltext" },
        { filename: "fulltext.md", role: "fulltext" },
      ],
    };
    expect(attachments.directory).toBe("Smith-2024-PMID12345678-123e4567");
    expect(attachments.files).toHaveLength(2);
  });

  it("should allow empty files array", () => {
    const attachments: Attachments = {
      directory: "Smith-2024-123e4567",
      files: [],
    };
    expect(attachments.files).toHaveLength(0);
  });
});

describe("RESERVED_ROLES", () => {
  it("should contain all reserved roles", () => {
    expect(RESERVED_ROLES).toContain("fulltext");
    expect(RESERVED_ROLES).toContain("supplement");
    expect(RESERVED_ROLES).toContain("notes");
    expect(RESERVED_ROLES).toContain("draft");
    expect(RESERVED_ROLES).toContain("archive");
  });

  it("should have exactly 5 reserved roles", () => {
    expect(RESERVED_ROLES).toHaveLength(5);
  });
});

describe("isReservedRole", () => {
  it("should return true for reserved roles", () => {
    expect(isReservedRole("fulltext")).toBe(true);
    expect(isReservedRole("supplement")).toBe(true);
    expect(isReservedRole("notes")).toBe(true);
    expect(isReservedRole("draft")).toBe(true);
    expect(isReservedRole("archive")).toBe(true);
  });

  it("should return false for custom roles", () => {
    expect(isReservedRole("slides")).toBe(false);
    expect(isReservedRole("poster")).toBe(false);
    expect(isReservedRole("code")).toBe(false);
    expect(isReservedRole("data")).toBe(false);
  });

  it("should return false for empty string", () => {
    expect(isReservedRole("")).toBe(false);
  });
});

describe("checkFulltext (#180)", () => {
  const files: AttachmentFile[] = [
    { filename: "fulltext.pdf", role: "fulltext" },
    { filename: "fulltext-alt.pdf", role: "fulltext" },
    { filename: "fulltext.txt", role: "fulltext" },
    { filename: "notes.md", role: "notes" },
  ];

  it("should allow a PDF or Markdown file of a format that has no fulltext", () => {
    expect(checkFulltext([], "paper.pdf")).toBeUndefined();
    expect(checkFulltext(files, "fulltext.md")).toBeUndefined();
    expect(checkFulltext(files, "FULLTEXT.MD")).toBeUndefined();
  });

  it("should name the fulltext of the format that has one: the first", () => {
    expect(checkFulltext(files, "other.pdf")).toEqual({
      kind: "taken",
      fulltext: { filename: "fulltext.pdf", role: "fulltext" },
    });
    expect(checkFulltext(files, "OTHER.PDF")).toEqual(expect.objectContaining({ kind: "taken" }));
  });

  it("should not count the file itself", () => {
    expect(
      checkFulltext([{ filename: "fulltext.md", role: "fulltext" }], "fulltext.md")
    ).toBeUndefined();
  });

  it("should refuse other formats, whatever is recorded", () => {
    expect(checkFulltext([], "paper.docx")).toEqual({ kind: "format" });
    expect(checkFulltext([], "paper.txt")).toEqual({ kind: "format" });
    expect(checkFulltext([], "paper.markdown")).toEqual({ kind: "format" });
  });
});

describe("isFulltextFormat and isFulltextName", () => {
  it("should accept PDF and Markdown in any case", () => {
    expect(isFulltextFormat("a.pdf")).toBe(true);
    expect(isFulltextFormat("a.MD")).toBe(true);
    expect(isFulltextFormat("a.txt")).toBe(false);
  });

  it("should take fulltext.<ext> in any case as the name of the convention", () => {
    expect(isFulltextName("fulltext.pdf")).toBe(true);
    expect(isFulltextName("FULLTEXT.md")).toBe(true);
    expect(isFulltextName("fulltext-v2.pdf")).toBe(false);
  });
});

describe("isValidArchiveFiles", () => {
  it("should return true for empty files array", () => {
    expect(isValidArchiveFiles([])).toBe(true);
  });

  it("should return true for single archive file", () => {
    const files: AttachmentFile[] = [{ filename: "archive.mhtml", role: "archive" }];
    expect(isValidArchiveFiles(files)).toBe(true);
  });

  it("should return true for single HTML archive file", () => {
    const files: AttachmentFile[] = [{ filename: "archive.html", role: "archive" }];
    expect(isValidArchiveFiles(files)).toBe(true);
  });

  it("should return false for two archive files", () => {
    const files: AttachmentFile[] = [
      { filename: "archive.mhtml", role: "archive" },
      { filename: "archive.html", role: "archive" },
    ];
    expect(isValidArchiveFiles(files)).toBe(false);
  });

  it("should ignore non-archive files", () => {
    const files: AttachmentFile[] = [
      { filename: "archive.mhtml", role: "archive" },
      { filename: "fulltext.pdf", role: "fulltext" },
      { filename: "notes.md", role: "notes" },
    ];
    expect(isValidArchiveFiles(files)).toBe(true);
  });
});
