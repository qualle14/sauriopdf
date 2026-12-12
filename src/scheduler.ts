/**
 * The cooperative scheduler: a tiny operating system for one JavaScript thread.
 *
 * Every piece of work (layout, drawing) is a generator that yields at safe
 * points. Tasks take turns one step at a time, and the scheduler hands the
 * thread back to the event loop once a time budget runs out. Several documents
 * therefore advance together, and a server stays responsive while they do.
 * This buys fairness, not extra CPU: the work takes the same total time.
 *
 * A step that yields a promise parks its task until the promise settles, which
 * is how layout awaits an image without blocking other tasks.
 */

import { SaurioError } from "./errors.ts";
import { detectRuntime } from "./runtime/env.ts";

/** What a step yields: nothing to keep going, a promise to wait for it. */
export type Step = void | Promise<unknown>;

/** Resumable work that eventually returns `T`. */
export type Work<T> = Generator<Step, T, void>;

/** Options for one piece of scheduled work. */
export interface RunOptions {
  /** Cancels the work. The returned promise rejects with code `"aborted"`. */
  readonly signal?: AbortSignal;
}

/** How long tasks may hold the thread before the event loop gets a turn. */
const BUDGET_MS = 4;

/**
 * Steps per turn where the clock can't measure the budget. Cloudflare Workers
 * stop `performance.now()` while code runs (a Spectre defense), so the budget
 * above never runs out there. A step takes ~0.05-0.15ms in layout and ~0.8ms
 * when it draws a page (measured on Node), so 16 steps hold the thread ~1-2ms
 * in layout and ~13ms while drawing.
 */
const STEPS_WITHOUT_CLOCK = 16;

/** How the scheduler decides that a turn is over. */
interface SchedulerOptions {
  /** End a turn after this many steps, whatever the clock says. */
  readonly maxSteps?: number;
}

interface Task {
  /** Run one step, then re-queue, park or settle the task. */
  advance(): void;
}

// ─── Yielding to the event loop ──────────────────────────────────────────────

type Macrotask = () => Promise<void>;

/** Picks the fastest way to let the event loop run. */
function createMacrotask(): Macrotask {
  // `setTimeout` is clamped in browsers, and `setImmediate` doesn't exist there.
  if (typeof setImmediate === "function") {
    return () => new Promise((resolve) => setImmediate(resolve));
  }
  // Where the browser has it, `scheduler.yield()` resumes ahead of other
  // queued tasks, so a render isn't starved by a busy page. Safari doesn't.
  const native = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (detectRuntime() === "browser" && typeof native?.yield === "function") {
    return () => (native.yield as () => Promise<void>)();
  }
  if (detectRuntime() === "browser" && typeof MessageChannel === "function") {
    const channel = new MessageChannel();
    const waiting: (() => void)[] = [];
    channel.port1.onmessage = () => waiting.shift()?.();
    return () =>
      new Promise((resolve) => {
        waiting.push(resolve);
        channel.port2.postMessage(null);
      });
  }
  return () => new Promise((resolve) => setTimeout(resolve, 0));
}

// ─── Scheduler ───────────────────────────────────────────────────────────────

/** @internal Exported for the tests; the library uses `schedule()`. */
export class Scheduler {
  private readonly nextMacrotask: Macrotask = createMacrotask();
  private readonly maxSteps: number;
  private ready: Task[] = [];
  private running = false;

  constructor(options: SchedulerOptions = {}) {
    this.maxSteps = options.maxSteps ?? Number.POSITIVE_INFINITY;
  }

  run<T>(work: Work<T>, options?: RunOptions): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const signal = options?.signal;
      // Waiting for a promise. Whichever comes first wakes the task, once:
      // the promise settling, or the signal, so that an abort doesn't have
      // to sit out a slow download.
      let parked = false;
      const wake = (): void => {
        if (!parked) return;
        parked = false;
        this.enqueue(task);
      };
      // A signal can outlive this work by a long way (one per server, say).
      const settled = (): void => signal?.removeEventListener("abort", wake);

      const task: Task = {
        advance: (): void => {
          try {
            if (signal?.aborted === true) {
              settled();
              work.return(undefined as never);
              reject(abortError(signal));
              return;
            }
            const step = work.next();
            if (step.done === true) {
              settled();
              resolve(step.value);
            } else if (step.value instanceof Promise) {
              parked = true;
              step.value.then(wake, wake);
            } else {
              this.ready.push(task);
            }
          } catch (error) {
            settled();
            reject(error);
          }
        },
      };

      signal?.addEventListener("abort", wake);
      this.enqueue(task);
    });
  }

  private enqueue(task: Task): void {
    this.ready.push(task);
    if (!this.running) {
      this.running = true;
      // Not now: whoever is scheduling may have more to add, and every task
      // should get its turn from the first step.
      queueMicrotask(() => void this.loop());
    }
  }

  private async loop(): Promise<void> {
    while (this.ready.length > 0) {
      const deadline = performance.now() + BUDGET_MS;
      // Rebuilt each pass: a task re-queues itself, so this is round-robin.
      let turn = this.ready;
      let next = 0;
      let steps = 0;
      this.ready = [];

      // The clock is read after every step, not every pass: with a hundred
      // tasks, one pass alone would hold the thread for a hundred steps.
      do {
        if (next === turn.length) {
          turn = this.ready;
          next = 0;
          this.ready = [];
        }
        turn[next++]?.advance();
        steps++;
      } while (
        (next < turn.length || this.ready.length > 0) &&
        steps < this.maxSteps &&
        performance.now() < deadline
      );

      // Whoever didn't get a step this pass goes first after the pause.
      if (next < turn.length) this.ready = [...turn.slice(next), ...this.ready];
      if (this.ready.length > 0) await this.nextMacrotask();
    }
    this.running = false;
  }
}

function abortError(signal: AbortSignal): SaurioError {
  return new SaurioError("aborted", "Rendering was aborted", { cause: signal.reason });
}

// ─── Entry point ─────────────────────────────────────────────────────────────

const shared = new Scheduler();

/**
 * Run work on the shared scheduler. On Cloudflare Workers each call gets its
 * own: a request can't be resumed from another request's context, so tasks
 * from different requests must not share a loop. Turns there are counted in
 * steps, since the clock stands still while code runs, so other requests in
 * the same isolate still get the thread during a long render.
 */
export function schedule<T>(work: Work<T>, options?: RunOptions): Promise<T> {
  const scheduler =
    detectRuntime() === "workerd" ? new Scheduler({ maxSteps: STEPS_WITHOUT_CLOCK }) : shared;
  return scheduler.run(work, options);
}

/** Check a signal before work starts. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw abortError(signal);
}
