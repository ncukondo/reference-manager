import { isEqual, isPlainObject } from "../utils/object";
import { type AmbiguousMatch, AmbiguousReferenceError } from "./ambiguous-reference-error";
import { splitKeywords } from "./csl-json/keyword";
import type { CslItem } from "./csl-json/types";
import {
  CslValidationError,
  assertValidCslItem,
  assertValidNewItem,
  assertValidValues,
} from "./csl-json/validator";
import { resolveIdCollision } from "./identifier/id-collision";
import {
  type Ambiguity,
  type FindOptions,
  type FoundAgain,
  type IdentifierType,
  type LibraryDraft,
  MANAGED_CUSTOM_FIELDS,
  PROTECTED_CUSTOM_FIELDS,
  type ReferenceTarget,
  type RemoveOptions,
  type RemoveResult,
  type UpdateOptions,
  type UpdateResult,
} from "./library-interface.js";
import { Reference } from "./reference";

/** Fields an update may change but not remove. */
const REQUIRED_FIELDS = ["id", "type"] as const;

/**
 * Turn `null` into `undefined`, i.e. "remove this field".
 *
 * A `null` that is already stored is left alone. The schema lets unknown fields hold `null`, and
 * callers such as `check` send back values that they have read, so treating it as a removal
 * would drop another tool's data.
 */
function nullToRemoval(
  existing: Record<string, unknown>,
  updates: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(updates).map(([key, value]) => [
      key,
      value === null && existing[key] !== null ? undefined : value,
    ])
  );
}

/** The top-level fields that the updates give another value. */
function changedFields(existing: CslItem, updates: Partial<CslItem>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(updates).filter(
      ([key, value]) => !isEqual((existing as Record<string, unknown>)[key], value)
    )
  );
}

function withoutUndefined<T extends object>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined)) as T;
}

function refuseRemoval(itemId: string, field: string, hint = ""): never {
  const message = `Cannot remove "${field}" of [${itemId}]${hint}`;
  throw new CslValidationError(message, [{ id: itemId, field, message }]);
}

/**
 * Refuse to remove a field that cannot be removed.
 *
 * `null` comes from user input, so it is refused for fields that `update --set` refuses too.
 * Code that manages those fields (e.g. `deprecate --unset`, detaching the last attachment) removes
 * them with `undefined`. Required and protected fields are refused either way, instead of being
 * kept without a word.
 * @throws CslValidationError
 */
function checkRemovals(existingItem: CslItem, raw: Record<string, unknown>): void {
  for (const field of REQUIRED_FIELDS) {
    if (field in raw && raw[field] == null) {
      refuseRemoval(existingItem.id, field, ": it is required");
    }
  }
  if (raw.custom === null) {
    // It holds the uuid, attachments and superseded pointers
    refuseRemoval(existingItem.id, "custom", " as a whole. Set the fields inside it to null");
  }
  if (!isPlainObject(raw.custom)) return;

  for (const field of MANAGED_CUSTOM_FIELDS) {
    const removed = PROTECTED_CUSTOM_FIELDS.has(field)
      ? field in raw.custom && raw.custom[field] == null
      : raw.custom[field] === null;
    if (removed) {
      refuseRemoval(existingItem.id, `custom.${field}`, ": it is managed by reference-manager");
    }
  }
}

/**
 * Interpret `null` in updates as field removal, at the top level and directly under `custom`.
 * @throws CslValidationError if a field that cannot be removed is to be removed
 */
function resolveRemovals(existingItem: CslItem, updates: Partial<CslItem>): Partial<CslItem> {
  const raw = updates as Record<string, unknown>;
  checkRemovals(existingItem, raw);

  const resolved = nullToRemoval(existingItem, raw);
  const { keyword } = raw;
  if (
    typeof keyword === "string" ||
    (Array.isArray(keyword) && keyword.every((k) => typeof k === "string"))
  ) {
    // Either form, read as the library file is read; no keyword left removes the field. Any other
    // value is left for validation to report
    resolved.keyword = splitKeywords(keyword);
  }
  if (isPlainObject(raw.custom)) {
    const custom = nullToRemoval(existingItem.custom ?? {}, raw.custom);
    // Like keyword: no tag left means no field
    if (Array.isArray(custom.tags) && custom.tags.length === 0) custom.tags = undefined;
    resolved.custom = custom;
  }
  return resolved as Partial<CslItem>;
}

