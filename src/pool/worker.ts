/**
 * The code inside each pool worker. A worker has its own WASM instance and
 * nothing else to do, so it draws straight through, with no scheduler.
 */

import { codeOf, messageOf } from "../errors.ts";
import { drawDocument } from "../pipeline/draw.ts";
import { detectRuntime } from "../runtime/env.ts";
import { installFont } from "../fonts.ts";
import { ensureWasm } from "../runtime/wasm.ts";
import type { Work } from "../scheduler.ts";
import type { FromWorker, ToWorker } from "./messages.ts";

type Reply = (message: FromWorker, transfer?: Transferable[]) => void;

function finish<T>(work: Work<T>): T {
  let step = work.next();
  while (step.done !== true) step = work.next();
  return step.value;
}

function handle(message: ToWorker, reply: Reply): void {
  if (message.type === "font") {
    // Remembered as well as registered, so the worker can put its fonts back
    // if its core has to be restarted.
    installFont(message.font);
    return;
  }

  try {
    const bytes = finish(drawDocument(message.document));
    reply({ type: "done", id: message.id, bytes }, [bytes.buffer]);
  } catch (error) {
    reply({
      type: "failed",
      id: message.id,
      code: codeOf(error, "render"),
      message: messageOf(error),
    });
  }
}

interface WebWorkerScope {
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
}

async function start(): Promise<void> {
  await ensureWasm();

  if (detectRuntime() === "node") {
    const { parentPort } = await import(/* webpackIgnore: true */ /* @vite-ignore */ "node:worker_threads");
    if (parentPort === null) throw new Error("This module only runs inside a worker");
    const port = parentPort;
    const reply: Reply = (message, transfer) => port.postMessage(message, transfer as never);
    port.on("message", (message: ToWorker) => handle(message, reply));
    reply({ type: "ready" });
    return;
  }

  const scope = globalThis as unknown as WebWorkerScope;
  const reply: Reply = (message, transfer) => scope.postMessage(message, transfer ?? []);
  scope.onmessage = (event) => handle(event.data, reply);
  reply({ type: "ready" });
}

// No top-level `await`: bundlers that build workers as classic scripts (Vite's
// default) refuse a module that has one. A failed start is thrown from a
// timer instead, where it's an uncaught error, which is what reaches the
// pool as the worker's `error` event on every runtime. A rejected promise
// alone wouldn't in a browser.
start().catch((error: unknown) => {
  setTimeout(() => {
    throw error;
  }, 0);
});
