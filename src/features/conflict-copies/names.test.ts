import { describe, expect, it } from "vitest";
import { isClientMarkedName, isConflictCopyName, originalNameOf } from "./names";

describe("isConflictCopyName", () => {
  // Names that sync clients give a conflict copy of library.json (ADR-019)
  it.each([
    ["OneDrive", "library-DESKTOP-1AB2C3D.json"],
    ["OneDrive, Japanese computer name", "library-山田のノートPC.json"],
    ["Dropbox", "library (Taro's conflicted copy 2026-12-22).json"],
    ["Dropbox, Japanese label", "library (Taro の競合したコピー 2026-12-22).json"],
    ["Google Drive, mark after the stem", "library [Conflict].json"],
    ["Google Drive, numbered", "library (1).json"],
    ["iCloud Drive (Mac)", "library 2.json"],
    ["iCloud for Windows", "library(1).json"],
    ["Box", "library (user@example.com).json"],
    ["Nextcloud", "library (conflicted copy 2026-12-22 093612).json"],
    ["Syncthing", "library.sync-conflict-20261222-093612-ABCDEFG.json"],
    ["underscore", "library_copy.json"],
    ["upper-case extension", "library-PC.JSON"],
    ["upper-case stem", "Library-PC.json"],
  ])("matches %s: %s", (_client, name) => {
    expect(isConflictCopyName("library.json", name)).toBe(true);
  });

  it("compares the names in NFC", () => {
    const stemNfd = "文献ライブラリ".normalize("NFD");
    expect(isConflictCopyName(`${stemNfd}.json`, "文献ライブラリ-PC.json".normalize("NFC"))).toBe(
      true
    );
    expect(
      isConflictCopyName("文献ライブラリ.json", "文献ライブラリ-PC.json".normalize("NFD"))
    ).toBe(true);
  });

  it.each([
    ["the library itself", "library.json"],
    ["the library itself, other case", "LIBRARY.json"],
    ["a temporary file of a write", "library.json.0a1b2c3d-1111-2222-3333-444455556666.tmp"],
    ["a temporary copy with the extension in front", "library-PC.json.tmp"],
    ["another extension", "library.jsonl"],
    ["a kept damaged file", "library.json.broken"],
    ["another stem", "references-PC.json"],
    ["a longer word", "libraryX.json"],
    ["a word in front", "old library.json"],
    ["no separator before the extension", "library2.json"],
  ])("does not match %s: %s", (_case, name) => {
    expect(isConflictCopyName("library.json", name)).toBe(false);
  });

  it("works for a library without an extension", () => {
    expect(isConflictCopyName("library", "library-PC")).toBe(true);
    expect(isConflictCopyName("library", "library")).toBe(false);
    expect(isConflictCopyName("library", "library.0a1b.tmp")).toBe(false);
  });
});

describe("isClientMarkedName", () => {
  // A mark that only a sync client puts there: such a file is a copy whatever it shares with the library
  it.each([
    ["Dropbox", "library (Taro's conflicted copy 2026-12-22).json"],
    ["Dropbox, Japanese label", "library (Taro の競合したコピー 2026-12-22).json"],
    ["Google Drive, mark", "library [Conflict].json"],
    ["Google Drive, numbered", "library (1).json"],
    ["iCloud Drive (Mac)", "library 2.json"],
    ["iCloud for Windows", "library(1).json"],
    ["Nextcloud", "library (conflicted copy 2026-12-22 093612).json"],
    ["Syncthing", "library.sync-conflict-20261222-093612-ABCDEFG.json"],
    ["a copy held by an interrupted set-aside", "library (1).set-aside-4242-1766395000000.json"],
    ["Dropbox, Japanese label as written", "library (Taro の競合コピー 2026-12-22).json"],
    ["Dropbox, case conflict", "library (Case Conflict).json"],
    ["Dropbox, selective sync", "library (Selective Sync Conflict).json"],
    ["ownCloud and older Nextcloud", "library_conflict-20261222-093612.json"],
    ["Seafile", "library (SFConflict taro@example.com 2026-12-22-09-36-12).json"],
    ["Dropbox, ignored item", "library (Ignored Item Conflict).json"],
    ["Dropbox, encoding", "library (Unicode Encoding Conflict).json"],
    ["Google Drive, numbered mark", "library [Conflict 1].json"],
    ["Dropbox, Spanish label", "library (copia en conflicto de Taro 2026-12-22).json"],
  ])("marks %s: %s", (_client, name) => {
    expect(isClientMarkedName("library.json", name)).toBe(true);
  });

  // Also names that a user could give: the content decides
  it.each([
    ["OneDrive (a computer name)", "library-DESKTOP-1AB2C3D.json"],
    ["Box (an address)", "library (user@example.com).json"],
    ["a year", "library 2024.json"],
    ["a word", "library-thesis.json"],
    ["the word conflict in a user's name", "library_conflicts_notes.json"],
    ["the word conflicts after a hyphen", "library-conflicts.json"],
    ["a conflict mark without its time", "library_conflict.json"],
    ["the word in a user's parentheses", "library (conflict notes).json"],
    ["the plural in a user's parentheses", "library (no conflicts).json"],
    ["競合 in a user's parentheses", "library (競合メモ).json"],
    ["the plural in a user's brackets", "library [conflicts 2025].json"],
    ["the word conflict after other words", "library-notes-on-conflict.json"],
    [
      "a copy of a user's file held by set-aside",
      "library-thesis.set-aside-4242-1766395000000.json",
    ],
    ["not a candidate", "references (1).json"],
  ])("does not mark %s: %s", (_case, name) => {
    expect(isClientMarkedName("library.json", name)).toBe(false);
  });
});

describe("originalNameOf", () => {
  it("takes off what set-aside adds while it holds a copy", () => {
    expect(originalNameOf("library (1).set-aside-4242-1766395000000.json")).toBe(
      "library (1).json"
    );
    expect(originalNameOf("library-PC.set-aside-1-2")).toBe("library-PC");
  });

  it("leaves other names alone", () => {
    expect(originalNameOf("library (1).json")).toBe("library (1).json");
    expect(originalNameOf("library-set-aside.json")).toBe("library-set-aside.json");
  });
});
