import type { CslItem } from "../../core/csl-json/types.js";

/**
 * Names exactly the reference that was selected on a screen: another one may have its id (#156).
 * Every reference in memory has a uuid, also if the library file has none for it; it chooses the
 * reference within the command. Look it up with `idType: "uuid"`.
 */
export function uuidOfSelected(item: CslItem): string {
  return item.custom?.uuid ?? "";
}

/** How a command names the references selected on a screen, in its lookups and its messages. */
export interface Selection {
  identifiers: string[];
  /** The identifiers are uuids: look them up with `idType: "uuid"` (`--uuid`) */
  byUuid: boolean;
}

/**
 * The ids of the selected references, as the user knows them, if no other reference has one of
 * them; otherwise the uuids of all of them, which tell them apart (#156).
 *
 * @param all - Every reference of the library, as on the screen
 */
export function identifiersOfSelected(selected: CslItem[], all: CslItem[]): Selection {
  const selectedIds = new Set(selected.map((item) => item.id));
  const counts = new Map<string, number>();
  for (const { id } of all) {
    if (selectedIds.has(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const byUuid = selected.some(({ id }) => (counts.get(id) ?? 0) !== 1);
  return {
    identifiers: selected.map((item) => (byUuid ? uuidOfSelected(item) : item.id)),
    byUuid,
  };
}
