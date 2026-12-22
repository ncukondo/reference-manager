import type { CslItem } from "../../core/csl-json/types.js";

/**
 * Names exactly the reference that was selected on a screen: another one may have its id (#156).
 * Every reference in memory has a uuid, also if the library file has none for it; it chooses the
 * reference within the command. Look it up with `idType: "uuid"`.
 */
export function uuidOfSelected(item: CslItem): string {
  return item.custom?.uuid ?? "";
}
