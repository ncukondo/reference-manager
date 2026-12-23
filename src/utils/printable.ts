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
