/**
 * Worker pool: real parallelism on Node.js, Bun and Deno.
 *
 * Layout stays on the calling thread, where it runs on the scheduler and can
 * use your callbacks. Drawing, the expensive part, runs in workers with their
 * own WASM instances, so documents render in parallel without touching the
 * main thread. Nothing here loads unless you import `sauriopdf/pool`.
 *
 * @example
 * ```ts
 * await using pool = await createPool({ size: 4 });
 * const files = await Promise.all(docs.map((pdf) => pool.render(pdf)));
 * ```
 */

import { asSaurioError, codeOf, messageOf, SaurioError } from "../errors.ts";
import { onFontRegistered, registeredFonts } from "../fonts.ts";
import type { PDF } from "../pdf.ts";
import { layoutDocument } from "../pipeline/layout.ts";
import type { PreparedDocument } from "../protocol.ts";
import { defaultParallelism, detectRuntime } from "../runtime/env.ts";
import { ensureWasm } from "../runtime/wasm.ts";
import { type RunOptions, schedule, throwIfAborted } from "../scheduler.ts";
import type { FromWorker, ToWorker } from "./messages.ts";

/** How long a worker may take to load before the pool gives up on it. */
const START_TIMEOUT_MS = 15_000;

/** Pool settings. */
export interface PoolOptions {
  /** Number of workers. Defaults to the machine's cores, minus one. */
  readonly size?: number;
}

// ─── Workers on each runtime ─────────────────────────────────────────────────

/** The part of a worker the pool uses, on any runtime. */
interface Thread {
  send(message: ToWorker): void;
  /** Keep or stop keeping the process alive for this thread, where supported. */
  hold(held: boolean): void;
  stop(): Promise<void>;
}

interface ThreadEvents {
  message(message: FromWorker): void;
  failure(reason: string): void;
}

async function nodeThread(events: ThreadEvents): Promise<Thread> {
  const { Worker: NodeWorker } = await import(/* webpackIgnore: true */ /* @vite-ignore */ "node:worker_threads");
  // Hidden from bundlers, which would copy the file as a plain asset: on
  // Node the worker runs from the package, next to this file.
  const worker = new NodeWorker(
    new URL(/* webpackIgnore: true */ /* @vite-ignore */ "./worker.ts", import.meta.url),
  );
  let stopped = false;
  worker.on("message", (message: FromWorker) => events.message(message));
  worker.on("messageerror", (error) => events.failure(messageOf(error)));
  worker.on("error", (error) => events.failure(messageOf(error)));
  // A worker can also end without an error (`process.exit()` in a font or
  // image hook of the host, say). Its job would wait forever.
  worker.on("exit", (code) => {
    if (!stopped) events.failure(`the worker exited with code ${code}`);
  });
  return {
    send: (message) => worker.postMessage(message),
    hold: (held) => {
      if (held) worker.ref();
      else worker.unref();
    },
    stop: async () => {
      stopped = true;
      await worker.terminate();
    },
  };
}

function webThread(events: ThreadEvents): Thread {
  // Written out in full, URL included: this exact shape is what Vite, webpack
  // and other bundlers look for to find a worker's file and bundle it. The
  // build turns `worker.ts` into `worker.js` (see `scripts/build.mjs`).
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (event: MessageEvent<FromWorker>) => events.message(event.data);
  worker.onerror = (event) => {
    event.preventDefault();
    events.failure(event.message);
  };
  worker.onmessageerror = () => events.failure("a message from the worker couldn't be read");
  return {
    send: (message) => worker.postMessage(message),
    hold: () => {},
    stop: () => {
      worker.terminate();
      return Promise.resolve();
    },
  };
}

async function openThread(events: ThreadEvents): Promise<Thread> {
  const runtime = detectRuntime();
  if (runtime === "node") return nodeThread(events);
  if (runtime === "workerd") {
    throw new SaurioError(
      "runtime",
      "Cloudflare Workers have no threads; call pdf.render() there. Each request " +
        "already runs in its own turn.",
    );
  }
  return webThread(events);
}

// ─── Pool ────────────────────────────────────────────────────────────────────

interface Job {
  readonly id: number;
  readonly document: PreparedDocument;
  readonly resolve: (bytes: Uint8Array<ArrayBuffer>) => void;
  readonly reject: (reason: unknown) => void;
  readonly signal: AbortSignal | undefined;
}

interface Member {
  thread: Thread;
  job: Job | null;
}

/** A set of workers that draw documents. */
export class WorkerPool implements AsyncDisposable {
  private readonly members = new Set<Member>();
  private readonly queue: Job[] = [];
  private readonly stopListening: () => void;
  private nextId = 0;
  private closed = false;

  private constructor() {
    this.stopListening = onFontRegistered((font) => {
      for (const member of this.members) member.thread.send({ type: "font", font });
    });
  }

  /** Start a pool and wait for its workers. Use `createPool()`. */
  static async start(size: number): Promise<WorkerPool> {
    await ensureWasm();
    const pool = new WorkerPool();
    try {
      await Promise.all(Array.from({ length: size }, () => pool.spawn()));
    } catch (error) {
      await pool.close();
      throw error;
    }
    return pool;
  }

  /** How many workers the pool has. */
  get size(): number {
    return this.members.size;
  }

