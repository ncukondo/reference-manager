import { setTimeout } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeTerminal } from "../../../test-fixtures/fake-terminal.js";
import { ENTER_GUARD, runSelectPrompt } from "./select-prompt.js";

vi.hoisted(() => {
  process.env.CI = "false";
});

describe("runSelectPrompt", () => {
  const defaults = { ...ENTER_GUARD };
  let terminal: FakeTerminal;

  beforeEach(() => {
    terminal = new FakeTerminal();
  });

  afterEach(() => {
    terminal.restore();
    Object.assign(ENTER_GUARD, defaults);
  });

  const ask = async () => {
    const answer = runSelectPrompt("Question", [{ label: "Yes", value: "yes" }]);
    await terminal.waitFor((screen) => screen.includes("❯ Yes"), "the question");
    // The first Enter comes at once, as from a held key
    terminal.press("enter");
    return answer;
  };

  it("ignores Enter right after the question appeared, and takes it later", async () => {
    Object.assign(ENTER_GUARD, { afterQuestion: 1000, afterIgnored: 0 });
    let isAnswered = false;
    const answer = ask().finally(() => {
      isAnswered = true;
    });
    await setTimeout(1200);
    expect(isAnswered).toBe(false);
    terminal.press("enter");

    expect(await answer).toEqual({ type: "selected", value: "yes" });
  });

  it("goes on ignoring Enter while the key is held", async () => {
    Object.assign(ENTER_GUARD, { afterQuestion: 1000, afterIgnored: 60_000 });
    const answer = ask();
    await setTimeout(1200);
    terminal.press("enter");
    await setTimeout(50);
    terminal.press("escape");

    expect(await answer).toEqual({ type: "cancelled" });
  });

  it("goes on ignoring Enter while its repeats arrive together, as in a slow terminal", async () => {
    Object.assign(ENTER_GUARD, { afterQuestion: 300, afterIgnored: 400 });
    let isAnswered = false;
    const answer = ask().finally(() => {
      isAnswered = true;
    });
    for (let i = 0; i < 8; i++) {
      await setTimeout(100);
      process.stdin.push("\r\r");
    }
    await setTimeout(50);
    terminal.press("enter");
    await setTimeout(50);
    expect(isAnswered).toBe(false);
    terminal.press("escape");
    expect(await answer).toEqual({ type: "cancelled" });
  });
});
