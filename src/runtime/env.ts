/**
 * Everything that differs between runtimes, so no other file has to ask.
 */

import { SaurioError } from "../errors.ts";

/** The JavaScript runtimes SaurioPDF knows about. */
export type Runtime = "node" | "bun" | "deno" | "workerd" | "browser";

interface RuntimeGlobals {
  readonly Deno?: unknown;
  readonly Bun?: unknown;
  readonly process?: { readonly versions?: { readonly node?: string } };
  readonly navigator?: { readonly userAgent?: string };
}

/** Which runtime this code is running on. */
export function detectRuntime(): Runtime {
  const scope = globalThis as RuntimeGlobals;
  if (scope.Deno !== undefined) return "deno";
  if (scope.Bun !== undefined) return "bun";
  // Workers can expose `process` through `nodejs_compat`, so check them first.
  if (scope.navigator?.userAgent === "Cloudflare-Workers") return "workerd";
  if (scope.process?.versions?.node !== undefined) return "node";
  return "browser";
}

/** Whether this runtime has a filesystem to read from and write to. */
function hasFilesystem(runtime: Runtime): boolean {
  return runtime === "node" || runtime === "bun" || runtime === "deno";
}

/** How `readBytes()` accepts a location. */
export type ResourcePath = string | URL;

function isWebUrl(path: ResourcePath): boolean {
  return /^https?:/i.test(String(path));
}

// Node's modules are imported where they're used, and only on runtimes that
// have them. The comments inside those `import()` calls tell webpack and Vite
// to leave them alone: a browser bundle never reaches them, and webpack
// refuses to build a `node:` import it thinks it has to resolve.

/** Read a local path or fetch a URL. `signal` cancels the read. */
export async function readBytes(path: ResourcePath, signal?: AbortSignal): Promise<Uint8Array> {
  const options = signal === undefined ? {} : { signal };
  if (isWebUrl(path) || !hasFilesystem(detectRuntime())) {
    const response = await fetch(path, options);
    if (!response.ok) {
      throw new SaurioError("runtime", `Failed to fetch ${String(path)}: HTTP ${response.status}`);
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  const { readFile } = await import(/* webpackIgnore: true */ /* @vite-ignore */ "node:fs/promises");
  const bytes = await readFile(path, options);
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Write a file. Throws on runtimes without a filesystem. */
export async function writeBytes(path: ResourcePath, bytes: Uint8Array): Promise<void> {
  const runtime = detectRuntime();
  if (!hasFilesystem(runtime)) {
    throw new SaurioError(
      "runtime",
      `save() needs a filesystem, which ${runtime} doesn't have; use render() or response()`,
    );
  }
  const { writeFile } = await import(/* webpackIgnore: true */ /* @vite-ignore */ "node:fs/promises");
  await writeFile(path, bytes);
}

/** A number of workers that suits this machine. */
export function defaultParallelism(): number {
  const cores = (globalThis as { navigator?: { hardwareConcurrency?: number } })
    .navigator?.hardwareConcurrency;
  return Math.max(1, (cores ?? 2) - 1);
}
