/**
 * The progress of `ref check` on stderr (#210): one line that is rewritten, and removed at the end.
 */
import type { CheckProgress } from "../features/operations/check.js";

/** A run that is done sooner shows nothing */
const SHOW_AFTER_MS = 3000;
const REDRAW_MS = 1000;
const CLEAR_TO_END = "\x1b[K";

/** What is used of a terminal such as `process.stderr` */
export interface ProgressTerminal {
  isTTY?: boolean | undefined;
  columns?: number | undefined;
  write(text: string): unknown;
}

export interface ProgressLine {
  update(progress: CheckProgress): void;
  /** Remove the line for good. Call before anything else is written. */
  remove(): void;
}

/** @returns undefined where a line cannot be rewritten: without a terminal, or in a simple one */
export function createProgressLine(terminal: ProgressTerminal): ProgressLine | undefined {
  if (!terminal.isTTY || process.env.TERM === "dumb") return undefined;

  const startedAt = Date.now();
  let progress: CheckProgress | undefined;
  let waiting: CheckProgress["waiting"];
  let isShown = false;

  const draw = () => {
    const elapsed = Date.now() - startedAt;
    if (!progress || elapsed < SHOW_AFTER_MS) return;
    const text = formatProgress({ ...progress, ...(waiting && { waiting }) }, elapsed, Date.now());
    // A line that is wrapped could not be removed. The terminal echoes Ctrl+C behind it, as `^C`
    const width = Math.max((terminal.columns || 80) - 1 - "^C".length, 0);
    terminal.write(`\r${text.slice(0, width)}${CLEAR_TO_END}`);
    isShown = true;
  };
  const timer = setInterval(draw, REDRAW_MS);
  timer.unref();

  const remove = () => {
    clearInterval(timer);
    if (isShown) terminal.write(`\r${CLEAR_TO_END}`);
    isShown = false;
  };

  return {
    update(next) {
      progress = next;
      // Of several services, the one that is waited for longest. One that is over ends before a new one
      if (next.waiting && next.waiting.until >= (waiting?.until ?? 0)) waiting = next.waiting;
      // What follows, such as saving, can write messages of its own
      if (next.checked >= next.total) remove();
    },
    remove,
  };
}

/** The line about a request of `--fix` that waits for a service, or undefined if it is hardly noticed */
export function formatPause(service: string, until: number, now: number): string | undefined {
  const seconds = Math.ceil((until - now) / 1000);
  return seconds > 1 ? `Waiting ${seconds} s for ${service}, which refused requests` : undefined;
}

export function formatProgress(progress: CheckProgress, elapsedMs: number, now: number): string {
  const { checked, total, waiting } = progress;
  const text = `Checking ${checked}/${total}`;
  if (waiting && waiting.until > now) {
    return `${text} (waiting ${Math.ceil((waiting.until - now) / 1000)} s for ${waiting.service})`;
  }
  if (checked === 0) return text;
  return `${text} (${formatRemaining((elapsedMs / checked) * (total - checked))})`;
}

function formatRemaining(ms: number): string {
  const minutes = Math.ceil(ms / 60_000);
  if (minutes <= 1) return "about a minute left";
  if (minutes < 60) return `about ${minutes} min left`;
  return `about ${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
}
