import { setTimeout } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeTerminal } from "../../../test-fixtures/fake-terminal.js";
import { ENTER_GUARD } from "./select-prompt.js";
import { dropTypedAhead } from "./typed-ahead.js";

vi.hoisted(() => {
  process.env.CI = "false";
});

describe("dropTypedAhead", () => {
  const defaults = { ...ENTER_GUARD };
  let terminal: FakeTerminal;

  beforeEach(() => {
    terminal = new FakeTerminal();
    Object.assign(ENTER_GUARD, { afterQuestion: 100, afterIgnored: 200 });
  });

  afterEach(() => {
    terminal.restore();
    Object.assign(ENTER_GUARD, defaults);
  });

  it("drops what was typed, and gives the terminal back", async () => {
    terminal.press("enter");
    terminal.press("space");
    expect(await dropTypedAhead()).toEqual({ isInterrupted: false });
    expect(process.stdin.read()).toBeNull();
    expect(terminal.isUsable()).toBe(true);
    expect(process.stdin.listenerCount("data")).toBe(0);
  });

  it("goes on while a key is held", async () => {
    let isDone = false;
    const dropping = dropTypedAhead().finally(() => {
      isDone = true;
    });
    for (let i = 0; i < 10; i++) {
      await setTimeout(30);
      terminal.press("enter");
    }
    expect(isDone).toBe(false);
    await dropping;
    expect(process.stdin.read()).toBeNull();
  });

  it("tells of Ctrl+C at once", async () => {
    ENTER_GUARD.afterQuestion = 60_000;
    terminal.press("ctrlC");
    expect(await dropTypedAhead()).toEqual({ isInterrupted: true });
    expect(terminal.isUsable()).toBe(true);
  });

  it("does nothing without a terminal", async () => {
    Object.assign(process.stdin, { isTTY: false });
    terminal.press("enter");
    await dropTypedAhead();
    expect(String(process.stdin.read())).toBe("\r");
  });
});
