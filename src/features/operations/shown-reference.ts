import type { CslItem } from "../../core/csl-json/types.js";
import type { FoundAgain, LibraryDraft } from "../../core/library-interface.js";

/**
 * Find the reference that a question was about, as it is now, before the answer changes or removes it.
 *
 * It is found by its uuid. If the library file had none for it, only its id is left, which another
 * process may have given to another reference meanwhile. So the reference with the id counts only if
 * its title, DOI and PMID are still those that were shown; otherwise the one shown counts as removed.
 */
export function findShownReference(draft: LibraryDraft, shown: CslItem): FoundAgain {
  const found = draft.findAgain(shown);
  if (!found.item || found.item.custom?.uuid === shown.custom?.uuid) return found;
  const { title, DOI, PMID } = found.item;
  const isSame = title === shown.title && DOI === shown.DOI && PMID === shown.PMID;
  return isSame ? found : { problem: "removed" };
}