/**
 * The references of a library in memory. Everything is synchronous and touches no file, so that a
 * change can be made to a copy and dropped if it cannot be saved (`Library.write()`).
 *
 * Changing a reference replaces its item, so copies can share the items. Callers must not modify an
 * item they got from here.
 */
type ValueKind = "doi" | "pmid" | "isbn";

/** The key of a value in its index: DOIs are case-insensitive (`10.1038/ABC` = `10.1038/abc`) */
function indexKey(kind: ValueKind, value: string): string {
  return kind === "doi" ? value.toLowerCase() : value;
}

export class ReferenceCollection implements LibraryDraft {
  private references: Reference[] = [];
  private uuidIndex = new Map<string, Reference>();
  private idIndex = new Map<string, Reference>();
  private doiIndex = new Map<string, Reference>();
  private pmidIndex = new Map<string, Reference>();
  private isbnIndex = new Map<string, Reference>();
  /** DOIs, PMIDs and ISBNs (as `valueKey()`) that several references have had */
  private repeatedValues = new Set<string>();
  /**
   * Uuids that several references have had, as in a hand-edited or merged library. A reference read
   * earlier with one of them is not found again: which one it is would be a guess
   */
  private repeatedUuids: Set<string>;
  /** Ids that several references may have; see `locateById()` */
  private repeatedIds = new Set<string>();
  private changed = false;
  /** See `LibraryDraft.version`; given by whoever makes a draft with `copy()` */
  version = "";

  /**
   * @param generatedUuids - Uuids that are not in the file but were made up when it was read, each
   *   with the id of its reference. Reading the file again makes up others, see `resolve()`
   * @param repeatedUuids - Uuids that several references had in an earlier read
   */
  constructor(
    items: CslItem[],
    private readonly generatedUuids: ReadonlyMap<string, string> = new Map(),
    repeatedUuids: ReadonlySet<string> = new Set()
  ) {
    this.repeatedUuids = new Set(repeatedUuids);
    for (const item of items) {
      const ref = new Reference(item);
      this.references.push(ref);
      this.addToIndices(ref);
    }
  }

  /**
   * An independent copy, not changed yet.
   * @param version - Of the content that the copy starts from; see `LibraryDraft.version`
   */
  copy(version = this.version): ReferenceCollection {
    const copy = new ReferenceCollection([], this.generatedUuids);
    copy.version = version;
    copy.references = [...this.references];
    copy.uuidIndex = new Map(this.uuidIndex);
    copy.idIndex = new Map(this.idIndex);
    copy.doiIndex = new Map(this.doiIndex);
    copy.pmidIndex = new Map(this.pmidIndex);
    copy.isbnIndex = new Map(this.isbnIndex);
    copy.repeatedValues = new Set(this.repeatedValues);
    copy.repeatedUuids = new Set(this.repeatedUuids);
    copy.repeatedIds = new Set(this.repeatedIds);
    return copy;
  }

  /** Whether anything was added, updated or removed since this collection was created. */
  isChanged(): boolean {
    return this.changed;
  }

  /** Uuids that several references have, or have had in this or an earlier read. */
  getRepeatedUuids(): ReadonlySet<string> {
    return this.repeatedUuids;
  }

  /** Whether a reference has exactly this uuid. */
  hasUuid(uuid: string): boolean {
    return this.uuidIndex.has(uuid);
  }

  isGeneratedUuid(uuid: string): boolean {
    return this.generatedUuids.has(uuid);
  }

