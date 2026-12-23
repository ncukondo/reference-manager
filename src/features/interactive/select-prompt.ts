/**
 * Asks one question on a screen of its own, for commands that ask several in a row (`--fix`).
 */

import { render, useApp } from "ink";
import { createElement } from "react";
import type React from "react";
import { restoreStdinAfterInk } from "./alternate-screen.js";
import { Select, type SelectOption } from "./components/index.js";

/** `cancelled` (Esc) is about this question only, `interrupted` (Ctrl-C) about all that follow, too */
export type SelectAnswer<T> =
  | { type: "selected"; value: T }
  | { type: "cancelled" }
  | { type: "interrupted" };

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
  const answer = (value: SelectAnswer<T>): void => {
    onAnswer(value);
    exit();
  };

  return createElement(Select<T>, {
    options,
    message,
    onSelect: (value: T) => answer({ type: "selected", value }),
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
