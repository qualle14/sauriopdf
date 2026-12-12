/**
 * What the pool and its workers say to each other.
 */

import type { ErrorCode } from "../errors.ts";
import type { FontRegistration } from "../fonts.ts";
import type { PreparedDocument } from "../protocol.ts";

/** From the pool to a worker. */
export type ToWorker =
  | { readonly type: "font"; readonly font: FontRegistration }
  | { readonly type: "draw"; readonly id: number; readonly document: PreparedDocument };

/** From a worker to the pool. */
export type FromWorker =
  | { readonly type: "ready" }
  | { readonly type: "done"; readonly id: number; readonly bytes: Uint8Array<ArrayBuffer> }
  | {
    readonly type: "failed";
    readonly id: number;
    readonly code: ErrorCode;
    readonly message: string;
  };
