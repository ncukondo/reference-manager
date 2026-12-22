import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Library } from "../../core/library.js";
import type {
  AddAttachmentResult,
  DetachAttachmentResult,
  GetAttachmentResult,
  ListAttachmentsResult,
  OpenAttachmentResult,
  SyncAttachmentResult,
} from "../../features/operations/attachments/index.js";
import type { InferredFile } from "../../features/operations/attachments/sync.js";
import type { ExecutionContext } from "../execution-context.js";
import {
  type AttachAddOptions,
  type AttachDetachOptions,
  type AttachGetOptions,
  type AttachListOptions,
  type AttachOpenOptions,
  type AttachSyncOptions,
  NAMING_CONVENTION,
  buildRoleOverridesFromSuggestions,
  executeAttachAdd,
  executeAttachDetach,
  executeAttachGet,
  executeAttachList,
  executeAttachOpen,
  executeAttachSync,
  formatAttachAddOutput,
  formatAttachDetachOutput,
  formatAttachGetOutput,
  formatAttachListOutput,
  formatAttachOpenOutput,
  formatAttachSyncOutput,
  formatSyncPreviewWithSuggestions,
  generateRenameMap,
  getAttachExitCode,
  handleAttachDetachAction,
  handleAttachSyncAction,
  syncNewFilesWithRolePrompt,
} from "./attach.js";

// Mock attachment operations
const mockAddAttachment = vi.fn();
const mockListAttachments = vi.fn();
const mockGetAttachment = vi.fn();
const mockDetachAttachment = vi.fn();
const mockSyncAttachments = vi.fn();
const mockOpenAttachment = vi.fn();

const mockSuggestRoleFromContext = vi.fn();

vi.mock("../../features/operations/attachments/index.js", () => ({
  addAttachment: (...args: unknown[]) => mockAddAttachment(...args),
  listAttachments: (...args: unknown[]) => mockListAttachments(...args),
  getAttachment: (...args: unknown[]) => mockGetAttachment(...args),
  detachAttachment: (...args: unknown[]) => mockDetachAttachment(...args),
  syncAttachments: (...args: unknown[]) => mockSyncAttachments(...args),
  openAttachment: (...args: unknown[]) => mockOpenAttachment(...args),
}));

vi.mock("../../features/operations/attachments/sync.js", () => ({
  suggestRoleFromContext: (...args: unknown[]) => mockSuggestRoleFromContext(...args),
}));

// Mocks for action handler tests
const mockLoadConfigWithOverrides = vi.fn();
const mockIsTTY = vi.fn();
const mockSetExitCode = vi.fn();
const mockSetExitCodeAfterSave = vi.fn();
const mockCreateExecutionContext = vi.fn();
const mockReadChoice = vi.fn();
const mockReadConfirmation = vi.fn();

vi.mock("../helpers.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../helpers.js")>();
  return {
    ...actual,
    loadConfigWithOverrides: (...args: unknown[]) => mockLoadConfigWithOverrides(...args),
    isTTY: () => mockIsTTY(),
    setExitCode: (...args: unknown[]) => mockSetExitCode(...args),
    setExitCodeAfterSave: (...args: unknown[]) => mockSetExitCodeAfterSave(...args),
    readChoice: (...args: unknown[]) => mockReadChoice(...args),
    readConfirmation: (...args: unknown[]) => mockReadConfirmation(...args),
    // The prompts of the sync steps, which end the command when the user cancels
    askChoice: (...args: unknown[]) => mockReadChoice(...args),
    askConfirmation: (...args: unknown[]) => mockReadConfirmation(...args),
  };
});

vi.mock("../execution-context.js", () => ({
  createExecutionContext: (...args: unknown[]) => mockCreateExecutionContext(...args),
}));

vi.mock("../../core/library.js", () => ({
  Library: { load: vi.fn() },
}));