  private spawn(): Promise<void> {
    return new Promise((resolve, reject) => {
      // The thread is null until `openThread` settles. A member, which always
      // has one, only exists once the worker says it's ready.
      let thread: Thread | null = null;
      let member: Member | null = null;
      let state: "starting" | "failed" | "ready" = "starting";

      const timer = setTimeout(
        () => fail(`no answer within ${START_TIMEOUT_MS}ms`),
        START_TIMEOUT_MS,
      );

      const fail = (reason: string): void => {
        clearTimeout(timer);
        if (state === "ready") {
          if (member !== null) this.replace(member, reason);
          return;
        }
        if (state === "failed") return;
        state = "failed";
        void thread?.stop();
        reject(new SaurioError("runtime", `A PDF worker failed to start: ${reason}`));
      };

      const events: ThreadEvents = {
        failure: fail,
        message: (message) => {
          if (message.type !== "ready") {
            if (member !== null) this.finish(member, message);
            return;
          }
          // Too late: the start already failed, and the worker was stopped.
          if (state !== "starting") return;
          if (thread === null) {
            fail("the worker answered before it was opened");
            return;
          }
          clearTimeout(timer);
          state = "ready";
          // The pool closed while this worker was loading: nobody would
          // ever stop it, so it stops here.
          if (this.closed) {
            void thread.stop();
            resolve();
            return;
          }
          member = { thread, job: null };
          this.members.add(member);
          for (const font of registeredFonts()) thread.send({ type: "font", font });
          thread.hold(false);
          this.dispatch();
          resolve();
        },
      };

      openThread(events).then((opened) => {
        // The start timed out while the thread was opening: it would run forever.
        if (state === "failed") void opened.stop();
        else thread = opened;
      }, (error: unknown) => fail(messageOf(error)));
    });
  }

  /** A worker died: fail its job and bring up a replacement. */
  private replace(member: Member, reason: string): void {
    // One death can be reported twice (an error, then the exit it causes).
    if (!this.members.delete(member)) return;
    member.job?.reject(new SaurioError("render", `A PDF worker crashed: ${reason}`));
    member.job = null;
    void member.thread.stop();
    if (!this.closed) {
      this.spawn().catch(() => {
        // Nothing left to run on: don't leave queued jobs waiting forever.
        if (this.members.size === 0) this.rejectQueue(`A PDF worker crashed: ${reason}`);
      });
    }
  }

  private finish(member: Member, message: Exclude<FromWorker, { type: "ready" }>): void {
    const job = member.job;
    // An answer for a job this worker no longer has isn't anyone's result.
    if (job === null || job.id !== message.id) return;
    member.job = null;
    member.thread.hold(false);
    if (message.type === "done") job.resolve(message.bytes);
    else job.reject(new SaurioError(codeOf(message, "render"), message.message));
    this.dispatch();
  }

  private dispatch(): void {
    for (const member of this.members) {
      if (member.job !== null) continue;
      const job = this.queue.shift();
      if (job === undefined) return;
      member.job = job;
      member.thread.hold(true);
      member.thread.send({ type: "draw", id: job.id, document: job.document });
    }
  }

  private rejectQueue(message: string): void {
    for (const job of this.queue.splice(0)) {
      job.reject(new SaurioError("render", message));
    }
  }

  private enqueue(
    document: PreparedDocument,
    signal: AbortSignal | undefined,
  ): Promise<Uint8Array<ArrayBuffer>> {
    return new Promise((resolve, reject) => {
      // Layout takes time: the signal or the pool may have changed since it began.
      throwIfAborted(signal);
      if (this.closed) throw new SaurioError("render", "The pool was closed during layout");

      const onAbort = (): void => {
        const aborted = new SaurioError("aborted", "Rendering was aborted", {
          cause: signal?.reason,
        });
        const queued = this.queue.indexOf(job);
        if (queued !== -1) {
          this.queue.splice(queued, 1);
          job.reject(aborted);
          return;
        }
        // A worker can't be interrupted mid-call, so it's replaced instead.
        for (const member of this.members) {
          if (member.job === job) {
            member.job = null;
            job.reject(aborted);
            this.replace(member, "aborted");
            return;
          }
        }
      };
      // A signal can outlive this job by a long way (one per server, say),
      // and a listener left on it would keep the job and its document alive.
      const settled = (): void => signal?.removeEventListener("abort", onAbort);
      const job: Job = {
        id: this.nextId++,
        document,
        signal,
        resolve: (bytes) => {
          settled();
          resolve(bytes);
        },
        reject: (reason) => {
          settled();
          reject(reason);
        },
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      this.queue.push(job);
      this.dispatch();
    });
  }

  /** Render a document: layout here, drawing in a worker. */
  async render<C extends string>(pdf: PDF<C>, options: RunOptions = {}): Promise<Uint8Array<ArrayBuffer>> {
    if (this.closed) throw new SaurioError("runtime", "This pool has been closed");
    throwIfAborted(options.signal);

    let prepared: PreparedDocument;
    try {
      prepared = await schedule(layoutDocument(pdf.model(), options.signal), options);
    } catch (cause) {
      throw asSaurioError(cause, "render");
    }
    return this.enqueue(prepared, options.signal);
  }

  /** Stop every worker. Queued documents are rejected. */
  async close(): Promise<void> {
    this.closed = true;
    this.stopListening();
    this.rejectQueue("The pool was closed before this document started");
    const members = [...this.members];
    this.members.clear();
    for (const member of members) {
      member.job?.reject(new SaurioError("render", "The pool was closed during rendering"));
    }
    await Promise.all(members.map((member) => member.thread.stop()));
  }

  /** Lets `await using pool = ...` close the pool for you. */
  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }
}

/**
 * Start a worker pool. Throws on platforms without threads: you asked for
 * parallelism, so losing it quietly would hide a capacity problem.
 */
export function createPool(options: PoolOptions = {}): Promise<WorkerPool> {
  const size = options.size ?? defaultParallelism();
  if (!Number.isInteger(size) || size < 1) {
    return Promise.reject(new SaurioError("runtime", `Invalid pool size: ${size}`));
  }
  return WorkerPool.start(size);
}