  getAll(): CslItem[] {
    return this.references.map((ref) => ref.getItem());
  }

  find(target: ReferenceTarget, options: FindOptions = {}): CslItem | undefined {
    return this.resolve(target, options.idType)?.getItem();
  }

  findAgain(item: CslItem): FoundAgain {
    const found = this.locate(item);
    if (found === "removed") return { problem: found };
    if (found === "ambiguous") return { problem: found, ambiguity: this.ambiguityOf(item) };
    return { item: found.getItem() };
  }

  private ambiguityOf(item: CslItem): Ambiguity {
    const uuid = item.custom?.uuid;
    const idsWith = (has: (ref: Reference) => boolean) =>
      this.references.filter(has).map((ref) => ref.getId());
    if (uuid && this.repeatedUuids.has(uuid)) {
      return { key: "uuid", value: uuid, ids: idsWith((ref) => ref.getUuid() === uuid) };
    }
    const id = (uuid && this.generatedUuids.get(uuid)) ?? item.id;
    return { key: "id", value: id, ids: idsWith((ref) => ref.getId() === id) };
  }

  /**
   * Add a reference, with a new id if it has none, and a new uuid if it has none or another
   * reference has its uuid.
   * @throws CslValidationError if the item does not match the schema
   */
  add(requested: CslItem): CslItem {
    // A uuid that another reference has would make the two impossible to tell apart, as after
    // `ref export`, a change and `ref add`. A new one is made up below. The attachments belong to
    // the uuid they were recorded with: a copy that kept them would share the folder of the
    // original, and deleting its files would delete those of the original
    const uuid = requested?.custom?.uuid;
    const item =
      requested?.custom && (!uuid || this.uuidIndex.has(uuid))
        ? { ...requested, custom: { ...requested.custom, uuid: undefined, attachments: undefined } }
        : requested;
    // Check now, to tell which item is invalid. The id may be absent here; it is generated below.
    assertValidNewItem(item);

    // Collecting the ids takes long in a large library, and only a new id needs them
    const ref = item.id?.trim()
      ? Reference.create(item)
      : Reference.create(item, { existingIds: new Set(this.references.map((r) => r.getId())) });
    this.references.push(ref);
    this.addToIndices(ref);
    this.changed = true;
    return ref.getItem();
  }

  /**
   * Update a reference.
   * @param updates - `null` or `undefined` removes a field, at the top level and directly under
   *   `custom`. Other fields under `custom` stay
   * @throws CslValidationError if the updated item would not match the schema
   */
  update(
    target: ReferenceTarget,
    updates: Partial<CslItem>,
    options: UpdateOptions = {}
  ): UpdateResult {
    const { idType, ...updateOptions } = options;
    if (typeof target !== "string" && this.locate(target) === "ambiguous") {
      return { updated: false, errorType: "ambiguous" };
    }
    const ref = this.resolve(target, idType);
    return ref ? this.updateReference(ref, updates, updateOptions) : { updated: false };
  }

  /**
   * Put a complete item in the place of the reference with its uuid, as it is: no field stays that it
   * does not have, and its timestamp is kept.
   * @throws CslValidationError if the item does not match the schema
   * @throws if the reference was removed, or several have its uuid
   */
  replace(item: CslItem): void {
    const ref = this.locate(item);
    if (typeof ref === "string") {
      throw new Error(`Cannot replace the reference ${item.id}: it is ${ref}`);
    }
    if (isEqual(ref.getItem(), item)) return;
    assertValidCslItem(item, { id: item.id, heading: "Cannot save an invalid reference" });
    const replaced = new Reference({
      ...item,
      custom: { ...item.custom, uuid: ref.getUuid() },
    });
    this.removeFromIndices(ref);
    this.references[this.references.indexOf(ref)] = replaced;
    this.addToIndices(replaced);
    this.changed = true;
  }

