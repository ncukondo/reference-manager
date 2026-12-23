/**
 * How much two lists of references have in common (ADR-019, section 1).
 */

export interface LibraryKeys {
  uuids: Set<string>;
  ids: Set<string>;
  count: number;
}

const identify = (item: unknown): { id?: unknown; uuid?: unknown } => {
  if (typeof item !== "object" || item === null) return {};
  const { id, custom } = item as { id?: unknown; custom?: { uuid?: unknown } };
  return { id, uuid: custom?.uuid };
};

export function getLibraryKeys(items: unknown[]): LibraryKeys {
  const identifiers = items.map(identify);
  const strings = (values: unknown[]) =>
    new Set(values.filter((value): value is string => typeof value === "string" && value !== ""));
  return {
    uuids: strings(identifiers.map(({ uuid }) => uuid)),
    ids: strings(identifiers.map(({ id }) => id)),
    count: items.length,
  };
}

/** Whether a reference is in the library: by uuid or by id, either is enough */
function isShared(item: unknown, keys: LibraryKeys): boolean {
  const { id, uuid } = identify(item);
  // Two computers can give one reference different uuids: each writes new ones for references
  // that had none in the file. So the id counts too
  if (typeof uuid === "string" && keys.uuids.has(uuid)) return true;
  return typeof id === "string" && keys.ids.has(id);
}

/** Below this many references in the smaller of the two, one shared reference makes a copy */
const SMALL_LIBRARY = 5;

/**
 * How a list of references compares with the library:
 *
 * - `isVersion`: it is a version of the library rather than another library kept beside it. At least
 *   half of the smaller of the two is shared; if the smaller has fewer than 5 references, one shared
 *   is enough. The smaller of the two, because a copy can have far more references than the library
 *   (the other computer imported many) or far fewer (it deleted many). A library made from some of this
 *   one's references passes too; such a file is ignored by name.
 * - `likeLibrary`: at least half of the library's references are in it, as with a copy of the whole
 *   library rather than a library made from part of it.
 */
export function compareWithLibrary(items: unknown[], keys: LibraryKeys) {
  const smaller = Math.min(items.length, keys.count);
  const shared = items.filter((item) => isShared(item, keys)).length;
  const required = smaller < SMALL_LIBRARY ? 1 : Math.ceil(smaller / 2);
  return {
    isVersion: smaller > 0 && shared >= required,
    likeLibrary: keys.count > 0 && shared >= Math.ceil(keys.count / 2),
  };
}
