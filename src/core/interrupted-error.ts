/**
 * Why a command stops writing after Ctrl+C or SIGTERM: the reason of the signal that is given to
 * everything that writes to the library (ADR-018).
 */
export class InterruptedError extends Error {
  constructor(readonly signal: string) {
    super(`Interrupted by ${signal}. The change was not saved`);
    this.name = "InterruptedError";
  }
}
