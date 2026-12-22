#!/usr/bin/env node

import { createRequire } from "node:module";

// @citation-js/core loads node-fetch 2, whose whatwg-url 5 and tr46 0.0.3 require Node's `punycode`
// module. It is deprecated, and Node 22 says so on every run (DEP0040). No version of node-fetch 2
// uses another whatwg-url, so give those requires the `punycode` package, the replacement that the
// warning asks for, with the same API. Node looks in require.cache before its own modules, for
// names without `node:`. It has to be done before the CLI, and with it @citation-js/core, is loaded.
const require = createRequire(import.meta.url);
require("punycode/");
require.cache.punycode ??= require.cache[require.resolve("punycode/")];

const { main } = await import("../dist/cli.js");

await main(process.argv);
