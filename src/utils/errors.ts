/**
 * Kinds of errors that commands report with their own exit code. Look at the class, not at words in
 * the message: it can name a path, which can contain any words.
 */

/** The user has given something that does not exist or is missing. */
export class UserInputError extends Error {
  override name = "UserInputError";
}

/** The input is not JSON. */
export class InputParseError extends Error {
  override name = "InputParseError";
}
