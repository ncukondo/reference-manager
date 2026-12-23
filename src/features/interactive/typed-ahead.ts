/**
 * Drops keys that were pressed before a question could be read, so that they do not answer it.
 */

import { ENTER_GUARD } from "./select-prompt.js";

const CTRL_C = "\x03";

/**
 * Drop what was typed until now, and until no key has been held or pressed again for a moment. Call it before
 * a question that is asked in the terminal's line mode, such as `askConfirmation()`, and after a `Select`.
 * Without a terminal nothing is dropped.
 *
 * @returns Whether Ctrl+C was among the keys: the terminal sends no signal for it meanwhile
 */
export async function dropTypedAhead(): Promise<{ isInterrupted: boolean }> {
  const { stdin } = process;
  if (!stdin.isTTY || stdin.readableEnded) return { isInterrupted: false };
  let isInterrupted = false;
  let end = performance.now() + ENTER_GUARD.afterQuestion;
  const drop = (keys: Buffer | string): void => {
    if (String(keys).includes(CTRL_C)) isInterrupted = true;
    end = Math.max(end, performance.now() + ENTER_GUARD.afterIgnored);
  };
  // Otherwise the terminal keeps the keys until Enter, and shows them
  stdin.setRawMode(true);
  stdin.on("data", drop);
  stdin.resume();
  try {
    while (!isInterrupted && performance.now() < end) {
      const wait = Math.min(50, Math.max(1, end - performance.now()));
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  } finally {
    stdin.off("data", drop);
    stdin.pause();
    stdin.setRawMode(false);
  }
  return { isInterrupted };
}