  remove(target: ReferenceTarget, options: RemoveOptions = {}): RemoveResult {
    const ref = this.resolve(target, options.idType);
    if (!ref) return { removed: false };
    const removedItem = ref.getItem();
    return { removed: this.removeReference(ref), removedItem };
  }

  /** @throws AmbiguousReferenceError if several references have the id or uuid */
  private resolve(target: ReferenceTarget, idType?: IdentifierType): Reference | undefined {
    if (typeof target !== "string") return this.resolveItem(target);
    switch (idType) {
      case "uuid":
        if (this.repeatedUuids.has(target)) {
          return this.onlyOne(target, "uuid", (ref) => ref.getUuid() === target);
        }
        return this.uuidIndex.get(target) ?? this.resolveGeneratedUuid(target);
      case "doi":
      case "pmid":
      case "isbn":
        return this.valueIndexes()[idType].index.get(indexKey(idType, target));
      default: // "id" or unknown
        return this.resolveId(target);
    }
  }

  /** @throws AmbiguousReferenceError if several references have the id */
  private resolveId(id: string): Reference | undefined {
    if (!this.repeatedIds.has(id)) return this.idIndex.get(id);
    return this.onlyOne(id, "id", (ref) => ref.getId() === id);
  }

  /**
   * The reference that has an identifier which several references have had: the indices have only
   * one of them, or none after one was removed.
   * @throws AmbiguousReferenceError if several have it now
   */
  private onlyOne(
    identifier: string,
    idType: "id" | "uuid",
    has: (ref: Reference) => boolean
  ): Reference | undefined {
    const matches = this.references.filter(has);
    if (matches.length < 2) return matches[0];
    throw new AmbiguousReferenceError(
      identifier,
      idType,
      matches.map((ref) => this.describeMatch(ref))
    );
  }

  private describeMatch(ref: Reference): AmbiguousMatch {
    const { id, title } = ref.getItem();
    const uuid = ref.getUuid();
    return {
      id,
      ...(typeof title === "string" && title && { title }),
      // A uuid that every read makes up again cannot choose the reference in another command
      ...(!this.generatedUuids.has(uuid) && { uuid }),
    };
  }

  /** Find a reference again that was read earlier, also if its id has changed meanwhile. */
  private resolveItem(item: CslItem): Reference | undefined {
    const found = this.locate(item);
    return typeof found === "string" ? undefined : found;
  }

  /**
   * Find a reference again by its uuid, or by its id if the file has no uuid for it. A uuid or id
   * that occurs twice is refused, as it would be a guess.
   */
  private locate(item: CslItem): Reference | "removed" | "ambiguous" {
    const uuid = item.custom?.uuid;
    if (!uuid) return this.locateById(item.id);
    if (this.repeatedUuids.has(uuid)) return "ambiguous";
    const ref = this.uuidIndex.get(uuid);
    if (ref) return ref;
    const id = this.generatedUuids.get(uuid);
    return id === undefined ? "removed" : this.locateById(id);
  }

  private locateById(id: string): Reference | "removed" | "ambiguous" {
    if (!this.repeatedIds.has(id)) return this.idIndex.get(id) ?? "removed";
    // The index has only one of them, or none after one was removed
    const [ref, ...others] = this.references.filter((other) => other.getId() === id);
    if (!ref) return "removed";
    return others.length === 0 ? ref : "ambiguous";
  }

  /**
   * The reference with this generated uuid, found by its id.
   * @throws AmbiguousReferenceError if several references have the id
   */
  private resolveGeneratedUuid(uuid: string): Reference | undefined {
    const id = this.generatedUuids.get(uuid);
    return id === undefined ? undefined : this.resolveId(id);
  }

