/**
 * Preloaded with NODE_OPTIONS=--import=<this file> by src/cli/check-interruption.e2e.test.ts (#210).
 *
 * Nothing reaches the network: no-network.mjs refuses every connection, and `fetch` answers here as
 * Crossref does. The first TEST_ANSWERS requests get a record. Those after them, as TEST_THEN says:
 * - `hang`: no answer, until the request is given up
 * - `ignore`: no answer, even if it is given up, so that the command cannot end by itself
 * - `refuse`: 429 with a Retry-After of 50 seconds
 * The first of these is told on stderr (`TEST: held`) unless TEST_THEN is `refuse`.
 *
 * With TEST_SLOW_SAVE, saving the library blocks the process for that many milliseconds, as on a slow
 * drive. This is told on stderr, too (`TEST: saving`).
 *
 * The clock runs 20 times faster, so that no test waits for real seconds.
 */
import "./no-network.mjs";
import fs from "node:fs";

const SPEED = 20;
const { setTimeout, setInterval } = globalThis;
const start = Date.now();
const now = Date.now.bind(Date);
Date.now = () => Math.floor(start + (now() - start) * SPEED);
globalThis.setTimeout = (run, ms, ...args) => setTimeout(run, ms / SPEED, ...args);
globalThis.setInterval = (run, ms, ...args) => setInterval(run, ms / SPEED, ...args);

const slowSave = Number(process.env.TEST_SLOW_SAVE);
const { stringify } = JSON;
JSON.stringify = (value, ...args) => {
  // In place of the write itself, which cannot be replaced in a Bun binary
  if (slowSave && Array.isArray(value) && value.some((item) => item?.custom?.check)) {
    fs.writeSync(2, "TEST: saving\n");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, slowSave);
  }
  return stringify(value, ...args);
};

const answers = Number(process.env.TEST_ANSWERS);
const then = process.env.TEST_THEN;
let count = 0;

const { fetch } = globalThis;
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith("data:")) return fetch(url, init); // the WebAssembly of yoga-layout
  const { signal } = init;
  count++;
  if (count <= answers) {
    const DOI = decodeURIComponent(new URL(url).pathname.split("/").at(-1));
    return Response.json({ message: { DOI, title: ["Title"], type: "journal-article" } });
  }
  if (then === "refuse") {
    return new Response("", { status: 429, headers: { "Retry-After": "50" } });
  }
  const isFirst = count === answers + 1;
  if (isFirst) process.stderr.write("TEST: held\n");
  return new Promise((_, reject) => {
    // As an open connection does, it keeps the process alive
    const open = setInterval(() => {}, 1000);
    signal.addEventListener("abort", () => {
      if (isFirst) process.stderr.write("TEST: given up\n");
      if (then === "ignore") return;
      clearInterval(open);
      reject(signal.reason);
    });
  });
};
