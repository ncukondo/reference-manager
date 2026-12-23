/**
 * Ends the command on Ctrl+C or SIGTERM before it changes the library.
 *
 * A handler replaces Node's default of ending the process, so whatever waits, or is about to write,
 * must look at this signal (ADR-018).
 */

import { InterruptedError } from "../core/interrupted-error.js";
import { ExitCode } from "./helpers.js";

const EXIT_CODES = { SIGINT: ExitCode.SIGINT, SIGTERM: ExitCode.SIGTERM } as const;
type InterruptingSignal = keyof typeof EXIT_CODES;

const controller = new AbortController();
let isKeyboardIgnored = false;
let isWorkDone = false;

/** Aborted by the first interruption. Give it to everything that writes to the library. */
export const interruptionSignal: AbortSignal = controller.signal;

function interrupt(signal: InterruptingSignal): void {
  if (signal === "SIGINT" && isKeyboardIgnored) return;
  // The next one ends the process at once, wherever it is. The library stays complete also then.
  // After a question, Ink's `signal-exit` listens too. It ends the process already now if it finds no other
  // listener, so this one stays until all have been called. SIGTERM may end it: a question would not notice it
  if (signal === "SIGINT") process.nextTick(stopHandlingInterruptions);
  else stopHandlingInterruptions();
  if (isWorkDone) return;
  process.exitCode = EXIT_CODES[signal];
  controller.abort(new InterruptedError(signal));
}

export function handleInterruptions(): void {
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
}

/** The change is saved and reported: an interruption changes no exit code now. A second one still ends the process */
export function ignoreInterruptions(): void {
  isWorkDone = true;
}

export function stopHandlingInterruptions(): void {
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
}

/**
 * Handle interruptions again after a question of Ink, unless one has arrived already. When any listener of a
 * signal is removed, Bun (1.3.10) stops listening for the signal although this one is still registered: Ctrl+C
 * would end the process without a word.
 */
export function renewInterruptionHandlers(): void {
  const listeners: unknown[] = process.listeners("SIGINT");
  if (!listeners.includes(interrupt)) return;
  stopHandlingInterruptions();
  handleInterruptions();
}

/** Give signals that arrived while the process was blocked the time to be reported. */
async function reportPendingSignals(): Promise<void> {
  // Two, as the first can come before the event loop polls again
  for (let i = 0; i < 2; i++) await new Promise((resolve) => setImmediate(resolve));
}

/**
 * Run an interactive program that has its own use for SIGINT. The terminal sends it to every process
 * in the foreground, so to us too: C-g in a terminal Emacs must not discard the edited text.
 */
export async function ignoringKeyboardInterruptions<T>(run: () => Promise<T>): Promise<T> {
  isKeyboardIgnored = true;
  try {
    return await run();
  } finally {
    await reportPendingSignals();
    isKeyboardIgnored = false;
  }
}