  /**
   * Add reference to all indices
   */
  private addToIndices(ref: Reference): void {
    // UUID index
    if (this.uuidIndex.has(ref.getUuid())) this.repeatedUuids.add(ref.getUuid());
    this.uuidIndex.set(ref.getUuid(), ref);

    // ID index
    if (this.idIndex.has(ref.getId())) this.repeatedIds.add(ref.getId());
    this.idIndex.set(ref.getId(), ref);

    // DOI, PMID and ISBN indices
    for (const [kind, { index, valueOfRef }] of Object.entries(this.valueIndexes())) {
      const value = valueOfRef(ref);
      if (!value) continue;
      const key = indexKey(kind as ValueKind, value);
      if (index.has(key)) this.repeatedValues.add(`${kind}:${key}`);
      index.set(key, ref);
    }
  }

  /** The indices by DOI, PMID and ISBN, with the value of a reference for each. */
  private valueIndexes(): Record<
    ValueKind,
    { index: Map<string, Reference>; valueOfRef: (ref: Reference) => string | undefined }
  > {
    return {
      doi: { index: this.doiIndex, valueOfRef: (ref) => ref.getDoi() },
      pmid: { index: this.pmidIndex, valueOfRef: (ref) => ref.getPmid() },
      isbn: { index: this.isbnIndex, valueOfRef: (ref) => ref.getIsbn() },
    };
  }

  /**
   * Remove reference from all indices and array
   */
  private removeReference(ref: Reference): boolean {
    const index = this.references.indexOf(ref);
    if (index === -1) {
      return false;
    }
    this.references.splice(index, 1);
    this.removeFromIndices(ref);
    this.changed = true;
    return true;
  }

  /**
   * Update a reference with partial updates.
   * Preserves uuid and created_at, updates timestamp.
   */
  private updateReference(
    ref: Reference,
    requestedUpdates: Partial<CslItem>,
    options: UpdateOptions = {}
  ): UpdateResult {
    const index = this.references.indexOf(ref);
    if (index === -1) {
      return { updated: false };
    }

    const existingItem = ref.getItem();
    const currentId = ref.getId();
    const updates = resolveRemovals(existingItem, requestedUpdates);
    // Only what changes: a value already stored, maybe by another tool, is not refused again
    assertValidValues(changedFields(existingItem, updates), {
      id: currentId,
      heading: "Cannot update with an invalid value",
    });
    const { newId, idChanged, collision } = this.resolveNewId(
      updates.id ?? existingItem.id,
      currentId,
      options
    );

    if (collision) {
      return { updated: false, errorType: "id_collision" };
    }

    // Check for actual changes (excluding protected fields like uuid, created_at, timestamp)
    if (!this.hasChanges(existingItem, updates, newId)) {
      // No changes detected - return the item without updating timestamp
      // But if collision resolution occurred, report it so the user knows their requested ID was taken
      const result: UpdateResult = { updated: false, item: existingItem };
      if (idChanged) {
        result.idChanged = true;
        result.newId = newId;
      }
      return result;
    }

    const updatedItem = this.buildUpdatedItem(existingItem, updates, newId);
    // Before touching the indices
    assertValidCslItem(updatedItem, {
      id: currentId,
      heading: "Cannot update with an invalid value",
    });

    // Remove old reference from indices
    this.removeFromIndices(ref);

    // Create new reference and replace in array
    const newRef = new Reference(updatedItem);
    this.references[index] = newRef;
    this.addToIndices(newRef);
    this.changed = true;

    const result: UpdateResult = { updated: true, item: newRef.getItem(), oldItem: existingItem };
    if (idChanged) {
      result.idChanged = true;
      result.newId = newId;
    }
    return result;
  }

  /**
   * Resolve the new ID, handling collisions based on options.
   */
  private resolveNewId(
    requestedId: string,
    currentId: string,
    options: UpdateOptions
  ): { newId: string; idChanged: boolean; collision: boolean } {
    if (requestedId === currentId) {
      return { newId: requestedId, idChanged: false, collision: false };
    }

    const conflictingRef = this.idIndex.get(requestedId);
    if (!conflictingRef) {
      // ID changed without collision
      return { newId: requestedId, idChanged: true, collision: false };
    }

    const onIdCollision = options.onIdCollision ?? "fail";
    if (onIdCollision === "fail") {
      return { newId: requestedId, idChanged: false, collision: true };
    }

    // onIdCollision === "suffix": resolve by adding suffix
    const existingIds = new Set(this.references.map((r) => r.getId()));
    existingIds.delete(currentId);
    const resolvedId = resolveIdCollision(requestedId, existingIds);
    return { newId: resolvedId, idChanged: true, collision: false };
  }

