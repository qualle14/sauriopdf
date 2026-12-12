/**
 * The entry point on Cloudflare Workers, chosen by the `workerd` export
 * condition. Workers can't compile WASM at runtime, so the module has to be
 * imported for the bundler to pick up.
 */

import wasm from "../wasm/sauriopdf_core_bg.wasm";
import { useWasm } from "./runtime/wasm.ts";

useWasm(wasm);

export * from "./index.ts";
