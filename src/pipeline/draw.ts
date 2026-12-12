/**
 * Drawing a prepared document through the core, one call per step. Runs on the
 * scheduler on the main thread, and straight through inside a pool worker.
 */

import { SaurioError } from "../errors.ts";
import type { PreparedDocument } from "../protocol.ts";
import { afterCoreFailure, coreGeneration, PdfSession } from "../runtime/wasm.ts";
import type { Work } from "../scheduler.ts";

/** Feed a prepared document to a new session and return the PDF bytes. */
export function* drawDocument(prepared: PreparedDocument): Work<Uint8Array<ArrayBuffer>> {
  // A session lives in the instance of the core that made it. If the core is
  // restarted while this document is between two steps (another document made
  // it panic), the session is gone, and must not be used or freed in the new
  // instance, where its address means something else.
  const generation = coreGeneration();
  const restarted = (): boolean => coreGeneration() !== generation;
  let session: PdfSession | null = null;

  try {
    session = new PdfSession(prepared.config);
    for (const image of prepared.images) {
      if (restarted()) throw interrupted();
      session.addImage(image);
      yield;
    }
    for (const page of prepared.pages) {
      if (restarted()) throw interrupted();
      session.addPage(page);
      yield;
    }
    if (restarted()) throw interrupted();
    return session.finish();
  } catch (cause) {
    throw afterCoreFailure(cause);
  } finally {
    if (session !== null && !restarted()) session.free();
  }
}

function interrupted(): SaurioError {
  return new SaurioError(
    "render",
    "The PDF core was restarted while this document was being drawn, after another " +
      "document made it stop. Rendering again will work.",
  );
}
