import type { CslItem } from "../core/csl-json/types.js";
import { CslValidationError } from "../core/csl-json/validator.js";
import type {
  FindOptions,
  RemoveResult as ILibraryRemoveResult,
  LibraryDraft,
  RemoveOptions,
  UpdateOptions,
  UpdateResult,
} from "../core/library-interface.js";
import type {
  AddAttachmentOptions,
  AddAttachmentResult,
  AddReferencesResult,
  CheckOperationOptions,
  CheckOperationResult,
  CiteResult,
  DetachAttachmentOptions,
  DetachAttachmentResult,
  GetAttachmentOptions,
  GetAttachmentResult,
  ILibraryOperations,
  ImportOptions,
  ListAttachmentsOptions,
  ListAttachmentsResult,
  ListOptions,
  ListResult,
  OpenAttachmentOptions,
  OpenAttachmentResult,
  SearchOperationOptions,
  SearchResult,
  SyncAttachmentOptions,
  SyncAttachmentResult,
} from "../features/operations/index.js";
import { AmbiguousReferenceError, type RemoveResult } from "../features/operations/remove.js";
import type { UpdateOperationResult } from "../features/operations/update.js";
import { readWarningsHeader } from "../utils/warnings.js";

import type { IdentifierType } from "../core/library-interface.js";

/**
 * Options for cite method.
 */
export interface CiteOptions {
  identifiers: string[];
  idType?: IdentifierType;
  inText?: boolean;
  style?: string;
  cslFile?: string;
  locale?: string;
  format?: "text" | "html";
}

/**
 * List the fields that `updates` removes by setting them to `undefined`.
 * JSON has no `undefined`, and `null` would not do: the server treats it as user input and
 * refuses it for managed fields.
 */
function listRemovals(
  updates: Partial<CslItem>
): { fields: string[]; custom: string[] } | undefined {
  const undefinedKeys = (obj: object) =>
    Object.entries(obj).flatMap(([key, value]) => (value === undefined ? [key] : []));
  const fields = undefinedKeys(updates);
  const custom = undefinedKeys(updates.custom ?? {});
  return fields.length + custom.length > 0 ? { fields, custom } : undefined;
}

/**
 * Client for communicating with the reference-manager HTTP server.
 */
export class ServerClient implements ILibraryOperations {
  private shownWarnings = new Set<string>();

  /**
   * @param options.backupFlagsGiven - --no-backup or --backup-dir was given, which cannot change
   *   the settings of a running server. Warns when something is written.
   */
  constructor(
    private baseUrl: string,
    private options: { backupFlagsGiven?: boolean } = {}
  ) {}

  /** fetch() that shows the warnings of the server on stderr, each once per command. */
  private async request(url: string, init?: RequestInit): Promise<Response> {
    const response = await (init ? fetch(url, init) : fetch(url));
    for (const warning of readWarningsHeader(response.headers)) {
      this.warn(warning);
    }
    return response;
  }

  /** request() for operations that change the library. */
  private async requestWrite(url: string, init: RequestInit): Promise<Response> {
    if (this.options.backupFlagsGiven) {
      this.warn(
        "--no-backup and --backup-dir have no effect while a server is running for this library; its own backup settings apply. Run `ref server stop` first to use them."
      );
    }
    return this.request(url, init);
  }

