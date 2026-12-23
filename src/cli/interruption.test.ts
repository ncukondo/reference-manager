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

  it("leaves the second signal to Node, which ends the process", () => {
    process.emit("SIGINT", "SIGINT");
    expect(countListeners()).toEqual(listenersBefore);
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
