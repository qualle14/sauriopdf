/**
 * The scheduler's promises: documents take turns, the event loop stays free,
 * and aborted work stops.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { PDF, SaurioError } from "../src/index.ts";
import { schedule, Scheduler, type Work } from "../src/scheduler.ts";
import { isPdf, lorem } from "./helpers.ts";

function bigDocument(): PDF {
  const pdf = new PDF();
  for (let index = 0; index < 400; index++) pdf.p(lorem(120));
  return pdf;
}

test("a small document overtakes a big one started first", async () => {
  const finished: string[] = [];
  const big = bigDocument().render().then(() => finished.push("big"));
  const small = new PDF().p("small").render().then(() => finished.push("small"));
  await Promise.all([big, small]);
  assert.deepEqual(finished, ["small", "big"]);
});

test("timers keep firing during a long render", async () => {
  await bigDocument().render(); // warm the JIT so this measures slicing, not compilation

  let worst = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last);
    last = now;
  }, 1);

  await bigDocument().render();
  clearInterval(timer);
  assert.ok(worst < 60, `the event loop stalled for ${worst.toFixed(1)}ms`);
});

test("tasks advance in turns", async () => {
  const order: string[] = [];
  function* task(name: string): Work<void> {
    for (let step = 0; step < 3; step++) {
      order.push(name);
      yield;
    }
  }
  await Promise.all([schedule(task("a")), schedule(task("b"))]);
  assert.deepEqual(order, ["a", "b", "a", "b", "a", "b"]);
});

test("a parked task lets others run", async () => {
  const order: string[] = [];
  function* waits(): Work<void> {
    yield new Promise((resolve) => setTimeout(resolve, 5));
    order.push("slow");
  }
  function* quick(): Work<void> {
    order.push("quick");
    yield;
  }
  await Promise.all([schedule(waits()), schedule(quick())]);
  assert.deepEqual(order, ["quick", "slow"]);
});

test("an exception rejects only its own task", async () => {
  function* fails(): Work<void> {
    yield;
    throw new Error("boom");
  }
  const ok = new PDF().p("fine").render();
  await assert.rejects(schedule(fails()), /boom/);
  assert.ok(isPdf(await ok));
});

test("aborting stops a render and runs its cleanup", async () => {
  const controller = new AbortController();
  let cleaned = false;
  function* cancellable(): Work<void> {
    try {
      for (;;) yield;
    } finally {
      cleaned = true;
    }
  }
  const running = schedule(cancellable(), { signal: controller.signal });
  setTimeout(() => controller.abort(), 1);
  await assert.rejects(running, (error: SaurioError) => error.code === "aborted");
  assert.equal(cleaned, true);
});

test("an already aborted signal never starts", async () => {
  await assert.rejects(
    new PDF().render({ signal: AbortSignal.abort() }),
    (error: SaurioError) => error.code === "aborted",
  );
});

test("regression: many waiting tasks don't stretch the time the thread is held", async () => {
  // Each step burns a millisecond. A hundred tasks used to get a step each
  // before anyone looked at the clock: a hundred milliseconds per pass.
  const STEP_MS = 1;
  function* busy(): Work<void> {
    for (let step = 0; step < 4; step++) {
      const until = performance.now() + STEP_MS;
      while (performance.now() < until);
      yield;
    }
  }

  let worst = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last);
    last = now;
  }, 1);
  try {
    await Promise.all(Array.from({ length: 100 }, () => schedule(busy())));
  } finally {
    clearInterval(timer);
  }
  assert.ok(worst < 50, `the event loop waited ${worst.toFixed(0)}ms`);
});

test("regression: aborting doesn't wait for what the work is waiting for", async () => {
  const controller = new AbortController();
  let cleaned = false;
  function* waiting(): Work<void> {
    try {
      // A download that never ends.
      yield new Promise(() => {});
    } finally {
      cleaned = true;
    }
  }
  const running = schedule(waiting(), { signal: controller.signal });
  setTimeout(() => controller.abort(), 1);
  await assert.rejects(running, (error: SaurioError) => error.code === "aborted");
  assert.equal(cleaned, true);
});

test("regression: a clock that stands still doesn't hold the thread for the whole run", async () => {
  // Cloudflare Workers stop `performance.now()` while code runs, so the time
  // budget never ran out there: a render held the isolate until it finished.
  const clock = performance.now.bind(performance);
  let timerFired = false;
  let firedBeforeDone = false;
  function* busy(): Work<void> {
    // 200 steps of 0.25ms by the real clock: ~50ms, past any timer's resolution.
    for (let step = 0; step < 200; step++) {
      const until = clock() + 0.25;
      while (clock() < until);
      yield;
    }
    firedBeforeDone = timerFired;
  }

  const frozen = clock();
  const realNow = Object.getOwnPropertyDescriptor(performance, "now");
  Object.defineProperty(performance, "now", { value: () => frozen, configurable: true });
  try {
    setTimeout(() => (timerFired = true), 0);
    await new Scheduler({ maxSteps: 16 }).run(busy());
    assert.equal(firedBeforeDone, true, "the event loop never got a turn");
  } finally {
    if (realNow === undefined) Reflect.deleteProperty(performance, "now");
    else Object.defineProperty(performance, "now", realNow);
  }
});
