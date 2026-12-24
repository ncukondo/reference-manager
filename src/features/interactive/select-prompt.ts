/**
 * Asks one question on a screen of its own, for commands that ask several in a row (`--fix`).
 */

import { render, useApp, useInput } from "ink";
import { createElement, useRef } from "react";
import type React from "react";
import { restoreStdinAfterInk } from "./alternate-screen.js";
import { Select, type SelectOption } from "./components/index.js";

/** `cancelled` (Esc) is about this question only, `interrupted` (Ctrl-C) about all that follow, too */
export type SelectAnswer<T> =
  | { type: "selected"; value: T }
  | { type: "cancelled" }
  | { type: "interrupted" };

/**
 * Milliseconds in which Enter does not answer, so that a held key or a second press does not answer the
 * next question unread. Tests set them to 0.
 */
export const ENTER_GUARD = {
  /** After the question has appeared: about as long as a held key takes to start repeating */
  afterQuestion: 600,
  /** After an Enter that was ignored: longer than the pause between two repeats of a held key */
  afterIgnored: 150,
};

interface SelectPromptAppProps<T> {
  message: string;
  options: SelectOption<T>[];
  onAnswer: (answer: SelectAnswer<T>) => void;
}

/** `Select` only reports the choice; the screen has to be ended here, or Ink waits forever (#204) */
function SelectPromptApp<T>({
  message,
  options,
  onAnswer,
}: SelectPromptAppProps<T>): React.ReactElement {
  const { exit } = useApp();
  const ignoredUntil = useRef(performance.now() + ENTER_GUARD.afterQuestion);
  /** @returns Whether an Enter now does not answer. If so, the next one has to keep its distance */
  const ignoreEnter = (): boolean => {
    const now = performance.now();
    if (now >= ignoredUntil.current) return false;
    ignoredUntil.current = Math.max(ignoredUntil.current, now + ENTER_GUARD.afterIgnored);
    return true;
  };
  const select = (value: T): void => {
    if (!ignoreEnter()) answer({ type: "selected", value });
  };
  // Repeats of a held key that arrive together, as in a slow terminal, are no Enter for `Select`
  useInput((input) => {
    if (/[\r\n]/.test(input)) ignoreEnter();
  });
  const answer = (value: SelectAnswer<T>): void => {
    onAnswer(value);
    exit();
  };

  return createElement(Select<T>, {
    options,
    message,
    onSelect: select,
    onCancel: () => answer({ type: "cancelled" }),
  });
}

/**
 * Ask to choose one of the options. The question stays on the screen, above what is written next.
 *
 * @param signal - Ends the question as `interrupted`. Give it wherever SIGINT is handled: Ink takes only the key
 *   Ctrl-C, not a signal that comes from elsewhere, or that came while the process was busy before the question
 */
export async function runSelectPrompt<T>(
  message: string,
  options: SelectOption<T>[],
  signal?: AbortSignal
): Promise<SelectAnswer<T>> {
  if (signal?.aborted) return { type: "interrupted" };
  // Ink itself ends the screen on Ctrl-C, without an answer
  let answer: SelectAnswer<T> = { type: "interrupted" };
  const { waitUntilExit, unmount } = render(
    createElement(SelectPromptApp<T>, {
      message,
      options,
      onAnswer: (value) => {
        answer = value;
      },
    })
  );
  // After all listeners of the process signal: unmounting removes one of them, of Ink's `signal-exit`
  const end = () => process.nextTick(unmount);
  signal?.addEventListener("abort", end, { once: true });
  try {
    await waitUntilExit();
  } finally {
    signal?.removeEventListener("abort", end);
    restoreStdinAfterInk();
  }
  return answer;
}
