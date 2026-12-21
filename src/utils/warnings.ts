/**
 * Tell the user about a problem that does not stop the operation: written to stderr.
 */
export function reportWarning(message: string): void {
  process.stderr.write(`Warning: ${message}\n`);
}
