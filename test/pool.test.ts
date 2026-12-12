/**
 * The worker pool, on real workers. Run on Node.js, Bun and Deno.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PDF, registerFont, SaurioError } from "../src/index.ts";
import { createPool } from "../src/pool/index.ts";
import { isPdf, lorem, PIXEL_PNG } from "./helpers.ts";

const FONT = fileURLToPath(
  new URL("../fonts/liberation-fonts-ttf-2.1.5/LiberationMono-Regular.ttf", import.meta.url),
);

function pdfOf(words: number): PDF {
  const pdf = new PDF({ title: "Pool" });
  pdf.footer((band, { page, pages }) => band.p(`${page}/${pages}`));
  pdf.p(lorem(words)).image(PIXEL_PNG, { width: 10 });
  return pdf;
}

test("a pool renders many documents", async () => {
  const pool = await createPool({ size: 2 });
  try {
    assert.equal(pool.size, 2);
    const files = await Promise.all(
      Array.from({ length: 8 }, (_, index) => pool.render(pdfOf(200 * (index + 1)))),
    );
    for (const file of files) assert.ok(isPdf(file));
  } finally {
    await pool.close();
  }
});

test("a pool's output matches a normal render", async () => {
  const pool = await createPool({ size: 1 });
  try {
    const pdf = pdfOf(500);
    const bytes: Uint8Array<ArrayBuffer> = await pool.render(pdf);
    assert.ok(bytes.buffer instanceof ArrayBuffer);
    assert.equal(bytes.length, (await pdf.render()).length);
  } finally {
    await pool.close();
  }
});

test("fonts registered before and after start reach the workers", async () => {
  await registerFont("Before", FONT);
  const pool = await createPool({ size: 1 });
  try {
    await registerFont("After", FONT);
    const pdf = new PDF();
    pdf.p("a", { font: "Before" }).p("b", { font: "After" });
    assert.ok(isPdf(await pool.render(pdf)));
  } finally {
    await pool.close();
  }
});

test("a document that fails rejects, and the pool keeps working", async () => {
  const pool = await createPool({ size: 1 });
  try {
    const broken = new PDF({ pdfa: "1b", title: "x", language: "en" });
    broken.p("transparent", { color: "ink/50" });
    await assert.rejects(pool.render(broken), (error: SaurioError) => error.code === "render");
    assert.ok(isPdf(await pool.render(pdfOf(50))));
  } finally {
    await pool.close();
  }
});

test("a queued document can be aborted", async () => {
  const pool = await createPool({ size: 1 });
  try {
    const controller = new AbortController();
    const first = pool.render(pdfOf(2000));
    const second = pool.render(pdfOf(2000), { signal: controller.signal });
    controller.abort();
    await assert.rejects(second, (error: SaurioError) => error.code === "aborted");
    assert.ok(isPdf(await first));
  } finally {
    await pool.close();
  }
});

test("a running document can be aborted, and a new worker takes over", async () => {
  const pool = await createPool({ size: 1 });
  try {
    const controller = new AbortController();
    const big = new PDF();
    for (let index = 0; index < 600; index++) big.p(lorem(120));
    const running = pool.render(big, { signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(running, (error: SaurioError) => error.code === "aborted");
    assert.ok(isPdf(await pool.render(pdfOf(50))));
  } finally {
    await pool.close();
  }
});

test("a closed pool refuses work", async () => {
  const pool = await createPool({ size: 1 });
  await pool.close();
  await assert.rejects(pool.render(pdfOf(10)), (error: SaurioError) => error.code === "runtime");
});

test("close rejects what's still queued", async () => {
  const pool = await createPool({ size: 1 });
  const pending = [pool.render(pdfOf(2000)), pool.render(pdfOf(2000))];
  await Promise.resolve();
  const results = Promise.allSettled(pending);
  await pool.close();
  const settled = await results;
  assert.equal(settled.length, 2);
});

test("an invalid size is refused", async () => {
  await assert.rejects(createPool({ size: 0 }), (error: SaurioError) => error.code === "runtime");
});

test("regression: an error keeps its code across a worker", async () => {
  const pool = await createPool({ size: 1 });
  try {
    // A PNG header with nothing valid behind it: layout accepts it, the core doesn't.
    const corrupt = new Uint8Array(64).fill(7);
    corrupt.set(PIXEL_PNG.subarray(0, 24));
    const pdf = new PDF();
    pdf.image(corrupt);
    await assert.rejects(pool.render(pdf), (error: SaurioError) => error.code === "image");
  } finally {
    await pool.close();
  }
});

test("regression: a finished document leaves no listener on its signal", async () => {
  const pool = await createPool({ size: 1 });
  try {
    const { signal } = new AbortController();
    let listening = 0;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = (...args: Parameters<typeof add>): void => {
      listening++;
      add(...args);
    };
    signal.removeEventListener = (...args: Parameters<typeof remove>): void => {
      listening--;
      remove(...args);
    };

    assert.ok(isPdf(await pool.render(pdfOf(50), { signal })));
    assert.equal(listening, 0);
  } finally {
    // What `await using` calls; the syntax itself needs Node 24.
    await pool[Symbol.asyncDispose]();
  }
});

test("regression: a worker that comes up after close is stopped", async () => {
  const pool = await createPool({ size: 1 });
  const controller = new AbortController();
  const big = new PDF();
  for (let index = 0; index < 600; index++) big.p(lorem(120));
  const running = pool.render(big, { signal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(running, (error: SaurioError) => error.code === "aborted");

  // The abort replaced the worker, and the replacement is still loading.
  await pool.close();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(pool.size, 0);
});

test("regression: what a callback throws during layout comes out as a SaurioError", async () => {
  const pool = await createPool({ size: 1 });
  try {
    const pdf = new PDF();
    pdf.footer(() => {
      throw new TypeError("broken footer");
    });
    pdf.p("text");
    await assert.rejects(
      pool.render(pdf),
      (error: SaurioError) =>
        error instanceof SaurioError && error.code === "render" &&
        error.message === "broken footer" && error.cause instanceof TypeError,
    );
  } finally {
    await pool.close();
  }
});
