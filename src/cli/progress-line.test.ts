import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ProgressTerminal,
  createProgressLine,
  formatPause,
  formatProgress,
} from "./progress-line.js";

/** A terminal line: what is on it after all that was written */
class LineTerminal implements ProgressTerminal {
  isTTY = true;
  columns = 80;
  line = "";
  writes = 0;
  write(text: string): void {
    this.writes++;
    expect(text).not.toContain("\n");
    for (const part of text.replaceAll("\x1b[K", "\n\0\n").replaceAll("\r", "\n\r\n").split("\n")) {
      if (part === "\r") this.cursor = 0;
      else if (part === "\0") this.line = this.line.slice(0, this.cursor);
      else {
        this.line =
          this.line.slice(0, this.cursor) + part + this.line.slice(this.cursor + part.length);
        this.cursor += part.length;
      }
    }
  }
  private cursor = 0;
}

describe("createProgressLine (#210)", () => {
  let terminal: LineTerminal;

  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
    vi.stubEnv("TERM", "xterm");
    terminal = new LineTerminal();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("rewrites one line after some seconds, and removes it", () => {
    const line = createProgressLine(terminal);
    line?.update({ checked: 0, total: 7783 });
    vi.advanceTimersByTime(2000);
    line?.update({ checked: 10, total: 7783 });
    expect(terminal.writes).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(terminal.line).toBe("Checking 10/7783 (about 39 min left)");
    line?.update({ checked: 7780, total: 7783 });
    vi.advanceTimersByTime(1000);
    expect(terminal.line).toBe("Checking 7780/7783 (about a minute left)");

    line?.remove();
    expect(terminal.line).toBe("");
    const { writes } = terminal;
    vi.advanceTimersByTime(10_000);
    expect(terminal.writes).toBe(writes);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows nothing of a short run", () => {
    const line = createProgressLine(terminal);
    line?.update({ checked: 0, total: 5 });
    vi.advanceTimersByTime(2900);
    line?.update({ checked: 5, total: 5 });
    line?.remove();
    vi.advanceTimersByTime(10_000);
    expect(terminal.writes).toBe(0);
  });

  it("removes the line after the last check, as saving can write messages", () => {
    const line = createProgressLine(terminal);
    line?.update({ checked: 1, total: 5 });
    vi.advanceTimersByTime(4000);
    line?.update({ checked: 5, total: 5 });
    expect(terminal.line).toBe("");
  });

  it("says what is waited for, until the wait is over", () => {
    const line = createProgressLine(terminal);
    line?.update({ checked: 3, total: 9, waiting: { service: "Crossref", until: 6000 } });
    vi.advanceTimersByTime(3000);
    expect(terminal.line).toBe("Checking 3/9 (waiting 3 s for Crossref)");
    // Another check ends meanwhile, such as one that asks only PubMed
    line?.update({ checked: 4, total: 9 });
    vi.advanceTimersByTime(1000);
    expect(terminal.line).toBe("Checking 4/9 (waiting 2 s for Crossref)");
    vi.advanceTimersByTime(2000);
    expect(terminal.line).toBe("Checking 4/9 (about a minute left)");
  });

  it("says the longest of several waits", () => {
    const line = createProgressLine(terminal);
    line?.update({ checked: 3, total: 9, waiting: { service: "Crossref", until: 50_000 } });
    line?.update({ checked: 3, total: 9, waiting: { service: "PubMed", until: 4000 } });
    vi.advanceTimersByTime(3000);
    expect(terminal.line).toBe("Checking 3/9 (waiting 47 s for Crossref)");
  });

  it("stays on one line in a narrow terminal, also with the ^C that it echoes", () => {
    terminal.columns = 20;
    const line = createProgressLine(terminal);
    line?.update({ checked: 3, total: 1000 });
    vi.advanceTimersByTime(3000);
    expect(terminal.line).toHaveLength(17);
  });

  it("is not there without a terminal, or in one that cannot rewrite a line", () => {
    terminal.isTTY = false;
    expect(createProgressLine(terminal)).toBeUndefined();
    terminal.isTTY = true;
    vi.stubEnv("TERM", "dumb");
    expect(createProgressLine(terminal)).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    [20_000, "Waiting 20 s for Crossref, which refused requests"],
    [900, undefined],
  ])("tells the wait of a fix for %i ms", (until, text) => {
    expect(formatPause("Crossref", until, 0)).toBe(text);
  });

  it.each([
    [{ checked: 0, total: 50 }, "Checking 0/50"],
    [{ checked: 1234, total: 7783 }, "Checking 1234/7783 (about 54 min left)"],
    [{ checked: 100, total: 7783 }, "Checking 100/7783 (about 12 h 49 min left)"],
  ])("formats %j after ten minutes", (progress, text) => {
    expect(formatProgress(progress, 600_000, 0)).toBe(text);
  });
});
