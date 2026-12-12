/**
 * Build the npm package: compile TypeScript to `dist/` and copy the WASM core
 * next to it.
 */

import { execSync } from "node:child_process";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";

// A core built for the tests (`npm run build:wasm:testing`) can be made to
// panic on request. That must never reach a published package.
if (readFileSync("wasm/sauriopdf_core.js", "utf8").includes("panicForTesting")) {
  console.error("wasm/ holds a testing build of the core. Run `npm run build:wasm` first.");
  process.exit(1);
}

rmSync("dist", { recursive: true, force: true });
execSync("npx tsc --project tsconfig.build.json", { stdio: "inherit" });
cpSync("wasm", "dist/wasm", { recursive: true });

// The pool names its worker file in a URL, which TypeScript leaves as written
// (it only rewrites import specifiers). The published worker is `worker.js`.
const pool = "dist/src/pool/index.js";
const source = readFileSync(pool, "utf8");
const WORKER_URLS = 2; // one for Node's worker_threads, one for web workers
const published = source.replaceAll('"./worker.ts", import.meta.url)', '"./worker.js", import.meta.url)');
if (published.split('"./worker.js", import.meta.url)').length - 1 !== WORKER_URLS) {
  console.error(`Expected ${WORKER_URLS} worker URLs to rewrite in ${pool}.`);
  process.exit(1);
}
writeFileSync(pool, published);
