/**
 * Font registration. Registrations are kept here as well as in WASM because
 * every worker has its own WASM instance and needs the same fonts, and
 * because a core that had to be restarted starts without any.
 */

import { SaurioError, messageOf } from "./errors.ts";
import { forgetFontMetrics } from "./layout/metrics.ts";
import { type ResourcePath, readBytes } from "./runtime/env.ts";
import { ensureWasm, onCoreRestart, registerCoreFont } from "./runtime/wasm.ts";

/** A font file: its bytes, a path, or a URL. */
export type FontSource = Uint8Array | ArrayBuffer | ResourcePath;

/** The files of a family. Missing styles fall back to `regular`. */
export interface FontFiles {
  readonly regular: FontSource;
  readonly bold?: FontSource;
  readonly italic?: FontSource;
  readonly boldItalic?: FontSource;
}

/** One font file as registered, ready to send to a worker. */
export interface FontRegistration {
  readonly family: string;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly bytes: Uint8Array;
}

const registrations: FontRegistration[] = [];
const listeners = new Set<(font: FontRegistration) => void>();

async function toBytes(source: FontSource): Promise<Uint8Array> {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  return readBytes(source);
}

// A restarted core has lost its fonts. The metrics layout cached for them
// still hold, since the same files go back in.
onCoreRestart(() => {
  for (const font of registrations) {
    registerCoreFont(font.family, font.bold, font.italic, font.bytes);
  }
});

/** Register one font file in this thread's core, and remember it. */
export function installFont(font: FontRegistration): void {
  try {
    registerCoreFont(font.family, font.bold, font.italic, font.bytes);
  } catch (cause) {
    throw new SaurioError("font", messageOf(cause), { cause });
  }
  const index = registrations.findIndex((known) =>
    known.family === font.family && known.bold === font.bold && known.italic === font.italic
  );
  if (index === -1) registrations.push(font);
  else registrations[index] = font;

  forgetFontMetrics(font.family);
  for (const listener of listeners) listener(font);
}

/**
 * Make a font family available by name, process-wide and in every worker.
 * Registering a name again replaces it.
 *
 * @example
 * ```ts
 * await registerFont("Inter", { regular: "./Inter.ttf", bold: "./Inter-Bold.ttf" });
 * await registerFont("Logo", "./logo-font.ttf");
 * ```
 */
export async function registerFont(
  family: string,
  files: FontFiles | FontSource,
): Promise<void> {
  await ensureWasm();
  const set: FontFiles = isFontFiles(files) ? files : { regular: files };

  const variants = [
    { source: set.regular, bold: false, italic: false },
    { source: set.bold, bold: true, italic: false },
    { source: set.italic, bold: false, italic: true },
    { source: set.boldItalic, bold: true, italic: true },
  ];
  for (const { source, bold, italic } of variants) {
    if (source !== undefined) {
      installFont({ family, bold, italic, bytes: await toBytes(source) });
    }
  }
}

function isFontFiles(files: FontFiles | FontSource): files is FontFiles {
  return typeof files === "object" && "regular" in files;
}

/** Every font registered so far. */
export function registeredFonts(): readonly FontRegistration[] {
  return registrations;
}

/** Hear about future registrations. Returns a function that stops listening. */
export function onFontRegistered(listener: (font: FontRegistration) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