  private warn(message: string): void {
    if (this.shownWarnings.has(message)) return;
    this.shownWarnings.add(message);
    process.stderr.write(`Warning: ${message}\n`);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // ILibrary Query methods
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Get all references from the server.
   * @returns Array of CSL items
   */
  async getAll(): Promise<CslItem[]> {
    const url = `${this.baseUrl}/api/references`;
    const response = await this.request(url);

    if (!response.ok) {
      throw new Error(await response.text());
    }

    return (await response.json()) as CslItem[];
  }

  /**
   * Find reference by citation ID or UUID.
   * @param identifier - Citation ID or UUID
   * @param options - Find options (idType to specify identifier type)
   * @returns CSL item or undefined if not found
   */
  async find(identifier: string, options: FindOptions = {}): Promise<CslItem | undefined> {
    const { idType = "id" } = options;
    const url =
      idType === "uuid"
        ? `${this.baseUrl}/api/references/uuid/${encodeURIComponent(identifier)}`
        : `${this.baseUrl}/api/references/id/${encodeURIComponent(identifier)}`;
    const response = await this.request(url);

    if (response.status === 404) {
      return undefined;
    }

    if (!response.ok) {
      throw new Error(await response.text());
    }

    return (await response.json()) as CslItem;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Write methods
  // ─────────────────────────────────────────────────────────────────────────

  /** Nothing uses this class any more, see ILibrary. A change cannot be sent to a server. */
  async write<T>(_change: (draft: LibraryDraft) => T): Promise<T> {
    throw new Error("Not supported through a server");
  }

  /**
   * Add new reference to the library.
   * @param item - CSL item to add
   * @returns The added CSL item (with generated ID and UUID)
   */
  async add(item: CslItem): Promise<CslItem> {
    const url = `${this.baseUrl}/api/references`;
    const response = await this.requestWrite(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(item),
    });

    if (response.status === 400) {
      const { error, details } = (await response.json()) as { error: string; details?: string };
      throw new CslValidationError(details ?? error, []);
    }
    if (!response.ok) {
      throw new Error(await response.text());
    }

    // Return the added item from server response
    return (await response.json()) as CslItem;
  }

  /**
   * Update reference by citation ID or UUID.
   * @param identifier - Citation ID or UUID
   * @param updates - Partial CSL item with fields to update
   * @param options - Update options (idType to specify identifier type, onIdCollision for collision handling)
   * @returns Update result with updated item, success status, and any ID changes
   */
  async update(
    identifier: string,
    updates: Partial<CslItem>,
    options?: UpdateOptions
  ): Promise<UpdateResult> {
    const { idType = "id", onIdCollision } = options ?? {};
    const url =
      idType === "uuid"
        ? `${this.baseUrl}/api/references/uuid/${encodeURIComponent(identifier)}`
        : `${this.baseUrl}/api/references/id/${encodeURIComponent(identifier)}`;

    const response = await this.requestWrite(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ updates, onIdCollision, remove: listRemovals(updates) }),
    });

    if (response.status === 400) {
      const { error } = (await response.json()) as { error: string };
      throw new CslValidationError(error, []);
    }
    if (!response.ok && response.status !== 404 && response.status !== 409) {
      throw new Error(await response.text());
    }

    const result = (await response.json()) as UpdateOperationResult;
    // Return UpdateResult with item if available
    const updateResult: UpdateResult = { updated: result.updated };
    if (result.item !== undefined) updateResult.item = result.item;
    if (result.errorType !== undefined) updateResult.errorType = result.errorType;
    if (result.idChanged !== undefined) updateResult.idChanged = result.idChanged;
    if (result.newId !== undefined) updateResult.newId = result.newId;
    return updateResult;
  }

  /**
   * Remove a reference by citation ID or UUID.
   * @param identifier - The citation ID or UUID of the reference to remove
   * @param options - Remove options (idType to specify identifier type)
   * @returns Remove result with removed status and removedItem
   * @throws AmbiguousReferenceError if the server finds several references
   */
  async remove(identifier: string, options: RemoveOptions = {}): Promise<ILibraryRemoveResult> {
    const { idType = "id" } = options;
    const url =
      idType === "uuid"
        ? `${this.baseUrl}/api/references/uuid/${encodeURIComponent(identifier)}`
        : `${this.baseUrl}/api/references/id/${encodeURIComponent(identifier)}`;
    const response = await this.requestWrite(url, {
      method: "DELETE",
    });

    if (response.status === 409) {
      const { error } = (await response.json()) as { error: string };
      throw new AmbiguousReferenceError(error);
    }
    if (!response.ok && response.status !== 404) {
      throw new Error(await response.text());
    }

    const result = (await response.json()) as RemoveResult;
    const removeResult: ILibraryRemoveResult = { removed: result.removed };
    if (result.removedItem !== undefined) {
      removeResult.removedItem = result.removedItem;
    }
    return removeResult;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // ILibrary Persistence
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Save is a no-op for ServerClient (HTTP requests are already persisted).
   */
  async save(): Promise<void> {
    // No-op: HTTP requests are immediately persisted by the server
  }

  // ─────────────────────────────────────────────────────────────────────────
  // High-level methods (not part of ILibrary)
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Import references from various input formats.
   * @param inputs - Array of inputs (file paths, PMIDs, DOIs)
   * @param options - Options for import operation
   * @returns Result containing added, failed, and skipped items
   */
  async import(inputs: string[], options?: ImportOptions): Promise<AddReferencesResult> {
    const url = `${this.baseUrl}/api/add`;
    const response = await this.requestWrite(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ inputs, options }),
    });

    if (!response.ok) {
      throw new Error(await response.text());
    }

    return (await response.json()) as AddReferencesResult;
  }

  async check(options: CheckOperationOptions): Promise<CheckOperationResult> {
    const url = `${this.baseUrl}/api/check`;
    const init = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options),
    };
    const response = await (options.save === false
      ? this.request(url, init)
      : this.requestWrite(url, init));

    if (!response.ok) {
      throw new Error(await response.text());
    }

    return (await response.json()) as CheckOperationResult;
  }

  /**
   * Generate citations for references.
   * @param options - Cite options including identifiers and formatting
   * @returns Cite result with per-identifier results
   */
  async cite(options: CiteOptions): Promise<CiteResult> {
    const url = `${this.baseUrl}/api/cite`;
    const response = await this.request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options),
    });

    if (!response.ok) {
      throw new Error(await response.text());
    }

    return (await response.json()) as CiteResult;
  }

  /**
   * List all references.
   * @param options - Pagination and sorting options
   * @returns List result with raw CslItem[]
   */
  async list(options?: ListOptions): Promise<ListResult> {
    const url = `${this.baseUrl}/api/list`;
    const response = await this.request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options ?? {}),
    });

    if (!response.ok) {
      throw new Error(await response.text());
    }

    return (await response.json()) as ListResult;
  }

  /**
   * Search references with query.
   * @param options - Search options including query and pagination
   * @returns Search result with raw CslItem[]
   */
  async search(options: SearchOperationOptions): Promise<SearchResult> {
    const url = `${this.baseUrl}/api/search`;
    const response = await this.request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options),
    });

    if (!response.ok) {
      throw new Error(await response.text());
    }

    return (await response.json()) as SearchResult;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Attachment operations
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Add attachment to a reference.
   * @param options - Add attachment options
   * @returns Result of the add operation
   */
  async attachAdd(options: AddAttachmentOptions): Promise<AddAttachmentResult> {
    const url = `${this.baseUrl}/api/attachments/add`;
    const response = await this.requestWrite(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options),
    });

    if (!response.ok) {
      throw new Error(await response.text());
    }

    return (await response.json()) as AddAttachmentResult;
  }

  /**
   * List attachments for a reference.
   * @param options - List attachments options
   * @returns List of attachments
   */
  async attachList(options: ListAttachmentsOptions): Promise<ListAttachmentsResult> {
    const url = `${this.baseUrl}/api/attachments/list`;
    const response = await this.request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options),
    });

    if (!response.ok) {
      throw new Error(await response.text());
    }

    return (await response.json()) as ListAttachmentsResult;
  }

  /**
   * Get attachment file path or content.
   * @param options - Get attachment options
   * @returns Attachment file path or content
   */
  async attachGet(options: GetAttachmentOptions): Promise<GetAttachmentResult> {
    const url = `${this.baseUrl}/api/attachments/get`;
    const response = await this.request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options),
    });

    if (!response.ok) {
      throw new Error(await response.text());
    }

    return (await response.json()) as GetAttachmentResult;
  }

  /**
   * Detach attachment from a reference.
   * @param options - Detach attachment options
   * @returns Result of the detach operation
   */
  async attachDetach(options: DetachAttachmentOptions): Promise<DetachAttachmentResult> {
    const url = `${this.baseUrl}/api/attachments/detach`;
    const response = await this.requestWrite(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options),
    });

    if (!response.ok) {
      throw new Error(await response.text());
    }

    return (await response.json()) as DetachAttachmentResult;
  }

  /**
   * Sync attachments with files on disk.
   * @param options - Sync attachment options
   * @returns Sync result
   */
  async attachSync(options: SyncAttachmentOptions): Promise<SyncAttachmentResult> {
    const url = `${this.baseUrl}/api/attachments/sync`;
    const response = await this.requestWrite(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options),
    });

    if (!response.ok) {
      throw new Error(await response.text());
    }

    return (await response.json()) as SyncAttachmentResult;
  }

  /**
   * Open attachment directory or file.
   * @param options - Open attachment options
   * @returns Result of the open operation
   */
  async attachOpen(options: OpenAttachmentOptions): Promise<OpenAttachmentResult> {
    const url = `${this.baseUrl}/api/attachments/open`;
    const response = await this.requestWrite(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options),
    });

    if (!response.ok) {
      throw new Error(await response.text());
    }

    return (await response.json()) as OpenAttachmentResult;
  }
}
