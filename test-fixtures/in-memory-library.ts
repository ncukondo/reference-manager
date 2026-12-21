import { createHash } from "node:crypto";
import type { CslItem } from "../src/core/csl-json/types.js";
import type { FindOptions, LibraryAccess, LibraryDraft } from "../src/core/library-interface.js";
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

  async write<T>(change: (draft: LibraryDraft) => T): Promise<T> {
    const draft = this.collection.copy();
    const result = change(draft);
    if (!draft.isChanged()) return result;
    if (this.saveError) throw this.saveError;
    this.collection = draft;
    this.saves++;
    return result;
  }
}
