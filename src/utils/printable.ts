/**
 * A text of a service or a file as one line of the output: a tab or line break becomes a space, other
 * control characters are left out.
 */
export function toPrintableLine(text: string): string {
  return text.replace(/[\t\n\r]/g, " ").replace(/\p{Cc}/gu, "");
}

/** As `toPrintableLine`, for a text of several lines, which stay */
export function toPrintable(text: string): string {
  return text.split("\n").map(toPrintableLine).join("\n");
}

/** With a full stop, so that another sentence can follow: the messages of the system have none */
export const asSentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** Characters that are not visible on their own */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;
/** Choose the form of the character before them, as in many emoji */
const VARIATION_SELECTOR = /^\p{Variation_Selector}$/u;

const codePointOf = (character: string) => character.codePointAt(0) ?? 0;

/** The characters by their numbers, such as `<U+00E9>` */
export function toCodePoints(text: string): string {
  return Array.from(
    text,
    (character) => `<U+${codePointOf(character).toString(16).toUpperCase().padStart(4, "0")}>`
  ).join("");
}

/**
 * A text of a file as one line of the output, for what the user decides by: characters that are not visible
 * are given by number.
 */
export function toVisibleLine(text: string): string {
  return text.replace(UNSEEN, (character) =>
    VARIATION_SELECTOR.test(character) ? character : toCodePoints(character)
  );
}

/** As `toVisibleLine`, for a text of several lines, which stay */
export function toVisible(text: string): string {
  return text.split("\n").map(toVisibleLine).join("\n");
}

/** The same JSON, with characters that are not visible as `\uXXXX` */
export function toVisibleJson(json: string): string {
  return json.replace(UNSEEN, (character) =>
    character === "\n" || VARIATION_SELECTOR.test(character)
      ? character
      : character
          .split("")
          .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
          .join("")
  );
}
