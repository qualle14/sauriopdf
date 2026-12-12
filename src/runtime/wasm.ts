/**
 * Loads the WASM core once, on first use, and stands between the library and
 * the core's exports. Callers never have to initialize anything: every public
 * entry point awaits `ensureWasm()`.
 *
 * It also recovers from the core's one unrecoverable failure. A Rust panic, or
 * running out of memory, stops the core in the middle of a call: locks stay
 * taken and memory stays allocated, so that instance can't be trusted again.
 * Every call into the core goes through a guard here that, on such a trap,
 * swaps in a fresh instance and tells whoever keeps state in the core (the
 * registered fonts) to put it back. The call that trapped still fails, but the
 * next render works.
 */

import initCore, * as core from "../../wasm/sauriopdf_core.js";
import { SaurioError } from "../errors.ts";
import { detectRuntime, readBytes } from "./env.ts";

/** What the core can be loaded from. */
export type WasmSource = WebAssembly.Module | BufferSource | Response | URL;

let source: WasmSource | null = null;
let loading: Promise<void> | null = null;

/**
 * Choose where the core loads from. Only platforms that can't read files or
 * fetch from `import.meta.url` need this; call it before the first render.
 */
export function useWasm(wasm: WasmSource): void {
  source = wasm;
}

/** Where the core sits next to this file. `import.meta.url` is empty on Workers. */
async function defaultSource(): Promise<WasmSource> {
  const url = new URL("../../wasm/sauriopdf_core_bg.wasm", import.meta.url);
  if (detectRuntime() === "browser") return url;
  return (await readBytes(url)) as Uint8Array<ArrayBuffer>;
}

async function load(): Promise<void> {
  await initCore({ module_or_path: source ?? (await defaultSource()) });
}

/** Resolve once the core is ready. Safe to call any number of times. */
export function ensureWasm(): Promise<void> {
  loading ??= load().catch((error: unknown) => {
    // A failed load (say, a wrong path) shouldn't poison every later attempt.
    loading = null;
    throw error;
  });
  return loading;
}

// ─── Recovering from a trap ──────────────────────────────────────────────────

let generation = 0;
let restoring = false;
const restorers = new Set<() => void>();

/**
 * Which instance of the core is running, counted from 0. Anything created in
 * the core (a `PdfSession`) belongs to the generation it was made in, and must
 * not be used, or freed, in a later one.
 */
export function coreGeneration(): number {
  return generation;
}

/** Run `restore` after each restart of the core, to put back what it held. */
export function onCoreRestart(restore: () => void): void {
  restorers.add(restore);
}

/**
 * What to throw for something a call into the core threw. A trap restarts
 * the core first and becomes an error that says so; anything else is
 * returned as it came.
 */
export function afterCoreFailure(cause: unknown): unknown {
  if (!(cause instanceof WebAssembly.RuntimeError)) return cause;

  generation++;
  try {
    // This only marks the instance for replacement; the swap happens on the
    // next call into the core. That call has to be one without arguments:
    // wasm-bindgen copies a call's arguments into memory before it swaps,
    // so a string or an array would land in the old instance and be read
    // from the new one. `version()` takes none, and makes the swap happen now.
    core.resetCore();
    core.version();
  } catch {
    // The instance couldn't even take that call. Nothing more can be done.
  }
  // A restorer that traps too must not start this over.
  if (!restoring) {
    restoring = true;
    try {
      for (const restore of restorers) restore();
    } catch {
      // What couldn't be restored fails by itself later: an unknown font, say.
    } finally {
      restoring = false;
    }
  }
  return new SaurioError(
    "render",
    "The PDF core stopped unexpectedly and has been restarted. This document failed, " +
      `but rendering again will work (${cause.message})`,
    { cause },
  );
}

/** `call`, with a trap inside it handled by `afterCoreFailure`. */
function guarded<Call extends (...args: never[]) => unknown>(call: Call): Call {
  const wrapped = (...args: Parameters<Call>): unknown => {
    try {
      return call(...args);
    } catch (cause) {
      throw afterCoreFailure(cause);
    }
  };
  return wrapped as Call;
}

// ─── The core's exports ──────────────────────────────────────────────────────

// Calls on a session are guarded where it's used, in `pipeline/draw.ts`.
export { PdfSession } from "../../wasm/sauriopdf_core.js";

export const coreVersion: typeof core.version = guarded(core.version);
export const measureGaps: typeof core.measureGaps = guarded(core.measureGaps);
export const measureShaped: typeof core.measureShaped = guarded(core.measureShaped);
export const measureText: typeof core.measureText = guarded(core.measureText);
export const registerCoreFont: typeof core.registerFont = guarded(core.registerFont);
export const verticalMetrics: typeof core.verticalMetrics = guarded(core.verticalMetrics);
