import { describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../config/defaults.js";
import type { Library } from "../core/library.js";
import { createExecutionContext } from "./execution-context.js";
import { interruptionSignal } from "./interruption.js";

describe("createExecutionContext", () => {
  const items = [{ id: "a", type: "book" }];
  const loadLibrary = vi.fn(async () => ({ getAll: async () => items }) as unknown as Library);

  it("loads the configured library, with its backups and Ctrl+C", async () => {
    // An old setting, or one of another version on the same computer
    const config = { ...defaultConfig, server: { autoStart: true, autoStopMinutes: 1 } };

    const context = await createExecutionContext(config, loadLibrary);

    expect(loadLibrary).toHaveBeenCalledWith(config.library, {
      backup: config.backup,
      signal: interruptionSignal,
    });
    expect(context.mode).toBe("local");
    expect(await context.library.getAll()).toEqual(items);
  });

  it("passes on that the library cannot be loaded", async () => {
    const load = vi.fn().mockRejectedValue(new Error("not valid JSON"));
    await expect(createExecutionContext(defaultConfig, load)).rejects.toThrow("not valid JSON");
  });
});
