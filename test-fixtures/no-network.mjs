/**
 * Preloaded with NODE_OPTIONS=--import=<this file> into the processes of src/doc-examples.e2e.test.ts,
 * so that an example sends nothing over the network (#170, #171).
 *
 * Every TCP connection of Node fails as if it was refused, with a message that names this file: the
 * connections of http, https, tls, fetch (undici) and node-fetch all go through net.Socket#connect.
 * DNS lookups fail, too. Node processes started by these processes (sync-fetch, used by citation-js)
 * get NODE_OPTIONS and this file as well. Connections to a local socket or pipe (a path) are left alone.
 *
 * Not covered: programs that are not Node, such as the browser that Playwright starts for `ref add
 * <URL>`. The test does not run such examples.
 */
import dns from "node:dns";
import net from "node:net";

const MESSAGE = "no network in the documentation examples (test-fixtures/no-network.mjs)";

const connect = net.Socket.prototype.connect;

net.Socket.prototype.connect = function (...args) {
  // net.connect() passes [options, callback] as one array
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const path = typeof first === "string" ? first : first?.path;
  if (path && first?.port === undefined) return connect.apply(this, args);
  const target = typeof first === "object" ? `${first.host ?? "localhost"}:${first.port}` : first;
  const error = Object.assign(new Error(`${MESSAGE}: ${target}`), { code: "ECONNREFUSED" });
  process.nextTick(() => this.destroy(error));
  return this;
};

function lookup(hostname, options, callback) {
  const done = typeof options === "function" ? options : callback;
  const error = Object.assign(new Error(`${MESSAGE}: ${hostname}`), { code: "ENOTFOUND" });
  process.nextTick(() => done(error));
}

dns.lookup = lookup;
dns.promises.lookup = async (hostname) => {
  throw Object.assign(new Error(`${MESSAGE}: ${hostname}`), { code: "ENOTFOUND" });
};