describe("attach command", () => {
  const mockLibrary = {
    find: vi.fn(),
  } as unknown as Library;

  const localContext: ExecutionContext = {
    library: mockLibrary,
  };

  const attachmentsDirectory = "/home/user/.reference-manager/attachments";

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("executeAttachOpen", () => {
    it("should open attachment directory", async () => {
      const result: OpenAttachmentResult = {
        success: true,
        path: "/home/user/.reference-manager/attachments/Smith-2024-123e4567",
        directoryCreated: false,
      };
      mockOpenAttachment.mockResolvedValue(result);

      const options: AttachOpenOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory,
      };

      const actual = await executeAttachOpen(options, localContext);

      expect(actual.success).toBe(true);
      expect(actual.path).toBe(result.path);
      expect(mockOpenAttachment).toHaveBeenCalledWith(localContext.library, {
        identifier: "Smith-2024",
        attachmentsDirectory,
        print: undefined,
        filename: undefined,
        role: undefined,
        idType: undefined,
      });
    });

    it("should open specific file", async () => {
      const result: OpenAttachmentResult = {
        success: true,
        path: "/home/user/.reference-manager/attachments/Smith-2024-123e4567/fulltext.pdf",
      };
      mockOpenAttachment.mockResolvedValue(result);

      const options: AttachOpenOptions = {
        identifier: "Smith-2024",
        filename: "fulltext.pdf",
        attachmentsDirectory,
      };

      const actual = await executeAttachOpen(options, localContext);

      expect(actual.success).toBe(true);
      expect(actual.path).toContain("fulltext.pdf");
    });

    it("should open file by role", async () => {
      const result: OpenAttachmentResult = {
        success: true,
        path: "/home/user/.reference-manager/attachments/Smith-2024-123e4567/notes.md",
      };
      mockOpenAttachment.mockResolvedValue(result);

      const options: AttachOpenOptions = {
        identifier: "Smith-2024",
        role: "notes",
        attachmentsDirectory,
      };

      const actual = await executeAttachOpen(options, localContext);

      expect(actual.success).toBe(true);
    });

    it("should print path instead of opening", async () => {
      const result: OpenAttachmentResult = {
        success: true,
        path: "/home/user/.reference-manager/attachments/Smith-2024-123e4567",
      };
      mockOpenAttachment.mockResolvedValue(result);

      const options: AttachOpenOptions = {
        identifier: "Smith-2024",
        print: true,
        attachmentsDirectory,
      };

      const actual = await executeAttachOpen(options, localContext);

      expect(actual.success).toBe(true);
      expect(mockOpenAttachment).toHaveBeenCalledWith(localContext.library, {
        identifier: "Smith-2024",
        attachmentsDirectory,
        print: true,
        filename: undefined,
        role: undefined,
        idType: undefined,
      });
    });

    it("should create directory if not exists", async () => {
      const result: OpenAttachmentResult = {
        success: true,
        path: "/home/user/.reference-manager/attachments/Smith-2024-123e4567",
        directoryCreated: true,
      };
      mockOpenAttachment.mockResolvedValue(result);

      const options: AttachOpenOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory,
      };

      const actual = await executeAttachOpen(options, localContext);

      expect(actual.success).toBe(true);
      expect(actual.directoryCreated).toBe(true);
    });
  });

  describe("executeAttachAdd", () => {
    it("should add attachment with role", async () => {
      const result: AddAttachmentResult = {
        success: true,
        filename: "supplement-table-s1.xlsx",
        directory: "Smith-2024-123e4567",
      };
      mockAddAttachment.mockResolvedValue(result);

      const options: AttachAddOptions = {
        identifier: "Smith-2024",
        filePath: "/path/to/table.xlsx",
        role: "supplement",
        label: "Table S1",
        attachmentsDirectory,
      };

      const actual = await executeAttachAdd(options, localContext);

      expect(actual.success).toBe(true);
      expect(actual.filename).toBe("supplement-table-s1.xlsx");
      expect(mockAddAttachment).toHaveBeenCalledWith(localContext.library, {
        identifier: "Smith-2024",
        filePath: "/path/to/table.xlsx",
        role: "supplement",
        label: "Table S1",
        attachmentsDirectory,
        move: undefined,
        force: undefined,
        idType: undefined,
      });
    });

    it("should move file instead of copy", async () => {
      const result: AddAttachmentResult = {
        success: true,
        filename: "notes.md",
        directory: "Smith-2024-123e4567",
      };
      mockAddAttachment.mockResolvedValue(result);

      const options: AttachAddOptions = {
        identifier: "Smith-2024",
        filePath: "/path/to/notes.md",
        role: "notes",
        move: true,
        attachmentsDirectory,
      };

      const actual = await executeAttachAdd(options, localContext);

      expect(actual.success).toBe(true);
      expect(mockAddAttachment).toHaveBeenCalledWith(
        localContext.library,
        expect.objectContaining({ move: true })
      );
    });

    it("should force overwrite existing file", async () => {
      const result: AddAttachmentResult = {
        success: true,
        filename: "fulltext.pdf",
        directory: "Smith-2024-123e4567",
        overwritten: true,
      };
      mockAddAttachment.mockResolvedValue(result);

      const options: AttachAddOptions = {
        identifier: "Smith-2024",
        filePath: "/path/to/new-paper.pdf",
        role: "fulltext",
        force: true,
        attachmentsDirectory,
      };

      const actual = await executeAttachAdd(options, localContext);

      expect(actual.success).toBe(true);
      expect(actual.overwritten).toBe(true);
    });

    it("should return error when file exists without force", async () => {
      const result: AddAttachmentResult = {
        success: false,
        existingFile: "fulltext.pdf",
        requiresConfirmation: true,
      };
      mockAddAttachment.mockResolvedValue(result);

      const options: AttachAddOptions = {
        identifier: "Smith-2024",
        filePath: "/path/to/paper.pdf",
        role: "fulltext",
        attachmentsDirectory,
      };

      const actual = await executeAttachAdd(options, localContext);

      expect(actual.success).toBe(false);
      expect(actual.requiresConfirmation).toBe(true);
    });
  });

  describe("executeAttachList", () => {
    it("should list all attachments", async () => {
      const result: ListAttachmentsResult = {
        success: true,
        directory: "Smith-2024-123e4567",
        files: [
          { filename: "fulltext.pdf", role: "fulltext" },
          { filename: "supplement-table-s1.xlsx", role: "supplement", label: "Table S1" },
          { filename: "notes.md", role: "notes" },
        ],
      };
      mockListAttachments.mockResolvedValue(result);

      const options: AttachListOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory,
      };

      const actual = await executeAttachList(options, localContext);

      expect(actual.success).toBe(true);
      expect(actual.files).toHaveLength(3);
    });

    it("should filter by role", async () => {
      const result: ListAttachmentsResult = {
        success: true,
        directory: "Smith-2024-123e4567",
        files: [{ filename: "supplement-table-s1.xlsx", role: "supplement", label: "Table S1" }],
      };
      mockListAttachments.mockResolvedValue(result);

      const options: AttachListOptions = {
        identifier: "Smith-2024",
        role: "supplement",
        attachmentsDirectory,
      };

      const actual = await executeAttachList(options, localContext);

      expect(actual.success).toBe(true);
      expect(actual.files).toHaveLength(1);
      expect(actual.files[0].role).toBe("supplement");
    });
  });

  describe("executeAttachGet", () => {
    it("should get file path", async () => {
      const result: GetAttachmentResult = {
        success: true,
        path: "/home/user/.reference-manager/attachments/Smith-2024-123e4567/fulltext.pdf",
      };
      mockGetAttachment.mockResolvedValue(result);

      const options: AttachGetOptions = {
        identifier: "Smith-2024",
        filename: "fulltext.pdf",
        attachmentsDirectory,
      };

      const actual = await executeAttachGet(options, localContext);

      expect(actual.success).toBe(true);
      expect(actual.path).toContain("fulltext.pdf");
    });

    it("should get file content to stdout", async () => {
      const result: GetAttachmentResult = {
        success: true,
        path: "/home/user/.reference-manager/attachments/Smith-2024-123e4567/notes.md",
        content: Buffer.from("# Notes\n\nSome notes here."),
      };
      mockGetAttachment.mockResolvedValue(result);

      const options: AttachGetOptions = {
        identifier: "Smith-2024",
        filename: "notes.md",
        stdout: true,
        attachmentsDirectory,
      };

      const actual = await executeAttachGet(options, localContext);

      expect(actual.success).toBe(true);
      expect(actual.content).toBeDefined();
    });
  });

  describe("executeAttachDetach", () => {
    it("should detach specific file", async () => {
      const result: DetachAttachmentResult = {
        success: true,
        detached: ["supplement-table-s1.xlsx"],
        deleted: [],
      };
      mockDetachAttachment.mockResolvedValue(result);

      const options: AttachDetachOptions = {
        identifier: "Smith-2024",
        filename: "supplement-table-s1.xlsx",
        attachmentsDirectory,
      };

      const actual = await executeAttachDetach(options, localContext);

      expect(actual.success).toBe(true);
      expect(actual.detached).toContain("supplement-table-s1.xlsx");
    });

    it("should detach and delete file", async () => {
      const result: DetachAttachmentResult = {
        success: true,
        detached: ["notes.md"],
        deleted: ["notes.md"],
      };
      mockDetachAttachment.mockResolvedValue(result);

      const options: AttachDetachOptions = {
        identifier: "Smith-2024",
        filename: "notes.md",
        delete: true,
        attachmentsDirectory,
      };

      const actual = await executeAttachDetach(options, localContext);

      expect(actual.success).toBe(true);
      expect(actual.deleted).toContain("notes.md");
    });

    it("should detach all files of role", async () => {
      const result: DetachAttachmentResult = {
        success: true,
        detached: ["draft-v1.pdf", "draft-v2.pdf"],
        deleted: [],
      };
      mockDetachAttachment.mockResolvedValue(result);

      const options: AttachDetachOptions = {
        identifier: "Smith-2024",
        role: "draft",
        all: true,
        attachmentsDirectory,
      };

      const actual = await executeAttachDetach(options, localContext);

      expect(actual.success).toBe(true);
      expect(actual.detached).toHaveLength(2);
    });

    it("should delete directory when last file removed", async () => {
      const result: DetachAttachmentResult = {
        success: true,
        detached: ["fulltext.pdf"],
        deleted: ["fulltext.pdf"],
        directoryDeleted: true,
      };
      mockDetachAttachment.mockResolvedValue(result);

      const options: AttachDetachOptions = {
        identifier: "Smith-2024",
        filename: "fulltext.pdf",
        delete: true,
        attachmentsDirectory,
      };

      const actual = await executeAttachDetach(options, localContext);

      expect(actual.success).toBe(true);
      expect(actual.directoryDeleted).toBe(true);
    });
  });

  describe("executeAttachSync", () => {
    it("should detect new files (dry-run)", async () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [
          { filename: "supplement-data.csv", role: "supplement", label: "data" },
          { filename: "notes.md", role: "notes" },
        ],
        missingFiles: [],
        applied: false,
      };
      mockSyncAttachments.mockResolvedValue(result);

      const options: AttachSyncOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory,
      };

      const actual = await executeAttachSync(options, localContext);

      expect(actual.success).toBe(true);
      expect(actual.newFiles).toHaveLength(2);
      expect(actual.applied).toBe(false);
    });

    it("should apply changes with --yes", async () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "supplement-data.csv", role: "supplement", label: "data" }],
        missingFiles: [],
        applied: true,
      };
      mockSyncAttachments.mockResolvedValue(result);

      const options: AttachSyncOptions = {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory,
      };

      const actual = await executeAttachSync(options, localContext);

      expect(actual.success).toBe(true);
      expect(actual.applied).toBe(true);
    });

    it("should detect missing files", async () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [],
        missingFiles: ["old-file.pdf"],
        applied: false,
      };
      mockSyncAttachments.mockResolvedValue(result);

      const options: AttachSyncOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory,
      };

      const actual = await executeAttachSync(options, localContext);

      expect(actual.success).toBe(true);
      expect(actual.missingFiles).toContain("old-file.pdf");
    });

    it("should remove missing files with --fix", async () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [],
        missingFiles: ["old-file.pdf"],
        applied: true,
      };
      mockSyncAttachments.mockResolvedValue(result);

      const options: AttachSyncOptions = {
        identifier: "Smith-2024",
        fix: true,
        attachmentsDirectory,
      };

      const actual = await executeAttachSync(options, localContext);

      expect(actual.success).toBe(true);
      expect(actual.applied).toBe(true);
    });
  });

  describe("formatAttachOpenOutput", () => {
    it("should format successful open", () => {
      const result: OpenAttachmentResult = {
        success: true,
        path: "/path/to/dir",
      };
      expect(formatAttachOpenOutput(result)).toBe("Opened: /path/to/dir");
    });

    it("should format created directory", () => {
      const result: OpenAttachmentResult = {
        success: true,
        path: "/path/to/dir",
        directoryCreated: true,
      };
      expect(formatAttachOpenOutput(result)).toBe("Created and opened: /path/to/dir");
    });

    it("should format error", () => {
      const result: OpenAttachmentResult = {
        success: false,
        error: "Reference not found",
      };
      expect(formatAttachOpenOutput(result)).toBe("Error: Reference not found");
    });
  });

  describe("formatAttachAddOutput", () => {
    it("should format successful add", () => {
      const result: AddAttachmentResult = {
        success: true,
        filename: "supplement-data.xlsx",
        directory: "Smith-2024-123e4567",
      };
      expect(formatAttachAddOutput(result)).toBe("Added: supplement-data.xlsx");
    });

    it("should format overwritten", () => {
      const result: AddAttachmentResult = {
        success: true,
        filename: "fulltext.pdf",
        directory: "Smith-2024-123e4567",
        overwritten: true,
      };
      expect(formatAttachAddOutput(result)).toBe("Added (overwritten): fulltext.pdf");
    });

    it("should format requires confirmation", () => {
      const result: AddAttachmentResult = {
        success: false,
        existingFile: "fulltext.pdf",
        requiresConfirmation: true,
      };
      expect(formatAttachAddOutput(result)).toBe(
        "File already exists: fulltext.pdf\nUse --force to overwrite."
      );
    });

    it("should point to sync for a file of that name that is not recorded", () => {
      const result: AddAttachmentResult = {
        success: false,
        existingFile: "fulltext.pdf",
        requiresConfirmation: true,
        isUnrecorded: true,
      };
      expect(formatAttachAddOutput(result, "Smith-2024")).toBe(
        "fulltext.pdf is in the folder but not recorded: `ref attach sync Smith-2024` records it; --force replaces it."
      );
    });

    it("should add a warning to success", () => {
      const result: AddAttachmentResult = {
        success: true,
        filename: "fulltext.pdf",
        warning: "The source /a.pdf was not deleted: busy",
      };
      expect(formatAttachAddOutput(result)).toBe(
        "Added: fulltext.pdf\nWarning: The source /a.pdf was not deleted: busy"
      );
    });
  });

  describe("formatAttachListOutput", () => {
    it("should format grouped by role", () => {
      const result: ListAttachmentsResult = {
        success: true,
        directory: "Smith-2024-123e4567",
        files: [
          { filename: "fulltext.pdf", role: "fulltext" },
          { filename: "fulltext.md", role: "fulltext" },
          { filename: "supplement-table-s1.xlsx", role: "supplement", label: "Table S1" },
          { filename: "notes.md", role: "notes" },
        ],
      };
      const output = formatAttachListOutput(result, "Smith-2024");

      expect(output).toContain("Smith-2024");
      expect(output).toContain("fulltext:");
      expect(output).toContain("fulltext.pdf");
      expect(output).toContain("fulltext.md");
      expect(output).toContain("supplement:");
      expect(output).toContain("supplement-table-s1.xlsx");
      expect(output).toContain('"Table S1"');
      expect(output).toContain("notes:");
      expect(output).toContain("notes.md");
    });

    it("should format empty list", () => {
      const result: ListAttachmentsResult = {
        success: true,
        files: [],
      };
      expect(formatAttachListOutput(result, "Smith-2024")).toBe(
        "No attachments for reference: Smith-2024"
      );
    });
  });

  describe("formatAttachGetOutput", () => {
    it("should format path", () => {
      const result: GetAttachmentResult = {
        success: true,
        path: "/path/to/file.pdf",
      };
      expect(formatAttachGetOutput(result)).toBe("/path/to/file.pdf");
    });

    it("should format content", () => {
      const result: GetAttachmentResult = {
        success: true,
        path: "/path/to/file.md",
        content: Buffer.from("# Hello"),
      };
      expect(formatAttachGetOutput(result)).toBe("# Hello");
    });
  });

  describe("formatAttachDetachOutput", () => {
    it("should format detached files", () => {
      const result: DetachAttachmentResult = {
        success: true,
        detached: ["file1.pdf", "file2.pdf"],
        deleted: [],
      };
      const output = formatAttachDetachOutput(result);
      expect(output).toContain("Detached: file1.pdf");
      expect(output).toContain("Detached: file2.pdf");
    });

    it("should format deleted files", () => {
      const result: DetachAttachmentResult = {
        success: true,
        detached: ["file.pdf"],
        deleted: ["file.pdf"],
      };
      const output = formatAttachDetachOutput(result);
      expect(output).toContain("Detached and deleted: file.pdf");
    });

    it("should format directory deleted", () => {
      const result: DetachAttachmentResult = {
        success: true,
        detached: ["file.pdf"],
        deleted: ["file.pdf"],
        directoryDeleted: true,
      };
      const output = formatAttachDetachOutput(result);
      expect(output).toContain("Directory removed");
    });
  });

  describe("NAMING_CONVENTION (#180)", () => {
    it("should not promise a custom role for {custom}-{label}.ext: sync infers other", () => {
      expect(NAMING_CONVENTION).not.toContain("{custom}");
      expect(NAMING_CONVENTION).toContain("other names");
      expect(NAMING_CONVENTION).toContain("fulltext.pdf / fulltext.md");
    });
  });

  describe("formatAttachSyncOutput", () => {
    it("should format new files found", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "new-file.pdf", role: "supplement", label: "Data" }],
        missingFiles: [],
        applied: false,
      };
      const output = formatAttachSyncOutput(result);
      expect(output).toContain("Found 1 new file");
      expect(output).toContain("new-file.pdf");
      expect(output).toContain('role: supplement, label: "Data"');
      expect(output).toContain("Run with --yes to add new files");
    });

    it("should format missing files found", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [],
        missingFiles: ["old-file.pdf"],
        applied: false,
      };
      const output = formatAttachSyncOutput(result);
      expect(output).toContain("Missing 1 file");
      expect(output).toContain("old-file.pdf");
      expect(output).toContain("Run with --fix to remove missing files");
    });

    it("should format applied changes", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "new-file.pdf", role: "supplement" }],
        missingFiles: [],
        applied: true,
      };
      const output = formatAttachSyncOutput(result);
      expect(output).toContain("Added 1 file");
    });

    it("should not print two blank lines in a row (#180)", () => {
      const missingOnly: SyncAttachmentResult = {
        success: true,
        newFiles: [],
        missingFiles: ["old-file.pdf"],
        applied: false,
      };
      const newOnly: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "notes.md", role: "notes" }],
        missingFiles: [],
        applied: false,
      };
      expect(formatAttachSyncOutput(missingOnly)).toBe(
        [
          "Missing 1 file (in metadata but not on disk):",
          "  old-file.pdf",
          "",
          "(dry-run: no changes made)",
          "Run with --fix to remove missing files from metadata",
        ].join("\n")
      );
      expect(formatAttachSyncOutput(newOnly)).not.toContain("\n\n\n");
    });

    it("should say that nothing was changed, not dry-run, after --yes (#180)", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [],
        missingFiles: ["old-file.pdf"],
        applied: false,
      };
      expect(formatAttachSyncOutput(result, { yes: true, fix: false })).toBe(
        [
          "Missing 1 file (in metadata but not on disk):",
          "  old-file.pdf",
          "",
          "No changes made.",
          "Run with --fix to remove missing files from metadata",
        ].join("\n")
      );
    });

    it("should say that nothing was changed after --fix with only new files (#180)", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "notes.md", role: "notes" }],
        missingFiles: [],
        applied: false,
      };
      expect(formatAttachSyncOutput(result, { yes: false, fix: true })).toBe(
        [
          "Found 1 new file:",
          "  notes.md → role: notes",
          "",
          "No changes made.",
          "Run with --yes to add new files",
        ].join("\n")
      );
    });

    it("should list the new files that --fix did not add (#180)", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "notes.md", role: "notes" }],
        missingFiles: ["old-file.pdf"],
        applied: true,
        addedFiles: [],
        removedFiles: ["old-file.pdf"],
      };
      expect(formatAttachSyncOutput(result, { yes: false, fix: true })).toBe(
        [
          "Found 1 new file:",
          "  notes.md → role: notes",
          "",
          "Removed 1 missing file from metadata:",
          "  old-file.pdf",
          "",
          "Changes applied.",
          "Run with --yes to add new files",
        ].join("\n")
      );
    });

    it("should list what --yes --fix recorded and removed, without hints (#180)", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "notes.md", role: "notes" }],
        missingFiles: ["old-file.pdf"],
        applied: true,
        addedFiles: [{ filename: "notes.md", role: "notes" }],
        removedFiles: ["old-file.pdf"],
      };
      const output = formatAttachSyncOutput(result, { yes: true, fix: true });
      expect(output).toContain("Added 1 file:\n  notes.md → role: notes");
      expect(output).toContain("Removed 1 missing file from metadata:");
      expect(output).toMatch(/Changes applied\.$/);
    });

    it("should format already in sync", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [],
        missingFiles: [],
        applied: false,
      };
      expect(formatAttachSyncOutput(result)).toBe("Already in sync.");
    });
  });

  describe("getAttachExitCode", () => {
    it("should return 0 for success", () => {
      expect(getAttachExitCode({ success: true } as OpenAttachmentResult)).toBe(0);
    });

    it("should return 1 for failure", () => {
      expect(getAttachExitCode({ success: false, error: "Error" } as OpenAttachmentResult)).toBe(1);
    });
  });

  describe("Interactive mode helpers", () => {
    // Note: Full interactive mode testing requires E2E tests with TTY simulation
    // These tests cover the format output functions used in interactive mode

    it("should format sync result with new files for interactive display", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [
          { filename: "supplement-data.csv", role: "supplement", label: "data" },
          { filename: "notes.md", role: "notes" },
        ],
        missingFiles: [],
        applied: true,
      };
      const output = formatAttachSyncOutput(result);

      expect(output).toContain("Added 2 files:");
      expect(output).toContain("supplement-data.csv");
      expect(output).toContain("notes.md");
    });

    it("should handle directory mode without interactive sync", () => {
      // When --no-sync is used, only open result is shown
      const result: OpenAttachmentResult = {
        success: true,
        path: "/path/to/dir",
        directoryCreated: true,
      };
      const output = formatAttachOpenOutput(result);
      expect(output).toBe("Created and opened: /path/to/dir");
    });
  });

  describe("buildRoleOverridesFromSuggestions", () => {
    beforeEach(() => {
      mockSuggestRoleFromContext.mockReset();
    });

    it("should build overrides for 'other' role files with suggestions", () => {
      const newFiles: InferredFile[] = [
        { filename: "mmc1.pdf", role: "other" },
        { filename: "supplement-data.csv", role: "supplement", label: "data" },
      ];
      mockSuggestRoleFromContext.mockReturnValueOnce("fulltext");

      const overrides = buildRoleOverridesFromSuggestions(newFiles);

      expect(overrides).toEqual({
        "mmc1.pdf": { role: "fulltext" },
      });
      expect(mockSuggestRoleFromContext).toHaveBeenCalledOnce();
    });

    it("should skip files that already have a known role", () => {
      const newFiles: InferredFile[] = [
        { filename: "fulltext.pdf", role: "fulltext" },
        { filename: "notes.md", role: "notes" },
      ];

      const overrides = buildRoleOverridesFromSuggestions(newFiles);

      expect(overrides).toEqual({});
      expect(mockSuggestRoleFromContext).not.toHaveBeenCalled();
    });

    it("should skip 'other' files when suggestion returns null", () => {
      const newFiles: InferredFile[] = [{ filename: "readme.xyz", role: "other" }];
      mockSuggestRoleFromContext.mockReturnValueOnce(null);

      const overrides = buildRoleOverridesFromSuggestions(newFiles);

      expect(overrides).toEqual({});
    });

    it("should use the new files named by the convention as context for suggestions", () => {
      const newFiles: InferredFile[] = [
        { filename: "mmc1.pdf", role: "other" },
        { filename: "fulltext.pdf", role: "fulltext" },
      ];
      mockSuggestRoleFromContext.mockReturnValueOnce("supplement");

      const overrides = buildRoleOverridesFromSuggestions(newFiles);

      expect(overrides).toEqual({
        "mmc1.pdf": { role: "supplement" },
      });
      // suggestRoleFromContext should receive the files named by the convention as context
      expect(mockSuggestRoleFromContext).toHaveBeenCalledWith("mmc1.pdf", [
        { filename: "fulltext.pdf", role: "fulltext" },
      ]);
    });
  });

  describe("role suggestions with the recorded files (#154)", () => {
    beforeEach(async () => {
      const actual = await vi.importActual<
        typeof import("../../features/operations/attachments/sync.js")
      >("../../features/operations/attachments/sync.js");
      mockSuggestRoleFromContext.mockImplementation(actual.suggestRoleFromContext);
      mockLoadConfigWithOverrides.mockResolvedValue({
        attachments: { directory: attachmentsDirectory },
      });
      mockCreateExecutionContext.mockResolvedValue(localContext);
      mockIsTTY.mockReturnValue(false);
      vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    });

    afterEach(() => {
      mockSuggestRoleFromContext.mockReset();
      mockReadChoice.mockReset();
      mockReadConfirmation.mockReset();
    });

    const dryRun = (
      newFiles: InferredFile[],
      existingFiles: SyncAttachmentResult["existingFiles"],
      missingFiles: string[] = []
    ): SyncAttachmentResult => ({
      success: true,
      newFiles,
      missingFiles,
      applied: false,
      existingFiles,
    });
    const applied: SyncAttachmentResult = {
      success: true,
      newFiles: [],
      missingFiles: [],
      applied: true,
    };

    it("should not suggest fulltext for a PDF when a fulltext PDF is recorded", () => {
      const overrides = buildRoleOverridesFromSuggestions(
        [{ filename: "mmc1.pdf", role: "other", label: "mmc1.pdf" }],
        [{ filename: "fulltext.pdf", role: "fulltext" }]
      );
      expect(overrides).toEqual({ "mmc1.pdf": { role: "supplement" } });
    });

    it("should suggest fulltext for only one of two unknown PDFs", () => {
      const overrides = buildRoleOverridesFromSuggestions(
        [
          { filename: "a.pdf", role: "other", label: "a.pdf" },
          { filename: "b.pdf", role: "other", label: "b.pdf" },
        ],
        []
      );
      expect(overrides).toEqual({
        "a.pdf": { role: "fulltext" },
        "b.pdf": { role: "supplement" },
      });
    });

    it("should suggest another role for a file named as fulltext of a recorded format", () => {
      const newFiles: InferredFile[] = [
        { filename: "fulltext-v2.pdf", role: "fulltext", label: "v2" },
      ];
      const overrides = buildRoleOverridesFromSuggestions(newFiles, [
        { filename: "fulltext.pdf", role: "fulltext" },
      ]);
      expect(overrides).toEqual({ "fulltext-v2.pdf": { role: "supplement", label: "v2" } });
      expect(generateRenameMap(newFiles, overrides)).toEqual({
        "fulltext-v2.pdf": "supplement-v2.pdf",
      });
    });

    it("should keep a file named as fulltext of a format that is not recorded", () => {
      const overrides = buildRoleOverridesFromSuggestions(
        [{ filename: "fulltext.md", role: "fulltext" }],
        [{ filename: "fulltext.pdf", role: "fulltext" }]
      );
      expect(overrides).toEqual({});
    });

    it("should keep only the first of two new files named as fulltext of one format", () => {
      const overrides = buildRoleOverridesFromSuggestions(
        [
          { filename: "fulltext-a.pdf", role: "fulltext", label: "a" },
          { filename: "fulltext-b.pdf", role: "fulltext", label: "b" },
        ],
        []
      );
      expect(overrides).toEqual({ "fulltext-b.pdf": { role: "supplement", label: "b" } });
    });

    it("should prefer fulltext.pdf to fulltext-v2.pdf, in the order sync reads them", () => {
      // The order of syncAttachments(): "-" sorts before "."
      const overrides = buildRoleOverridesFromSuggestions(
        [
          { filename: "fulltext-v2.pdf", role: "fulltext", label: "v2" },
          { filename: "fulltext.pdf", role: "fulltext" },
        ],
        []
      );
      expect(overrides).toEqual({ "fulltext-v2.pdf": { role: "supplement", label: "v2" } });
    });

    it("should suggest fulltext for a PDF when only a fulltext Markdown is recorded", () => {
      const overrides = buildRoleOverridesFromSuggestions(
        [{ filename: "paper.pdf", role: "other", label: "paper" }],
        [{ filename: "fulltext.md", role: "fulltext" }]
      );
      expect(overrides).toEqual({ "paper.pdf": { role: "fulltext" } });
    });

    it("should apply supplement with --yes when a fulltext PDF is recorded", async () => {
      mockSyncAttachments
        .mockResolvedValueOnce(
          dryRun(
            [{ filename: "mmc1.pdf", role: "other", label: "mmc1.pdf" }],
            [{ filename: "fulltext.pdf", role: "fulltext" }]
          )
        )
        .mockResolvedValueOnce(applied);

      await handleAttachSyncAction("Smith-2024", { yes: true }, {});

      expect(mockSyncAttachments.mock.calls[1][1]).toEqual(
        expect.objectContaining({
          roleOverrides: { "mmc1.pdf": { role: "supplement" } },
          renames: { "mmc1.pdf": "supplement-mmc1.pdf" },
        })
      );
    });

    it("should not count a missing fulltext that --fix removes", async () => {
      mockSyncAttachments
        .mockResolvedValueOnce(
          dryRun(
            [{ filename: "mmc1.pdf", role: "other", label: "mmc1.pdf" }],
            [{ filename: "fulltext.pdf", role: "fulltext" }],
            ["fulltext.pdf"]
          )
        )
        .mockResolvedValueOnce(applied);

      await handleAttachSyncAction("Smith-2024", { yes: true, fix: true }, {});

      expect(mockSyncAttachments.mock.calls[1][1]).toEqual(
        expect.objectContaining({ roleOverrides: { "mmc1.pdf": { role: "fulltext" } } })
      );
    });

    it("should show the suggestion in the dry-run preview", async () => {
      mockSyncAttachments.mockResolvedValueOnce(
        dryRun(
          [{ filename: "mmc1.pdf", role: "other", label: "mmc1.pdf" }],
          [{ filename: "fulltext.pdf", role: "fulltext" }]
        )
      );
      const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

      await handleAttachSyncAction("Smith-2024", {}, {});

      const output = write.mock.calls.map((c) => String(c[0])).join("");
      expect(output).toContain("role: supplement (suggested, inferred: other)");
      expect(output).toContain("rename: supplement-mmc1.pdf");
    });

    it("should ask about both files, offering no fulltext for a recorded format (TTY)", async () => {
      mockSyncAttachments
        .mockResolvedValueOnce(
          dryRun(
            [
              { filename: "mmc1.pdf", role: "other", label: "mmc1.pdf" },
              { filename: "fulltext-v2.pdf", role: "fulltext", label: "v2" },
            ],
            [{ filename: "fulltext.pdf", role: "fulltext" }]
          )
        )
        .mockResolvedValueOnce(applied);
      mockReadChoice.mockResolvedValueOnce("supplement").mockResolvedValueOnce("draft");
      // Two renames, then the confirmation
      mockReadConfirmation.mockResolvedValue(true);

      await syncNewFilesWithRolePrompt("Smith-2024", attachmentsDirectory, undefined, localContext);

      expect(mockReadChoice).toHaveBeenCalledTimes(2);
      for (const [, choices, defaultIndex] of mockReadChoice.mock.calls) {
        const values = (choices as { value: string }[]).map((c) => c.value);
        expect(values).not.toContain("fulltext");
        expect(values[defaultIndex as number]).toBe("supplement");
      }
      expect(mockReadChoice.mock.calls[1][0]).toContain("fulltext-v2.pdf");
      expect(mockSyncAttachments.mock.calls[1][1]).toEqual(
        expect.objectContaining({
          roleOverrides: {
            "mmc1.pdf": { role: "supplement" },
            "fulltext-v2.pdf": { role: "draft", label: "v2" },
          },
          renames: { "mmc1.pdf": "supplement-mmc1.pdf", "fulltext-v2.pdf": "draft-v2.pdf" },
        })
      );
    });

    it("should default to fulltext for a PDF when only a fulltext Markdown is recorded (TTY)", async () => {
      mockSyncAttachments
        .mockResolvedValueOnce(
          dryRun(
            [{ filename: "paper.pdf", role: "other", label: "paper" }],
            [{ filename: "fulltext.md", role: "fulltext" }]
          )
        )
        .mockResolvedValueOnce(applied);
      mockReadChoice.mockImplementation(async (_q, choices, index) => choices[index].value);
      mockReadConfirmation.mockResolvedValue(true);

      await syncNewFilesWithRolePrompt("Smith-2024", attachmentsDirectory, undefined, localContext);

      expect(mockSyncAttachments.mock.calls[1][1]).toEqual(
        expect.objectContaining({ roleOverrides: { "paper.pdf": { role: "fulltext" } } })
      );
    });

    it("should not say that a file named by the convention could not be classified (TTY)", async () => {
      mockSyncAttachments
        .mockResolvedValueOnce(
          dryRun(
            [
              { filename: "fulltext-v2.pdf", role: "fulltext", label: "v2" },
              { filename: "mmc1.pdf", role: "other", label: "mmc1" },
            ],
            [{ filename: "fulltext.pdf", role: "fulltext" }]
          )
        )
        .mockResolvedValueOnce(applied);
      mockReadChoice.mockResolvedValue("supplement");
      mockReadConfirmation.mockResolvedValue(true);
      const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

      await syncNewFilesWithRolePrompt("Smith-2024", attachmentsDirectory, undefined, localContext);

      const output = write.mock.calls.map((c) => String(c[0])).join("");
      const named = output.indexOf("fulltext-v2.pdf is named as fulltext");
      const unclassified = output.indexOf("could not be classified");
      expect(named).toBeGreaterThanOrEqual(0);
      // Said before the question about mmc1.pdf, after the one about fulltext-v2.pdf
      expect(unclassified).toBeGreaterThan(named);
      expect(mockReadChoice.mock.calls.map((c) => c[0])).toEqual([
        '\nRole for "fulltext-v2.pdf"?',
        '\nRole for "mmc1.pdf"?',
      ]);
    });

    it("should ask whether to remove a missing fulltext before the roles (TTY sync)", async () => {
      mockIsTTY.mockReturnValue(true);
      mockSyncAttachments
        .mockResolvedValueOnce(
          dryRun(
            [{ filename: "paper.pdf", role: "other", label: "paper" }],
            [{ filename: "fulltext.pdf", role: "fulltext" }],
            ["fulltext.pdf"]
          )
        )
        .mockResolvedValueOnce(applied);
      const asked: string[] = [];
      mockReadConfirmation.mockImplementation(async (question: string) => {
        asked.push(question);
        return true;
      });
      mockReadChoice.mockImplementation(async (question: string, choices, index) => {
        asked.push(question);
        return choices[index].value;
      });

      await handleAttachSyncAction("Smith-2024", {}, {});

      expect(asked[0]).toBe("Remove missing files from metadata?");
      expect(asked[1]).toContain("paper.pdf");
      const choices = (mockReadChoice.mock.calls[0][1] as { value: string }[]).map((c) => c.value);
      expect(choices).toContain("fulltext");
      expect(mockSyncAttachments.mock.calls[1][1]).toEqual(
        expect.objectContaining({
          yes: true,
          fix: true,
          roleOverrides: { "paper.pdf": { role: "fulltext" } },
        })
      );
    });

    it("should not offer fulltext when a missing fulltext is kept (TTY sync)", async () => {
      mockIsTTY.mockReturnValue(true);
      mockSyncAttachments
        .mockResolvedValueOnce(
          dryRun(
            [{ filename: "paper.pdf", role: "other", label: "paper" }],
            [{ filename: "fulltext.pdf", role: "fulltext" }],
            ["fulltext.pdf"]
          )
        )
        .mockResolvedValueOnce(applied);
      // Keep the missing entry, add the new file
      mockReadConfirmation.mockResolvedValueOnce(false).mockResolvedValue(true);
      mockReadChoice.mockImplementation(async (_q, choices, index) => choices[index].value);

      await handleAttachSyncAction("Smith-2024", {}, {});

      const choices = (mockReadChoice.mock.calls[0][1] as { value: string }[]).map((c) => c.value);
      expect(choices).not.toContain("fulltext");
      expect(mockSyncAttachments.mock.calls[1][1]).not.toHaveProperty("fix");
    });

    it("should change nothing and exit with 2 when a question is cancelled (TTY sync)", async () => {
      const { PromptCancelledError } =
        await vi.importActual<typeof import("../helpers.js")>("../helpers.js");
      mockIsTTY.mockReturnValue(true);
      mockSyncAttachments.mockResolvedValueOnce(
        dryRun([{ filename: "paper.pdf", role: "other", label: "paper" }], [])
      );
      // Ctrl+D at the question about the role
      mockReadChoice.mockRejectedValueOnce(new PromptCancelledError());
      const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

      await handleAttachSyncAction("Smith-2024", {}, {});

      expect(mockSyncAttachments).toHaveBeenCalledTimes(1);
      expect(write.mock.calls.map((c) => String(c[0])).join("")).toContain("Cancelled.\n");
      expect(mockSetExitCode).toHaveBeenCalledWith(2);
      expect(mockSetExitCode).not.toHaveBeenCalledWith(0);
    });

    it("should exit with 0 when the user answers no (TTY sync)", async () => {
      mockIsTTY.mockReturnValue(true);
      mockSyncAttachments.mockResolvedValueOnce(
        dryRun([{ filename: "notes.md", role: "notes" }], [])
      );
      mockReadConfirmation.mockResolvedValue(false);
      const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

      await handleAttachSyncAction("Smith-2024", {}, {});

      expect(write.mock.calls.map((c) => String(c[0])).join("")).toContain("No changes made.");
      expect(mockSetExitCode).toHaveBeenCalledWith(0);
    });

    it("should offer fulltext for the second PDF only if the first was not chosen (TTY)", async () => {
      mockSyncAttachments
        .mockResolvedValueOnce(
          dryRun(
            [
              { filename: "a.pdf", role: "other", label: "a.pdf" },
              { filename: "b.pdf", role: "other", label: "b.pdf" },
            ],
            []
          )
        )
        .mockResolvedValueOnce(applied);
      mockReadChoice.mockResolvedValueOnce("fulltext").mockResolvedValueOnce("supplement");
      mockReadConfirmation.mockResolvedValue(true);

      await syncNewFilesWithRolePrompt("Smith-2024", attachmentsDirectory, undefined, localContext);

      const values = (call: number) =>
        (mockReadChoice.mock.calls[call][1] as { value: string }[]).map((c) => c.value);
      expect(values(0)).toContain("fulltext");
      expect(values(1)).not.toContain("fulltext");
    });

    it("should not call --yes or --fix a dry run when they changed nothing (#180)", async () => {
      const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      mockSyncAttachments.mockResolvedValueOnce(
        dryRun([{ filename: "notes.md", role: "notes" }], [])
      );
      await handleAttachSyncAction("Smith-2024", { fix: true }, {});
      mockSyncAttachments
        .mockResolvedValueOnce(
          dryRun([], [{ filename: "gone.pdf", role: "supplement" }], ["gone.pdf"])
        )
        .mockResolvedValueOnce(
          dryRun([], [{ filename: "gone.pdf", role: "supplement" }], ["gone.pdf"])
        );
      await handleAttachSyncAction("Smith-2024", { yes: true }, {});

      const output = write.mock.calls.map((c) => String(c[0])).join("");
      expect(output).not.toContain("dry-run");
      expect(output).toContain("No changes made.\nRun with --yes to add new files");
      expect(output).toContain("No changes made.\nRun with --fix to remove missing files");
    });

    it("should not offer fulltext for a file that is not PDF or Markdown (TTY) (#180)", async () => {
      mockSyncAttachments
        .mockResolvedValueOnce(dryRun([{ filename: "memo.txt", role: "other", label: "memo" }], []))
        .mockResolvedValueOnce(applied);
      mockReadChoice.mockImplementation(async (_q, choices, index) => choices[index].value);
      mockReadConfirmation.mockResolvedValue(true);

      await syncNewFilesWithRolePrompt("Smith-2024", attachmentsDirectory, undefined, localContext);

      const values = (mockReadChoice.mock.calls[0][1] as { value: string }[]).map((c) => c.value);
      expect(values).not.toContain("fulltext");
      expect(mockSyncAttachments.mock.calls[1][1]).toEqual(
        expect.objectContaining({ roleOverrides: { "memo.txt": { role: "notes" } } })
      );
    });

    it("should rename with the extension in lower case, as attach add does (#180)", () => {
      const newFiles: InferredFile[] = [
        { filename: "README.MD", role: "other", label: "README" },
        { filename: "Paper.PDF", role: "other", label: "Paper" },
      ];
      const overrides = buildRoleOverridesFromSuggestions(newFiles, []);
      expect(generateRenameMap(newFiles, overrides)).toEqual({
        "README.MD": "notes-README.md",
        "Paper.PDF": "fulltext-Paper.pdf",
      });
    });

    it("should take FULLTEXT.pdf as the name of the convention (#180)", () => {
      const overrides = buildRoleOverridesFromSuggestions(
        [
          { filename: "fulltext-v2.pdf", role: "fulltext", label: "v2" },
          { filename: "FULLTEXT.pdf", role: "fulltext" },
        ],
        []
      );
      expect(overrides).toEqual({ "fulltext-v2.pdf": { role: "supplement", label: "v2" } });
    });

    it("should hint at --fix in the preview when files are missing (#180)", async () => {
      mockSyncAttachments.mockResolvedValueOnce(
        dryRun([], [{ filename: "gone.pdf", role: "supplement" }], ["gone.pdf"])
      );
      const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

      await handleAttachSyncAction("Smith-2024", {}, {});

      const output = write.mock.calls.map((c) => String(c[0])).join("");
      expect(output).toContain("To remove missing files: ref attach sync Smith-2024 --fix");
    });

    it("should print no flag hints in the questions of a terminal (#180)", async () => {
      mockIsTTY.mockReturnValue(true);
      mockSyncAttachments
        .mockResolvedValueOnce(
          dryRun(
            [{ filename: "notes.md", role: "notes" }],
            [{ filename: "gone.pdf", role: "supplement" }],
            ["gone.pdf"]
          )
        )
        .mockResolvedValueOnce({
          success: true,
          newFiles: [{ filename: "notes.md", role: "notes" }],
          missingFiles: ["gone.pdf"],
          applied: true,
          addedFiles: [],
          removedFiles: ["gone.pdf"],
        });
      // Remove the missing entry, do not add the new file
      mockReadConfirmation.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

      await handleAttachSyncAction("Smith-2024", {}, {});

      const output = write.mock.calls.map((c) => String(c[0])).join("");
      expect(output).toContain("Removed 1 missing file from metadata");
      expect(output).toContain("Changes applied.");
      expect(output).not.toContain("Run with");
    });

    it("should say No changes made. when every question is declined (attach open) (#180)", async () => {
      mockSyncAttachments.mockResolvedValueOnce(
        dryRun([{ filename: "notes.md", role: "notes" }], [])
      );
      mockReadConfirmation.mockResolvedValue(false);
      const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

      await syncNewFilesWithRolePrompt("Smith-2024", attachmentsDirectory, undefined, localContext);

      const output = write.mock.calls.map((c) => String(c[0])).join("");
      expect(output).toContain("No changes made.");
      expect(output).not.toContain("No changes applied.");
    });

    it("should suggest notes for .md and .txt files with unknown names (#179)", () => {
      const newFiles: InferredFile[] = [
        { filename: "fulltext.md", role: "fulltext" },
        { filename: "memo.txt", role: "other", label: "memo" },
        { filename: "readme.md", role: "other", label: "readme" },
      ];
      const overrides = buildRoleOverridesFromSuggestions(newFiles, []);
      expect(overrides).toEqual({
        "memo.txt": { role: "notes" },
        "readme.md": { role: "notes" },
      });
      expect(generateRenameMap(newFiles, overrides)).toEqual({
        "memo.txt": "notes-memo.txt",
        "readme.md": "notes-readme.md",
      });
    });

    it("should suggest notes, not fulltext, for an unknown .md beside a fulltext PDF (#179)", () => {
      const overrides = buildRoleOverridesFromSuggestions(
        [{ filename: "summary.md", role: "other", label: "summary" }],
        [{ filename: "fulltext.pdf", role: "fulltext" }]
      );
      expect(overrides).toEqual({ "summary.md": { role: "notes" } });
    });

    it("should default to notes for an unknown .md (TTY) (#179)", async () => {
      mockSyncAttachments
        .mockResolvedValueOnce(
          dryRun([{ filename: "readme.md", role: "other", label: "readme" }], [])
        )
        .mockResolvedValueOnce(applied);
      mockReadChoice.mockImplementation(async (_q, choices, index) => choices[index].value);
      mockReadConfirmation.mockResolvedValue(true);

      await syncNewFilesWithRolePrompt("Smith-2024", attachmentsDirectory, undefined, localContext);

      const values = (mockReadChoice.mock.calls[0][1] as { value: string }[]).map((c) => c.value);
      expect(values).toContain("fulltext");
      expect(mockSyncAttachments.mock.calls[1][1]).toEqual(
        expect.objectContaining({ roleOverrides: { "readme.md": { role: "notes" } } })
      );
    });

    it("should preview the role without the label inferred from the old name (TTY sync) (#180)", async () => {
      mockIsTTY.mockReturnValue(true);
      mockSyncAttachments
        .mockResolvedValueOnce(
          dryRun([{ filename: "paper.pdf", role: "other", label: "paper" }], [])
        )
        .mockResolvedValueOnce(applied);
      mockReadChoice.mockImplementation(async (_q, choices, index) => choices[index].value);
      // Decline the rename, then add
      mockReadConfirmation.mockResolvedValueOnce(false).mockResolvedValue(true);
      const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

      await handleAttachSyncAction("Smith-2024", {}, {});

      const output = write.mock.calls.map((c) => String(c[0])).join("");
      expect(output).toContain("paper.pdf → role: fulltext\n");
      expect(output).not.toContain('label: "paper"');
      expect(mockSyncAttachments.mock.calls[1][1]).toEqual(
        expect.objectContaining({ roleOverrides: { "paper.pdf": { role: "fulltext" } } })
      );
    });

    it("should preview the label that is recorded (attach open) (#180)", async () => {
      mockSyncAttachments
        .mockResolvedValueOnce(
          dryRun(
            [
              { filename: "paper.pdf", role: "other", label: "paper" },
              { filename: "fulltext-v2.pdf", role: "fulltext", label: "v2" },
              { filename: "slides-talk.pdf", role: "other", label: "slides-talk" },
            ],
            [{ filename: "fulltext.pdf", role: "fulltext" }]
          )
        )
        .mockResolvedValueOnce(applied);
      // paper.pdf: supplement; fulltext-v2.pdf: supplement (keeps "v2"); slides-talk.pdf: other
      mockReadChoice
        .mockResolvedValueOnce("supplement")
        .mockResolvedValueOnce("supplement")
        .mockResolvedValueOnce("other");
      mockReadConfirmation.mockResolvedValue(false);
      const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

      await syncNewFilesWithRolePrompt("Smith-2024", attachmentsDirectory, undefined, localContext);

      const output = write.mock.calls.map((c) => String(c[0])).join("");
      expect(output).toContain("paper.pdf → role: supplement\n");
      expect(output).toContain('fulltext-v2.pdf → role: supplement, label: "v2"\n');
      expect(output).toContain('slides-talk.pdf → role: other, label: "slides-talk"\n');
    });
  });

  describe("formatAttachSyncOutput after --yes (#169)", () => {
    it("should show the names and roles that were recorded", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [
          { filename: "mmc1.pdf", role: "other", label: "mmc1.pdf" },
          { filename: "supplement-data.csv", role: "supplement", label: "data" },
        ],
        missingFiles: [],
        applied: true,
        addedFiles: [
          { filename: "fulltext-mmc1.pdf", role: "fulltext", renamedFrom: "mmc1.pdf" },
          { filename: "supplement-data.csv", role: "supplement", label: "data" },
        ],
      };
      const output = formatAttachSyncOutput(result);
      expect(output).toContain("Added 2 files:");
      expect(output).toContain("  fulltext-mmc1.pdf (renamed from mmc1.pdf) → role: fulltext\n");
      expect(output).toContain('  supplement-data.csv → role: supplement, label: "data"');
      expect(output).not.toContain("role: other");
    });

    it("should not say that missing files were removed without --fix", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "notes.md", role: "notes" }],
        missingFiles: ["fulltext.pdf"],
        applied: true,
        addedFiles: [{ filename: "notes.md", role: "notes" }],
      };
      const output = formatAttachSyncOutput(result);
      expect(output).not.toContain("Removed");
      expect(output).toContain("Missing 1 file (in metadata but not on disk):\n  fulltext.pdf");
      expect(output).toContain("Run with --fix to remove missing files from metadata");
    });

    it("should list the files that --fix removed", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [],
        missingFiles: ["a.pdf", "b.pdf"],
        applied: true,
        addedFiles: [],
        // b.pdf was removed by another command meanwhile
        removedFiles: ["a.pdf"],
      };
      const output = formatAttachSyncOutput(result);
      expect(output).toContain("Removed 1 missing file from metadata:\n  a.pdf");
      expect(output).not.toContain("b.pdf");
    });

    it("should count only the files that were added", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [
          { filename: "a.pdf", role: "other", label: "a.pdf" },
          { filename: "b.pdf", role: "other", label: "b.pdf" },
        ],
        missingFiles: [],
        applied: true,
        addedFiles: [{ filename: "a.pdf", role: "supplement" }],
      };
      const output = formatAttachSyncOutput(result);
      expect(output).toContain("Added 1 file:");
      expect(output).not.toContain("b.pdf");
    });
  });

  describe("generateRenameMap", () => {
    it("should generate renames for files with overridden roles", () => {
      const newFiles: InferredFile[] = [{ filename: "mmc1.pdf", role: "other" }];
      const overrides: Record<string, { role: string; label?: string }> = {
        "mmc1.pdf": { role: "supplement" },
      };

      const renames = generateRenameMap(newFiles, overrides);

      expect(renames).toEqual({ "mmc1.pdf": "supplement-mmc1.pdf" });
    });

    it("should generate renames with label", () => {
      const newFiles: InferredFile[] = [{ filename: "data.csv", role: "other" }];
      const overrides: Record<string, { role: string; label?: string }> = {
        "data.csv": { role: "supplement", label: "raw-data" },
      };

      const renames = generateRenameMap(newFiles, overrides);

      expect(renames).toEqual({ "data.csv": "supplement-raw-data.csv" });
    });

    it("should not rename files that already match convention", () => {
      const newFiles: InferredFile[] = [{ filename: "fulltext.pdf", role: "fulltext" }];
      const overrides: Record<string, { role: string }> = {};

      const renames = generateRenameMap(newFiles, overrides);

      expect(renames).toEqual({});
    });

    it("should not rename files without overrides", () => {
      const newFiles: InferredFile[] = [{ filename: "notes.md", role: "notes" }];
      const overrides: Record<string, { role: string }> = {};

      const renames = generateRenameMap(newFiles, overrides);

      expect(renames).toEqual({});
    });

    it("should handle files without extension (no trailing dot)", () => {
      const newFiles: InferredFile[] = [{ filename: "Makefile", role: "other" }];
      const overrides: Record<string, { role: string; label?: string }> = {
        Makefile: { role: "supplement" },
      };

      const renames = generateRenameMap(newFiles, overrides);

      expect(renames).toEqual({ Makefile: "supplement-Makefile" });
    });

    it("should handle multiple files with some overridden", () => {
      const newFiles: InferredFile[] = [
        { filename: "mmc1.pdf", role: "other" },
        { filename: "supplement-data.csv", role: "supplement", label: "data" },
        { filename: "PIIS123.pdf", role: "other" },
      ];
      const overrides: Record<string, { role: string; label?: string }> = {
        "mmc1.pdf": { role: "supplement" },
        "PIIS123.pdf": { role: "fulltext" },
      };

      const renames = generateRenameMap(newFiles, overrides);

      expect(renames).toEqual({
        "mmc1.pdf": "supplement-mmc1.pdf",
        "PIIS123.pdf": "fulltext-PIIS123.pdf",
      });
    });
  });

  describe("formatSyncPreviewWithSuggestions", () => {
    it("should show suggestions for 'other' files in preview", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [
          { filename: "supplement-data.csv", role: "supplement", label: "data" },
          { filename: "mmc1.pdf", role: "other" },
        ],
        missingFiles: [],
        applied: false,
      };
      const suggestions: Record<string, { role: string }> = {
        "mmc1.pdf": { role: "supplement" },
      };
      const renames: Record<string, string> = {
        "mmc1.pdf": "supplement-mmc1.pdf",
      };

      const output = formatSyncPreviewWithSuggestions(result, suggestions, renames, "Smith-2024");

      expect(output).toContain("Sync preview for Smith-2024");
      expect(output).toContain("supplement-data.csv");
      expect(output).toContain('role: supplement, label: "data"');
      expect(output).toContain("mmc1.pdf");
      expect(output).toContain("role: supplement (suggested, inferred: other)");
      expect(output).toContain("rename: supplement-mmc1.pdf");
    });

    it("should show apply commands in preview", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "mmc1.pdf", role: "other" }],
        missingFiles: [],
        applied: false,
      };
      const suggestions: Record<string, { role: string }> = {
        "mmc1.pdf": { role: "fulltext" },
      };
      const renames: Record<string, string> = {
        "mmc1.pdf": "fulltext-mmc1.pdf",
      };

      const output = formatSyncPreviewWithSuggestions(result, suggestions, renames, "Smith-2024");

      expect(output).toContain("ref attach sync Smith-2024 --yes");
      expect(output).toContain("ref attach sync Smith-2024 --yes --no-rename");
    });

    it("should name a reference given by its uuid with --uuid in the apply commands", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "mmc1.pdf", role: "other" }],
        missingFiles: ["old.pdf"],
        applied: false,
      };
      const renames: Record<string, string> = { "mmc1.pdf": "fulltext-mmc1.pdf" };
      const uuid = "11111111-1111-4111-8111-111111111111";

      const output = formatSyncPreviewWithSuggestions(
        result,
        { "mmc1.pdf": { role: "fulltext" } },
        renames,
        uuid,
        true
      );

      expect(output).toContain(`Sync preview for ${uuid}:`);
      expect(output).toContain(`To apply: ref attach sync ${uuid} --uuid --yes`);
      expect(output).toContain(`ref attach sync ${uuid} --uuid --yes --no-rename`);
      expect(output).toContain(`ref attach sync ${uuid} --uuid --fix`);
    });

    it("should not show rename line when no renames", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "fulltext.pdf", role: "fulltext" }],
        missingFiles: [],
        applied: false,
      };

      const output = formatSyncPreviewWithSuggestions(result, {}, {}, "Smith-2024");

      expect(output).not.toContain("rename:");
      expect(output).not.toContain("--no-rename");
    });

    it("should handle missing files section", () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [],
        missingFiles: ["old-file.pdf"],
        applied: false,
      };

      const output = formatSyncPreviewWithSuggestions(result, {}, {}, "Smith-2024");

      expect(output).toContain("Missing 1 file");
      expect(output).toContain("old-file.pdf");
    });
  });

  describe("executeAttachSync with roleOverrides", () => {
    it("should pass roleOverrides to sync operation", async () => {
      const result: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "mmc1.pdf", role: "supplement" }],
        missingFiles: [],
        applied: true,
      };
      mockSyncAttachments.mockResolvedValue(result);

      const overrides = { "mmc1.pdf": { role: "supplement" } };
      const options: AttachSyncOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory,
        yes: true,
        roleOverrides: overrides,
      };

      await executeAttachSync(options, localContext);

      expect(mockSyncAttachments).toHaveBeenCalledWith(
        localContext.library,
        expect.objectContaining({ roleOverrides: overrides })
      );
    });
  });

  describe("handleAttachDetachAction", () => {
    it("sets its code as work after the save, which an interruption stops", async () => {
      mockLoadConfigWithOverrides.mockResolvedValue({
        attachments: { directory: attachmentsDirectory },
        library: "/library.json",
        backup: { directory: "/backups" },
      });
      mockCreateExecutionContext.mockResolvedValue(localContext);
      vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      mockDetachAttachment.mockResolvedValue({
        success: true,
        detached: ["fulltext.pdf"],
        deleted: [],
        directoryDeleted: false,
      });

      await handleAttachDetachAction("Smith-2024", "fulltext.pdf", { removeFiles: true }, {});

      expect(mockSetExitCodeAfterSave).toHaveBeenCalledWith(0);
      expect(mockSetExitCode).not.toHaveBeenCalled();
    });
  });

  describe("handleAttachSyncAction", () => {
    const mockConfig = {
      attachments: { directory: attachmentsDirectory },
    };

    beforeEach(() => {
      mockLoadConfigWithOverrides.mockResolvedValue(mockConfig);
      mockCreateExecutionContext.mockResolvedValue(localContext);
      mockIsTTY.mockReturnValue(false);
      vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    });

    it("should apply suggestions when --yes --fix is used", async () => {
      const dryRunResult: SyncAttachmentResult = {
        success: true,
        newFiles: [
          { filename: "mmc1.pdf", role: "other" },
          { filename: "fulltext.pdf", role: "fulltext" },
        ],
        missingFiles: ["old-file.pdf"],
        applied: false,
      };
      const applyResult: SyncAttachmentResult = {
        success: true,
        newFiles: [
          { filename: "mmc1.pdf", role: "supplement" },
          { filename: "fulltext.pdf", role: "fulltext" },
        ],
        missingFiles: ["old-file.pdf"],
        applied: true,
      };
      mockSyncAttachments.mockResolvedValueOnce(dryRunResult).mockResolvedValueOnce(applyResult);
      mockSuggestRoleFromContext.mockReturnValueOnce("supplement");

      await handleAttachSyncAction("Smith-2024", { yes: true, fix: true }, {});

      // First call: dry-run (no yes/fix)
      expect(mockSyncAttachments).toHaveBeenCalledTimes(2);
      expect(mockSyncAttachments.mock.calls[0][1]).toEqual(
        expect.objectContaining({
          identifier: "Smith-2024",
          attachmentsDirectory,
        })
      );
      expect(mockSyncAttachments.mock.calls[0][1]).not.toHaveProperty("yes");
      expect(mockSyncAttachments.mock.calls[0][1]).not.toHaveProperty("fix");

      // Second call: apply with yes, fix, and roleOverrides
      expect(mockSyncAttachments.mock.calls[1][1]).toEqual(
        expect.objectContaining({
          identifier: "Smith-2024",
          attachmentsDirectory,
          yes: true,
          fix: true,
          roleOverrides: { "mmc1.pdf": { role: "supplement" } },
        })
      );
    });

    it("should pass renames when --yes is used (auto rename)", async () => {
      const dryRunResult: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "mmc1.pdf", role: "other" }],
        missingFiles: [],
        applied: false,
      };
      const applyResult: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "supplement-mmc1.pdf", role: "supplement" }],
        missingFiles: [],
        applied: true,
      };
      mockSyncAttachments.mockResolvedValueOnce(dryRunResult).mockResolvedValueOnce(applyResult);
      mockSuggestRoleFromContext.mockReturnValueOnce("supplement");

      await handleAttachSyncAction("Smith-2024", { yes: true }, {});

      expect(mockSyncAttachments).toHaveBeenCalledTimes(2);
      // Second call should include renames
      expect(mockSyncAttachments.mock.calls[1][1]).toEqual(
        expect.objectContaining({
          yes: true,
          roleOverrides: { "mmc1.pdf": { role: "supplement" } },
          renames: { "mmc1.pdf": "supplement-mmc1.pdf" },
        })
      );
    });

    it("should NOT pass renames when --yes --no-rename is used", async () => {
      const dryRunResult: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "mmc1.pdf", role: "other" }],
        missingFiles: [],
        applied: false,
      };
      const applyResult: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "mmc1.pdf", role: "supplement" }],
        missingFiles: [],
        applied: true,
      };
      mockSyncAttachments.mockResolvedValueOnce(dryRunResult).mockResolvedValueOnce(applyResult);
      mockSuggestRoleFromContext.mockReturnValueOnce("supplement");

      await handleAttachSyncAction("Smith-2024", { yes: true, noRename: true }, {});

      expect(mockSyncAttachments).toHaveBeenCalledTimes(2);
      // Second call should NOT include renames
      expect(mockSyncAttachments.mock.calls[1][1]).not.toHaveProperty("renames");
      // But should still include roleOverrides
      expect(mockSyncAttachments.mock.calls[1][1]).toEqual(
        expect.objectContaining({
          yes: true,
          roleOverrides: { "mmc1.pdf": { role: "supplement" } },
        })
      );
    });

    it("should apply suggestions when --yes without --fix is used", async () => {
      const dryRunResult: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "mmc1.pdf", role: "other" }],
        missingFiles: [],
        applied: false,
      };
      const applyResult: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "mmc1.pdf", role: "supplement" }],
        missingFiles: [],
        applied: true,
      };
      mockSyncAttachments.mockResolvedValueOnce(dryRunResult).mockResolvedValueOnce(applyResult);
      mockSuggestRoleFromContext.mockReturnValueOnce("supplement");

      await handleAttachSyncAction("Smith-2024", { yes: true }, {});

      expect(mockSyncAttachments).toHaveBeenCalledTimes(2);
      // Second call: apply with yes but NOT fix
      expect(mockSyncAttachments.mock.calls[1][1]).toEqual(
        expect.objectContaining({
          yes: true,
          roleOverrides: { "mmc1.pdf": { role: "supplement" } },
        })
      );
      expect(mockSyncAttachments.mock.calls[1][1]).not.toHaveProperty("fix");
    });
  });

  describe("syncNewFilesWithRolePrompt", () => {
    beforeEach(() => {
      vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    });

    it("should prompt for unknown roles when files have role 'other'", async () => {
      // Dry-run returns files with "other" role
      const dryRunResult: SyncAttachmentResult = {
        success: true,
        newFiles: [
          { filename: "mmc1.pdf", role: "other" },
          { filename: "fulltext.pdf", role: "fulltext" },
        ],
        missingFiles: [],
        applied: false,
      };
      const applyResult: SyncAttachmentResult = {
        success: true,
        newFiles: [
          { filename: "mmc1.pdf", role: "supplement" },
          { filename: "fulltext.pdf", role: "fulltext" },
        ],
        missingFiles: [],
        applied: true,
      };
      mockSyncAttachments.mockResolvedValueOnce(dryRunResult).mockResolvedValueOnce(applyResult);
      mockSuggestRoleFromContext.mockReturnValueOnce("supplement");
      mockReadChoice.mockResolvedValueOnce("supplement");
      // readConfirmation calls: 1) rename prompt, 2) apply confirmation
      mockReadConfirmation.mockResolvedValueOnce(true).mockResolvedValueOnce(true);

      await syncNewFilesWithRolePrompt("Smith-2024", attachmentsDirectory, undefined, localContext);

      // Should call readChoice for the "other" file
      expect(mockReadChoice).toHaveBeenCalledOnce();
      expect(mockReadChoice.mock.calls[0][0]).toContain("mmc1.pdf");

      // Second sync call should include roleOverrides and renames
      expect(mockSyncAttachments).toHaveBeenCalledTimes(2);
      expect(mockSyncAttachments.mock.calls[1][1]).toEqual(
        expect.objectContaining({
          yes: true,
          roleOverrides: { "mmc1.pdf": { role: "supplement" } },
          renames: { "mmc1.pdf": "supplement-mmc1.pdf" },
        })
      );
    });

    it("should skip prompts when all files have known roles", async () => {
      const dryRunResult: SyncAttachmentResult = {
        success: true,
        newFiles: [
          { filename: "fulltext.pdf", role: "fulltext" },
          { filename: "supplement-data.csv", role: "supplement", label: "data" },
        ],
        missingFiles: [],
        applied: false,
      };
      const applyResult: SyncAttachmentResult = {
        success: true,
        newFiles: [
          { filename: "fulltext.pdf", role: "fulltext" },
          { filename: "supplement-data.csv", role: "supplement", label: "data" },
        ],
        missingFiles: [],
        applied: true,
      };
      mockSyncAttachments.mockResolvedValueOnce(dryRunResult).mockResolvedValueOnce(applyResult);
      mockReadConfirmation.mockResolvedValueOnce(true);

      await syncNewFilesWithRolePrompt("Smith-2024", attachmentsDirectory, undefined, localContext);

      // No role prompt needed
      expect(mockReadChoice).not.toHaveBeenCalled();

      // Apply should happen without roleOverrides
      expect(mockSyncAttachments).toHaveBeenCalledTimes(2);
      expect(mockSyncAttachments.mock.calls[1][1]).not.toHaveProperty("roleOverrides");
    });

    it("should not apply changes when user declines confirmation", async () => {
      const dryRunResult: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "fulltext.pdf", role: "fulltext" }],
        missingFiles: [],
        applied: false,
      };
      mockSyncAttachments.mockResolvedValueOnce(dryRunResult);
      mockReadConfirmation.mockResolvedValueOnce(false);

      await syncNewFilesWithRolePrompt("Smith-2024", attachmentsDirectory, undefined, localContext);

      // Only dry-run call, no apply call
      expect(mockSyncAttachments).toHaveBeenCalledTimes(1);
    });

    it("should handle no new files detected", async () => {
      const dryRunResult: SyncAttachmentResult = {
        success: true,
        newFiles: [],
        missingFiles: [],
        applied: false,
      };
      mockSyncAttachments.mockResolvedValueOnce(dryRunResult);

      await syncNewFilesWithRolePrompt("Smith-2024", attachmentsDirectory, undefined, localContext);

      expect(mockReadChoice).not.toHaveBeenCalled();
      expect(mockReadConfirmation).not.toHaveBeenCalled();
      // Only dry-run call
      expect(mockSyncAttachments).toHaveBeenCalledTimes(1);
    });

    it("should prompt for rename and pass renames when accepted (TTY)", async () => {
      const dryRunResult: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "mmc1.pdf", role: "other" }],
        missingFiles: [],
        applied: false,
      };
      const applyResult: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "supplement-mmc1.pdf", role: "supplement" }],
        missingFiles: [],
        applied: true,
      };
      mockSyncAttachments.mockResolvedValueOnce(dryRunResult).mockResolvedValueOnce(applyResult);
      mockSuggestRoleFromContext.mockReturnValueOnce("supplement");
      mockReadChoice.mockResolvedValueOnce("supplement");
      // First readConfirmation: rename prompt (accept rename)
      // Second readConfirmation: apply confirmation
      mockReadConfirmation.mockResolvedValueOnce(true).mockResolvedValueOnce(true);

      await syncNewFilesWithRolePrompt("Smith-2024", attachmentsDirectory, undefined, localContext);

      // Should have prompted for rename
      expect(mockReadConfirmation).toHaveBeenCalledTimes(2);

      // Second sync call should include renames
      expect(mockSyncAttachments).toHaveBeenCalledTimes(2);
      expect(mockSyncAttachments.mock.calls[1][1]).toEqual(
        expect.objectContaining({
          yes: true,
          roleOverrides: { "mmc1.pdf": { role: "supplement" } },
          renames: { "mmc1.pdf": "supplement-mmc1.pdf" },
        })
      );
    });

    it("should not pass renames when rename is declined (TTY)", async () => {
      const dryRunResult: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "mmc1.pdf", role: "other" }],
        missingFiles: [],
        applied: false,
      };
      const applyResult: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "mmc1.pdf", role: "supplement" }],
        missingFiles: [],
        applied: true,
      };
      mockSyncAttachments.mockResolvedValueOnce(dryRunResult).mockResolvedValueOnce(applyResult);
      mockSuggestRoleFromContext.mockReturnValueOnce("supplement");
      mockReadChoice.mockResolvedValueOnce("supplement");
      // First readConfirmation: rename prompt (decline rename)
      // Second readConfirmation: apply confirmation
      mockReadConfirmation.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

      await syncNewFilesWithRolePrompt("Smith-2024", attachmentsDirectory, undefined, localContext);

      // Second sync call should NOT include renames
      expect(mockSyncAttachments).toHaveBeenCalledTimes(2);
      expect(mockSyncAttachments.mock.calls[1][1]).not.toHaveProperty("renames");
    });

    it("should not prompt for rename when filename already matches convention", async () => {
      // fulltext.pdf already matches the convention for role=fulltext
      const dryRunResult: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "fulltext.pdf", role: "fulltext" }],
        missingFiles: [],
        applied: false,
      };
      const applyResult: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "fulltext.pdf", role: "fulltext" }],
        missingFiles: [],
        applied: true,
      };
      mockSyncAttachments.mockResolvedValueOnce(dryRunResult).mockResolvedValueOnce(applyResult);
      // Only one readConfirmation for the apply confirmation (no rename prompt)
      mockReadConfirmation.mockResolvedValueOnce(true);

      await syncNewFilesWithRolePrompt("Smith-2024", attachmentsDirectory, undefined, localContext);

      // Only 1 confirmation (for apply), no rename prompt
      expect(mockReadConfirmation).toHaveBeenCalledTimes(1);
      // No renames in sync call
      expect(mockSyncAttachments.mock.calls[1][1]).not.toHaveProperty("renames");
    });

    it("should not include 'other' selections in overrides", async () => {
      // User keeps file as "other"
      const dryRunResult: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "unknown.xyz", role: "other" }],
        missingFiles: [],
        applied: false,
      };
      const applyResult: SyncAttachmentResult = {
        success: true,
        newFiles: [{ filename: "unknown.xyz", role: "other" }],
        missingFiles: [],
        applied: true,
      };
      mockSyncAttachments.mockResolvedValueOnce(dryRunResult).mockResolvedValueOnce(applyResult);
      mockSuggestRoleFromContext.mockReturnValueOnce(null);
      mockReadChoice.mockResolvedValueOnce("other");
      mockReadConfirmation.mockResolvedValueOnce(true);

      await syncNewFilesWithRolePrompt("Smith-2024", attachmentsDirectory, undefined, localContext);

      // Apply should happen without roleOverrides since user kept "other"
      expect(mockSyncAttachments.mock.calls[1][1]).not.toHaveProperty("roleOverrides");
    });
  });
});