  /**
   * Check if there are actual changes between existing item and updates.
   * Ignores protected fields (uuid, created_at, timestamp).
   */
  private hasChanges(existingItem: CslItem, updates: Partial<CslItem>, newId: string): boolean {
    if (newId !== existingItem.id) return true;

    for (const [key, value] of Object.entries(updates)) {
      if (key === "id") continue;
      if (key === "custom") {
        if (this.hasCustomFieldChanges(existingItem.custom, value as CslItem["custom"])) {
          return true;
        }
        continue;
      }
      if (!isEqual(existingItem[key as keyof CslItem], value)) return true;
    }
    return false;
  }

  /**
   * Check if custom fields have changes (excluding protected fields).
   */
  private hasCustomFieldChanges(existing: CslItem["custom"], updates: CslItem["custom"]): boolean {
    if (updates === undefined) return false;
    if (!isPlainObject(updates)) return true; // rejected by validation
    for (const [key, value] of Object.entries(updates)) {
      if (PROTECTED_CUSTOM_FIELDS.has(key)) continue;
      if (!isEqual(existing?.[key], value)) return true;
    }
    return false;
  }

  /**
   * Build the updated CslItem, preserving uuid and created_at. Removed fields lose their key.
   */
  private buildUpdatedItem(
    existingItem: CslItem,
    updates: Partial<CslItem>,
    newId: string
  ): CslItem {
    const updated = withoutUndefined({ ...existingItem, ...updates, id: newId });
    updated.type = updates.type ?? existingItem.type;

    if (updates.custom !== undefined && !isPlainObject(updates.custom)) {
      return updated; // keep the bad value as is, so that validation reports it
    }

    updated.custom = withoutUndefined({
      ...existingItem.custom,
      ...updates.custom,
      uuid: existingItem.custom?.uuid || "",
      created_at: existingItem.custom?.created_at || new Date().toISOString(),
      timestamp: new Date().toISOString(),
    });
    return updated;
  }

  /**
   * Remove a reference from all indices.
   */
  private removeFromIndices(ref: Reference): void {
    const uuid = ref.getUuid();
    this.dropFromIndex(this.uuidIndex, uuid, ref, () =>
      this.repeatedUuids.has(uuid)
        ? this.references.find((r) => r !== ref && r.getUuid() === uuid)
        : undefined
    );
    const id = ref.getId();
    this.dropFromIndex(this.idIndex, id, ref, () =>
      this.repeatedIds.has(id)
        ? this.references.find((r) => r !== ref && r.getId() === id)
        : undefined
    );

    for (const [kind, { index, valueOfRef }] of Object.entries(this.valueIndexes())) {
      const value = valueOfRef(ref);
      if (!value) continue;
      const key = indexKey(kind as ValueKind, value);
      this.dropFromIndex(index, key, ref, () =>
        this.repeatedValues.has(`${kind}:${key}`)
          ? this.references.find((r) => {
              const other = r === ref ? undefined : valueOfRef(r);
              return other !== undefined && indexKey(kind as ValueKind, other) === key;
            })
          : undefined
      );
    }
  }

  /**
   * Take a reference out of one index. A key that another reference also has stays, pointing to
   * that one, so that it is still found and still counts when a new id or uuid is checked
   */
  private dropFromIndex(
    index: Map<string, Reference>,
    key: string,
    ref: Reference,
    another: () => Reference | undefined = () => undefined
  ): void {
    if (index.get(key) !== ref) return;
    const remaining = another();
    if (remaining) index.set(key, remaining);
    else index.delete(key);
  }
}
