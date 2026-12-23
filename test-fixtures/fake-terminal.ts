/**
 * A terminal for tests that run the real Ink components: replaces the stdin and stdout of the
 * process, presses keys, and shows what is on the screen.
 *
 * Ink draws nothing until it exits if `CI` is set when it is loaded, so a test file needs
 * `vi.hoisted(() => { process.env.CI = "false"; })`.
 */
import { PassThrough, Writable } from "node:stream";
import { setImmediate, setTimeout } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";

const KEYS = {
  up: "\x1b[A",
  down: "\x1b[B",
  tab: "\t",
  enter: "\r",
  space: " ",
  backspace: "\x7f",
  escape: "\x1b",
  ctrlC: "\x03",
};

export class FakeTerminal {
  private screen = "";
  private isRaw = false;
  private isCursorHidden = false;
  private readonly stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: (isRaw: boolean) => {
      this.isRaw = isRaw;
    },
    ref: () => {},
    unref: () => {},
  });
  private readonly stdout: Writable;
  private readonly original = {
    stdin: Object.getOwnPropertyDescriptor(process, "stdin"),
    stdout: Object.getOwnPropertyDescriptor(process, "stdout"),
  };

  constructor() {
    const show = (text: string) => {
      const cursor = [text.lastIndexOf("\x1b[?25l"), text.lastIndexOf("\x1b[?25h")] as const;
      if (cursor[0] !== cursor[1]) this.isCursorHidden = cursor[0] > cursor[1];
      // Ink draws the whole screen at once; the rest are control sequences
      if (stripVTControlCharacters(text).trim()) this.screen = stripVTControlCharacters(text);
    };
    const stdout = new Writable({
      write(chunk, _encoding, done) {
        show(String(chunk));
        done();
      },
    });
    this.stdout = Object.assign(stdout, { isTTY: true, columns: 100, rows: 60 });
    Object.defineProperty(process, "stdin", { value: this.stdin, configurable: true });
    Object.defineProperty(process, "stdout", { value: this.stdout, configurable: true });
  }

  /** Give the process its own streams back. */
  restore(): void {
    for (const name of ["stdin", "stdout"] as const) {
      const descriptor = this.original[name];
      if (descriptor) Object.defineProperty(process, name, descriptor);
    }
  }

  /** Whether a shell could go on in it: keys are not taken any more, and the cursor is shown. */
  isUsable(): boolean {
    return !this.isRaw && !this.isCursorHidden && this.stdin.listenerCount("readable") === 0;
  }

  /** Wait until something is on the screen, and keys act on it. */
  async waitFor(isShown: (screen: string) => boolean, what: string): Promise<void> {
    const end = Date.now() + 3000;
    while (!isShown(this.screen)) {
      if (Date.now() > end) throw new Error(`Not shown: ${what}. The screen is:\n${this.screen}`);
      await setTimeout(5);
    }
    // The components handle keys according to the new screen only after React has run their effects,
    // which takes a few turns of the event loop (not a certain time)
    for (let turn = 0; turn < 20; turn++) await setImmediate();
  }

  press(key: keyof typeof KEYS): void {
    this.stdin.write(KEYS[key]);
  }

  /** Wait for a `Select` with this message, and choose the option with this label. */
  async choose(message: string, label: string): Promise<void> {
    await this.waitFor((screen) => screen.includes(message), message);
    const focused = () => /❯ (.*?) *$/m.exec(this.screen)?.[1] ?? "";
    while (focused() !== label) {
      const before = focused();
      this.press("down");
      await this.waitFor(() => focused() !== before, `${label} after ${before}`);
    }
    this.press("enter");
  }

  /** Type into the search field. */
  async type(text: string): Promise<void> {
    await this.waitFor((screen) => screen.includes("❯ "), "the search field");
    for (const char of text) this.stdin.write(char);
    await this.waitFor((screen) => screen.includes(`❯ ${text}`), text);
  }

  /** Titles in the list from top to bottom, with their marks. */
  private rows(): { title: string; focused: boolean; marked: boolean }[] {
    return [...this.screen.matchAll(/(❯| ) ([◉○]) +(\S.*?) *$/gm)].map((row) => ({
      focused: row[1] === "❯",
      marked: row[2] === "◉",
      title: row[3] ?? "",
    }));
  }

  titles(): string[] {
    return this.rows().map((row) => row.title);
  }

  marked(): string[] {
    return this.rows()
      .filter((row) => row.marked)
      .map((row) => row.title);
  }

  /** Move to the row with this title and mark it (or remove its mark). */
  async toggle(title: string): Promise<void> {
    await this.waitFor(() => this.titles().includes(title), title);
    const position = () => this.rows().findIndex((row) => row.focused);
    const target = this.titles().indexOf(title);
    while (position() !== target) {
      const before = position();
      this.press(before < target ? "down" : "up");
      await this.waitFor(() => position() !== before, "the moved cursor");
    }
    const isMarked = this.marked().includes(title);
    this.press("tab");
    await this.waitFor(() => this.marked().includes(title) !== isMarked, `a new mark at ${title}`);
  }
}
