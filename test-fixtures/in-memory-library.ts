import { createHash } from "node:crypto";
import type { CslItem } from "../src/core/csl-json/types.js";
import type {
  FileSteps,
  FindOptions,
  LibraryAccess,
  LibraryDraft,
} from "../src/core/library-interface.js";
import { ReferenceCollection } from "../src/core/reference-collection.js";

/** A valid uuid for a test, always the same for a name. Reading a library replaces invalid ones. */
export function uuidOf(name: string): string {
  const hex = createHash("sha256").update(name).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * A library without a file, for tests of operations. It changes references with the same code as
 * `Library`, and like there a change that fails leaves no trace.
 */
export class InMemoryLibrary implements LibraryAccess {
  private collection: ReferenceCollection;
  /** How many writes changed something, i.e. would have saved the file. */
  saves = 0;
  /** Makes the next writes fail when saving, after their change has run. */
  saveError: Error | undefined;

  constructor(items: CslItem[] = []) {
    this.collection = new ReferenceCollection(items);
  }

  /** The references now, as another process would read them. */
  get items(): CslItem[] {
    return this.collection.getAll();
  }

  /** Change the references as another process would, between two steps of an operation. */
  changeExternally(change: (draft: LibraryDraft) => void): void {
    const draft = this.collection.copy();
    change(draft);
    this.replace(draft);
  }

  private versions = 0;

  /** Content that is saved gets a new version, as a file gets a new hash. */
  private replace(draft: ReferenceCollection): void {
    draft.version = String(++this.versions);
    this.collection = draft;
  }

  /**
   * Change the references as another process would, right after the next `find()`: between the
   * moment an operation reads a reference and the moment it writes.
   */
  changeAfterFind(change: (draft: LibraryDraft) => void): void {
    this.afterFind.push(change);
  }

  private afterFind: ((draft: LibraryDraft) => void)[] = [];

  async find(identifier: string, options?: FindOptions): Promise<CslItem | undefined> {
    const found = this.collection.find(identifier, options);
    const change = this.afterFind.shift();
    if (change) this.changeExternally(change);
    return found;
  }

  async getAll(): Promise<CslItem[]> {
    return this.collection.getAll();
  }

  /** In the order of `Library.write()`, without the lock and without starting again. */
  async write<T>(change: (draft: LibraryDraft) => T, steps: FileSteps<T> = {}): Promise<T> {
    const draft = this.collection.copy();
    const result = change(draft);
    await steps.beforeSave?.(result);
    if (draft.isChanged()) {
      if (this.saveError) {
        await steps.undo?.().catch(() => {});
        throw this.saveError;
      }
      this.replace(draft);
      this.saves++;
    }
    await steps.afterSave?.(result);
    return result;
  }
}
