import type { CslItem } from "../../../core/csl-json/types.js";
import type { LibraryAccess } from "../../../core/library-interface.js";
import type { AttachmentCleanupOptions } from "../../attachments/cleanup.js";

/**
 * What `cleanUpAttachments()` needs to delete files safely (ADR-018, section 4): the references as
 * they are in the library file now, not as this process read them, and the lock again before the
 * files are set aside, if the library has not changed since.
 *
 * @param isLeftOut - References that are not counted as users of the folder
 */
export function checkingTheCurrentLibrary(
  library: LibraryAccess,
  isLeftOut: (item: CslItem) => boolean = () => false
): Pick<AttachmentCleanupOptions, "getOtherItems" | "underLockIfUnchanged"> {
  let checkedVersion: string | undefined;
  return {
    getOtherItems: async () => {
      const { items, version } = await library.write((draft) => ({
        items: draft.getAll(),
        version: draft.version,
      }));
      checkedVersion = version;
      return items.filter((item) => !isLeftOut(item));
    },
    underLockIfUnchanged: (setAside) =>
      library.write((draft) => draft.version === checkedVersion, {
        beforeSave: async (isUnchanged) => {
          if (isUnchanged) await setAside();
        },
      }),
  };
}
