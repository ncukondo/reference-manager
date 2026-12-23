/**
 * Asks one question on a screen of its own, for commands that ask several in a row (`--fix`).
 */

import { render, useApp } from "ink";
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
  const select = (value: T): void => {
    const now = performance.now();
    if (now < ignoredUntil.current) {
      ignoredUntil.current = Math.max(ignoredUntil.current, now + ENTER_GUARD.afterIgnored);
      return;
    }
    answer({ type: "selected", value });
  };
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

/** Ask to choose one of the options. The question stays on the screen, above what is written next. */
export async function runSelectPrompt<T>(
  message: string,
  options: SelectOption<T>[]
): Promise<SelectAnswer<T>> {
  // Ink itself ends the screen on Ctrl-C, without an answer
  let answer: SelectAnswer<T> = { type: "interrupted" };
  const { waitUntilExit } = render(
    createElement(SelectPromptApp<T>, {
      message,
      options,
      onAnswer: (value) => {
        answer = value;
      },
    })
  );
  try {
    await waitUntilExit();
  } finally {
    restoreStdinAfterInk();
  }
  return answer;
}
