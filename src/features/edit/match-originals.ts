import type { CslItem } from "../../core/csl-json/types.js";

const UNCLEAR = "unclear";

const haveSameIdentity = (a: CslItem, b: CslItem) =>
  a.id === b.id && a.custom?.uuid === b.custom?.uuid;

/**
 * Tell which of the opened references an item of the edited text belongs to.
 *
 * The uuid decides, also if the user has changed the id. In a hand-edited or merged library,
 * several references can have one uuid. Then the id decides, or that only one is left which the
 * text does not name any more.
 *
 * @param edited - Item of the text, with the uuid as `_extractedUuid`
 * @param allEdited - All items of the text
 * @param opened - The references that the editor showed. One that was opened twice is there twice
 * @returns undefined if there is none, "unclear" if it could be one of several
 */
export function matchOriginal(
  edited: Record<string, unknown>,
  allEdited: Record<string, unknown>[],
  opened: CslItem[]
): CslItem | typeof UNCLEAR | undefined {
  const { _extractedUuid: uuid, id } = edited;
  const withUuid = uuid ? opened.filter((item) => item.custom?.uuid === uuid) : [];
  const shown = withUuid.length > 0 ? withUuid : opened.filter((item) => item.id === id);
  const candidates = shown.filter(
    (item, i) => shown.findIndex((other) => haveSameIdentity(item, other)) === i
  );
  if (candidates.length <= 1) return candidates[0];

  const siblings = allEdited.filter((item) => item._extractedUuid === uuid);
  const [named, ...others] = candidates.filter((item) => item.id === id);
  if (named) {
    const count = (items: { id?: unknown }[]) => items.filter((item) => item.id === id).length;
    // More than were shown: the user has given this id to another one, too
    return others.length > 0 || count(siblings) > count(shown) ? UNCLEAR : named;
  }

  const unnamed = candidates.filter((item) => !siblings.some((sibling) => sibling.id === item.id));
  const renamed = siblings.filter((sibling) => !candidates.some((item) => item.id === sibling.id));
  return unnamed.length === 1 && renamed.length === 1 ? unnamed[0] : UNCLEAR;
}
