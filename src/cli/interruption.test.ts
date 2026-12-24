import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExitCode, exitWithError, setExitCode, setExitCodeAfterSave } from "./helpers.js";

describe("interruption", () => {
  let interruption: typeof import("./interruption.js");
  const savedExitCode = process.exitCode;
  const signals = ["SIGINT", "SIGTERM"] as const;
  const countListeners = () => signals.map((signal) => process.listenerCount(signal));
  const listenersBefore = countListeners();

  beforeEach(async () => {
    vi.resetModules(); // an interruption is final for the process
    interruption = await import("./interruption.js");
    process.exitCode = undefined;
    interruption.handleInterruptions();
  });

  afterEach(() => {
    interruption.stopHandlingInterruptions();
    vi.restoreAllMocks();
    process.exitCode = savedExitCode;
  });

  it.each([
    ["SIGINT", ExitCode.SIGINT],
    ["SIGTERM", ExitCode.SIGTERM],
  ] as const)("%s aborts the signal, says so, and ends with %i", (signal, exitCode) => {
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    expect(interruption.interruptionSignal.aborted).toBe(false);

    process.emit(signal, signal);

    expect(() => interruption.interruptionSignal.throwIfAborted()).toThrow(
      `Interrupted by ${signal}. The change was not saved`
    );
    exitWithError("the command reports the interruption", ExitCode.INTERNAL_ERROR);
    expect(process.exitCode).toBe(exitCode);
  });

  it("reports success if the command had already done its work", () => {
    process.emit("SIGINT", "SIGINT");
    setExitCode(ExitCode.SUCCESS);
    expect(process.exitCode).toBe(0);
  });

  it.each(signals)(
    "changes nothing once the work is done, but a second one ends: %s",
    async (signal) => {
      setExitCode(ExitCode.SUCCESS);
      interruption.ignoreInterruptions();
      process.emit(signal, signal);
      expect([process.exitCode, interruption.interruptionSignal.aborted]).toEqual([0, false]);
      await new Promise((resolve) => setImmediate(resolve));
      expect(countListeners()).toEqual(listenersBefore);
    }
  );

  it("aborts with an InterruptedError that names the signal", async () => {
    process.emit("SIGTERM", "SIGTERM");
    // The module is loaded again for each test, as is what it imports
    const { InterruptedError } = await import("../core/interrupted-error.js");
    const reason = interruption.interruptionSignal.reason;
    expect(reason).toBeInstanceOf(InterruptedError);
    expect(reason).toMatchObject({ signal: "SIGTERM" });
  });

  it.each([
    ["SIGINT", ExitCode.SIGINT],
    ["SIGTERM", ExitCode.SIGTERM],
  ] as const)("keeps %s's code for work that continues after the save", (signal, exitCode) => {
    process.emit(signal, signal);
    setExitCodeAfterSave(ExitCode.SUCCESS);
    expect(process.exitCode).toBe(exitCode);
  });

  it("sets the code after the save if there was no interruption", () => {
    setExitCodeAfterSave(ExitCode.SUCCESS);
    expect(process.exitCode).toBe(0);
  });

  it.each(signals)(
    "leaves the second signal to Node, which ends the process: %s",
    async (signal) => {
      process.emit(signal, signal);
      await new Promise((resolve) => setImmediate(resolve));
      expect(countListeners()).toEqual(listenersBefore);
    }
  );

  it("is still listening when the other listeners of the first SIGINT are called", () => {
    // signal-exit, which Ink loads, ends the process if it is the only one
    let others: number | undefined;
    const signalExit = () => {
      others = process.listenerCount("SIGINT") - 1;
    };
    process.on("SIGINT", signalExit);
    try {
      process.emit("SIGINT", "SIGINT");
    } finally {
      process.off("SIGINT", signalExit);
    }
    expect(others).toBe((listenersBefore[0] ?? 0) + 1);
  });

  describe("renewInterruptionHandlers", () => {
    it("registers the handlers again, once each", () => {
      const added = vi.spyOn(process, "prependListener");
      const before = countListeners();
      interruption.renewInterruptionHandlers();
      expect(added.mock.calls.map(([signal]) => signal)).toEqual(signals);
      expect(countListeners()).toEqual(before);

      process.emit("SIGINT", "SIGINT");
      expect(interruption.interruptionSignal.aborted).toBe(true);
    });

    it("registers them before the listener of an open screen", () => {
      const signalExit = () => {};
      process.on("SIGTERM", signalExit);
      try {
        interruption.renewInterruptionHandlers();
        expect(process.listeners("SIGTERM").at(-1)).toBe(signalExit);
      } finally {
        process.off("SIGTERM", signalExit);
      }
    });

    it("leaves the second signal to Node also if the first has arrived", async () => {
      process.emit("SIGINT", "SIGINT");
      await new Promise((resolve) => setImmediate(resolve));
      interruption.renewInterruptionHandlers();
      expect(countListeners()).toEqual(listenersBefore);
    });
  });

  describe("savingOnInterruption (#210)", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      ["SIGINT", ExitCode.SIGINT],
      ["SIGTERM", ExitCode.SIGTERM],
    ] as const)("%s stops the work, which can still be saved", async (signal, exitCode) => {
      const result = await interruption.savingOnInterruption(async (stop) => {
        expect(stop.aborted).toBe(false);
        process.emit(signal, signal);
        expect(stop.aborted).toBe(true);
        return "saved";
      });
      expect(result).toBe("saved");
      expect(interruption.interruptionSignal.aborted).toBe(false);
      expect(process.exitCode).toBe(exitCode);
    });

    it("leaves the second signal to Node, but not one that repeats the first", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await interruption.savingOnInterruption(async () => {
        process.emit("SIGINT", "SIGINT");
        // As npx passes on what the terminal has sent already
        process.emit("SIGINT", "SIGINT");
        expect(countListeners()).not.toEqual(listenersBefore);
        vi.advanceTimersByTime(200);
        expect(countListeners()).toEqual(listenersBefore);
      });
    });

    it("interrupts as before afterwards, also if the work failed", async () => {
      const run = interruption.savingOnInterruption(async () => {
        throw new Error("no library");
      });
      await expect(run).rejects.toThrow("no library");
      process.emit("SIGINT", "SIGINT");
      expect(interruption.interruptionSignal.aborted).toBe(true);
    });
  });

  describe("ignoringKeyboardInterruptions", () => {
    it("ignores SIGINT until the program has ended", async () => {
      const result = await interruption.ignoringKeyboardInterruptions(async () => {
        process.emit("SIGINT", "SIGINT");
        // What arrived while the process was blocked is reported only afterwards
        setImmediate(() => process.emit("SIGINT", "SIGINT"));
        return "edited";
      });

      expect(result).toBe("edited");
      expect(interruption.interruptionSignal.aborted).toBe(false);
      expect(process.exitCode).toBeUndefined();

      process.emit("SIGINT", "SIGINT");
      expect(interruption.interruptionSignal.aborted).toBe(true);
    });

    it("does not ignore SIGTERM", async () => {
      await interruption.ignoringKeyboardInterruptions(async () =>
        process.emit("SIGTERM", "SIGTERM")
      );
      expect(interruption.interruptionSignal.aborted).toBe(true);
    });

    it("stops ignoring if the program fails", async () => {
      const run = interruption.ignoringKeyboardInterruptions(async () => {
        throw new Error("no editor");
      });
      await expect(run).rejects.toThrow("no editor");

      process.emit("SIGINT", "SIGINT");
      expect(interruption.interruptionSignal.aborted).toBe(true);
    });
  });
});
