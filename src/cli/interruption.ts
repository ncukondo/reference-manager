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
/** Of the work that is to be ended early, but saved */
let stopper: AbortController | undefined;
/** Set by an interruption of that work: resolves when the next signal ends the process */
let handlersRemoved: Promise<void> | undefined;

/**
 * One Ctrl+C can arrive twice: from the terminal, and from npm or npx, which pass it on. For this long
 * after the first, the next one does not end the process.
 */
const REPEATED_SIGNAL_MS = 200;

/** Aborted by the first interruption. Give it to everything that writes to the library. */
export const interruptionSignal: AbortSignal = controller.signal;

function interrupt(name: NodeJS.Signals): void {
  // Registered for these two only
  const signal = name as InterruptingSignal;
  if (stopper) {
    stopToSave(signal, stopper);
    return;
  }
  if (signal === "SIGINT" && isKeyboardIgnored) return;
  // The next one ends the process at once, wherever it is. The library stays complete also then.
  // After a question, Ink's `signal-exit` listens too. It ends the process already now if it finds no other
  // listener, so this one stays until all have been called. SIGTERM may end it
  if (signal === "SIGINT") process.nextTick(stopHandlingInterruptions);
  else stopHandlingInterruptions();
  if (isWorkDone) return;
  process.exitCode = EXIT_CODES[signal];
  controller.abort(new InterruptedError(signal));
}

function stopToSave(signal: InterruptingSignal, current: AbortController): void {
  if (current.signal.aborted) return;
  process.exitCode = EXIT_CODES[signal];
  handlersRemoved = new Promise((resolve) => {
    setTimeout(() => {
      stopHandlingInterruptions();
      resolve();
    }, REPEATED_SIGNAL_MS);
  });
  current.abort(new InterruptedError(signal));
}

/**
 * Before all other listeners, also when they are registered again while a screen of Ink is open: `interrupt`
 * removes itself on SIGTERM, and Ink's `signal-exit` ends the process only if it then finds no other listener.
 */
export function handleInterruptions(): void {
  process.prependListener("SIGINT", interrupt);
  process.prependListener("SIGTERM", interrupt);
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
 * Run long work whose results until then are worth saving, such as thousands of checks (#210). The
 * first interruption aborts `stop`, which `run` must look at, and leaves `interruptionSignal` alone, so
 * that `run` can still write to the library. The next one ends the process at once, as always.
 */
export async function savingOnInterruption<T>(run: (stop: AbortSignal) => Promise<T>): Promise<T> {
  const current = new AbortController();
  stopper = current;
  try {
    return await run(current.signal);
  } finally {
    await reportPendingSignals();
    stopper = undefined;
  }
}

/**
 * Within `savingOnInterruption()`: wait until the next signal ends the process, if there was one. Call
 * before what blocks the process, such as writing the library to a slow drive: no handler, nor the
 * timer that removes it, can run then, so that a second Ctrl+C would have no effect.
 */
export async function untilNextSignalEnds(): Promise<void> {
  await handlersRemoved;
}

/**
 * Handle interruptions again after a question of Ink, or a write of `write-file-atomic`, unless one has
 * arrived already. When any listener of a signal is removed, Bun (1.3.10) stops listening for the signal
 * although this one is still registered: Ctrl+C would end the process without a word.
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
