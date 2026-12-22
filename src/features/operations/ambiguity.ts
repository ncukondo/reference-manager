import type { Ambiguity } from "../../core/library-interface.js";

/**
 * Tell the user why a reference cannot be changed, as it cannot be told apart from others, and how
 * to make it possible again.
 *
 * @param name - How the user knows the reference, such as its id
 */
export function describeAmbiguity(name: string, { key, value, ids }: Ambiguity): string {
  if (key === "id") {
    return `${ids.length} references have the id "${value}" and no uuid in the library file, so it is not certain which one is meant. Open the library file in a text editor and give one of them another id.`;
  }
  if (ids.length < 2) {
    return `Another reference had the same uuid as "${name}" when this command read the library, so it is not certain which one is meant. Run the command again.`;
  }
  const editFile =
    'open the library file in a text editor and delete the "uuid" line of one of them: it gets a new uuid.';
  // `ref remove` refuses an id that occurs twice
  if (new Set(ids).size < ids.length) {
    return `${ids.length} references with the id ${ids[0]} have the same uuid (${value}), so it is not certain which one is meant. To tell them apart, ${editFile}`;
  }
  return `References ${ids.join(", ")} have the same uuid (${value}), so it is not certain which one "${name}" is. Remove the copy that you do not need with \`ref remove <id>\`, or ${editFile}`;
}
