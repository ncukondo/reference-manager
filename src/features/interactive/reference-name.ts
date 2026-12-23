import type { CslItem } from "../../core/csl-json/types.js";
import { toPrintableLine } from "../../utils/printable.js";

const MAX_TITLE_LENGTH = 60;

function shortTitle({ title }: CslItem): string {
  const characters = [...toPrintableLine(title ?? "(no title)")];
  if (characters.length <= MAX_TITLE_LENGTH) return characters.join("");
  return `${characters.slice(0, MAX_TITLE_LENGTH - 1).join("")}…`;
}

/**
 * The id of a reference; with its title if another one of the list has the same id, and with its uuid
 * if that one has the same title, too.
 */
export function referenceName(item: CslItem, list: readonly CslItem[]): string {
  const twins = list.filter((other) => other !== item && other.id === item.id);
  if (twins.length === 0) return item.id;
  const title = shortTitle(item);
  const name = `${item.id} "${title}"`;
  const uuid = item.custom?.uuid;
  return uuid && twins.some((twin) => shortTitle(twin) === title) ? `${name} (${uuid})` : name;
}
