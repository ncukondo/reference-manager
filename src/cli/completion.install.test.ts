/**
 * `completion install` and `uninstall` with tabtab's real installer, in a temporary home (#178).
 * tabtab picks the script by $SHELL, not by the shell that was chosen.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installCompletion, uninstallCompletion } from "./completion.js";

/** The answers typed at the prompts of `completion install` */
const answers = vi.hoisted(() => ({ queue: [] as (string | undefined)[] }));
vi.mock("./helpers.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./helpers.js")>()),
  readAnswer: async () => answers.queue.shift(),
}));

const original = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  SHELL: process.env.SHELL,
  isTTY: Object.getOwnPropertyDescriptor(process.stdin, "isTTY"),
};
let home: string;
let output: string;

function restore(name: "HOME" | "USERPROFILE" | "SHELL"): void {
  const value = original[name];
  if (value === undefined) Reflect.deleteProperty(process.env, name);
  else process.env[name] = value;
}

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "completion-home-"));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  // tabtab expands ~ with the home of the time it is loaded: it must be the temporary one, or
  // the tests would write to the shell files of the developer
  const tabtabRequire = createRequire(createRequire(import.meta.url).resolve("tabtab"));
  const untildify = tabtabRequire("untildify") as (path: string) => string;
  if (homedir() !== home || untildify("~") !== home) {
    throw new Error(`The home is not the temporary one: ${untildify("~")}`);
  }
});

afterAll(() => {
  restore("HOME");
  restore("USERPROFILE");
  rmSync(home, { recursive: true, force: true });
});

beforeEach(() => {
  output = "";
  process.exitCode = undefined;
  process.env.SHELL = "/bin/bash";
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  const capture = (text: unknown) => {
    output += String(text);
    return true;
  };
  vi.spyOn(process.stderr, "write").mockImplementation(capture);
  vi.spyOn(process.stdout, "write").mockImplementation(capture);
  vi.spyOn(console, "log").mockImplementation((...args) => capture(`${args.join(" ")}\n`));
  vi.spyOn(console, "error").mockImplementation((...args) => capture(`${args.join(" ")}\n`));
});

afterEach(() => {
  if (original.isTTY) Object.defineProperty(process.stdin, "isTTY", original.isTTY);
  else Reflect.deleteProperty(process.stdin, "isTTY");
  restore("SHELL");
  process.exitCode = undefined;
  vi.restoreAllMocks();
  rmSync(join(home, ".config"), { recursive: true, force: true });
  rmSync(join(home, ".bashrc"), { force: true });
  rmSync(join(home, ".zshrc"), { force: true });
});

const tabtabDir = () => join(home, ".config", "tabtab");
const fishConfig = () => join(home, ".config", "fish", "config.fish");

async function install(typed: string[]): Promise<void> {
  answers.queue = [...typed];
  await installCompletion();
}

describe("completion install for a shell other than $SHELL (#178)", () => {
  it("writes the script of the chosen shell, and says that $SHELL is another", async () => {
    await install(["fish", "y"]);

    expect(existsSync(join(tabtabDir(), "ref.fish"))).toBe(true);
    expect(existsSync(join(tabtabDir(), "ref.bash"))).toBe(false);
    expect(readFileSync(join(tabtabDir(), "ref.fish"), "utf-8")).toContain("complete");
    expect(readFileSync(fishConfig(), "utf-8")).toContain("__tabtab.fish");
    expect(output).toContain("Installing completion for fish, while $SHELL is bash");
    expect(process.env.SHELL).toBe("/bin/bash");
  });

  it("says nothing about $SHELL when it is the chosen shell", async () => {
    await install(["bash", "y"]);

    expect(existsSync(join(tabtabDir(), "ref.bash"))).toBe(true);
    expect(output).not.toContain("while $SHELL");
  });

  it("uninstalls the script of every shell, whatever $SHELL is", async () => {
    await install(["fish", "y"]);
    await install(["zsh", "y"]);
    output = "";

    await uninstallCompletion();

    expect(existsSync(join(tabtabDir(), "ref.fish"))).toBe(false);
    expect(existsSync(join(tabtabDir(), "ref.zsh"))).toBe(false);
    expect(readFileSync(fishConfig(), "utf-8")).not.toContain("tabtab");
    expect(readFileSync(join(home, ".zshrc"), "utf-8")).not.toContain("tabtab");
    expect(process.env.SHELL).toBe("/bin/bash");
    expect(process.exitCode).toBeUndefined();
  });

  it("names the shell of each uninstall", async () => {
    await install(["fish", "y"]);
    await install(["zsh", "y"]);
    output = "";

    await uninstallCompletion();

    expect(output).toContain("=> Uninstalled completion for ref in zsh");
    expect(output).toContain("=> Uninstalled completion for ref in fish");
    expect(output).not.toContain("for ref package");
  });

  it("says in words why one shell failed, and still uninstalls the others", async () => {
    await install(["fish", "y"]);
    await install(["zsh", "y"]);
    // tabtab reads the file that loads the scripts of fish after removing ref.fish
    rmSync(join(tabtabDir(), "__tabtab.fish"));
    output = "";

    await uninstallCompletion();

    const missing = join(tabtabDir(), "__tabtab.fish");
    expect(output).toContain(
      `Error: could not uninstall completion for fish: ${missing} does not exist`
    );
    expect(output).not.toContain("ENOENT");
    expect(output).toContain("=> Uninstalled completion for ref in zsh");
    expect(existsSync(join(tabtabDir(), "ref.zsh"))).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(process.env.SHELL).toBe("/bin/bash");
  });

  it("says so when there is nothing to uninstall", async () => {
    await uninstallCompletion();

    expect(output).toContain("Shell completion for ref is not installed.");
    expect(process.exitCode).toBeUndefined();
  });
});
