/** One of the references that an ambiguous identifier names. */
export interface AmbiguousMatch {
  id: string;
  title?: string;
  /** Only if the library file has it: otherwise every read makes up another */
  uuid?: string;
}

const EDIT_FILE = "open the library file in a text editor";

/** How to choose one of several references with the same id, or to correct the file. */
function hintForId(matches: AmbiguousMatch[]): string {
  const uuids = matches.map((match) => match.uuid);
  const shared = uuids.some((uuid, i) => uuid !== undefined && uuids.indexOf(uuid) !== i);
  const [first, second] = uuids;
  if (!shared && first !== undefined && second !== undefined && !uuids.includes(undefined)) {
    return `Choose one by its uuid, as in \`--uuid ${first}\`. To tell them apart for good, give one of them another id: \`ref update --uuid ${second} --set id=<new-id>\`.`;
  }
  if (shared) {
    return `They also have the same uuid, so ${EDIT_FILE}: delete the entry that you do not need, or give one of them another id and delete its "uuid" line, so that it gets a new uuid.`;
  }
  return `Not all of them have a uuid in the library file to choose them by, so ${EDIT_FILE} and give one of them another id.`;
}

/** How to choose one of several references with the same uuid, or to correct the file. */
function hintForUuid(matches: AmbiguousMatch[]): string {
  const ids = matches.map((match) => match.id);
  const fix = `To give one of them a new uuid, ${EDIT_FILE} and delete its "uuid" line.`;
  if (new Set(ids).size === ids.length) {
    return `Choose one by its id instead: ${ids.join(", ")}. ${fix}`;
  }
  return `They also have the same id, so ${EDIT_FILE}: delete the entry that you do not need, or give one of them another id and delete its "uuid" line, so that it gets a new uuid.`;
}

/**
 * Whether a selection screen of this command can choose one of the references: it finds the chosen
 * one by its uuid, also by one that is not in the file, but not by one that another has too.
 */
export function canBeChosenOnScreen({ idType, matches }: AmbiguousReferenceError): boolean {
  const uuids = matches.flatMap(({ uuid }) => (uuid ? [uuid] : []));
  return idType === "id" && new Set(uuids).size === uuids.length;
}

/** Names the references, and tells how to choose one or correct the file. */
function describe(
  identifier: string,
  idType: "id" | "uuid",
  matches: AmbiguousMatch[]
): { names: string; hint: string } {
  const listed = matches
    .map(({ id, title, uuid }) => {
      if (idType === "uuid") return title ? `${id} ("${title}")` : id;
      const quoted = title ? `"${title}"` : "(no title)";
      return uuid ? `${quoted} (uuid ${uuid})` : quoted;
    })
    .join(", ");
  const hint = idType === "id" ? hintForId(matches) : hintForUuid(matches);
  return {
    names: `${matches.length} references have the ${idType} "${identifier}": ${listed}.`,
    hint,
  };
}

/**
 * Several references have the id or uuid that the user gave, as can happen in a hand-edited or
 * merged library, so it is not certain which one is meant. The message is for the user.
 */
export class AmbiguousReferenceError extends Error {
  override readonly name = "AmbiguousReferenceError";

  /**
   * Names the references and tells how to choose one or correct the file, without saying that
   * nothing was done: for a report on the library, as by `ref check`
   */
  readonly description: string;

  /** @param hint - What else the user can do, added to the message */
  constructor(
    readonly identifier: string,
    readonly idType: "id" | "uuid",
    readonly matches: AmbiguousMatch[],
    hint?: string
  ) {
    const { names, hint: howToChoose } = describe(identifier, idType, matches);
    const refused = "It is not certain which one is meant, so nothing was done.";
    super([names, refused, howToChoose, hint].filter(Boolean).join(" "));
    this.description = `${names} ${howToChoose}`;
  }
}
