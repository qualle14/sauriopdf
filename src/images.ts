/**
 * Image loading for a render: reads each source once, stores each distinct
 * image once, and finds its size from the file header without decoding it.
 */

import { SaurioError } from "./errors.ts";
import { type ResourcePath, readBytes } from "./runtime/env.ts";
import type { Work } from "./scheduler.ts";

/** An image: its bytes, a path, or a URL. */
export type ImageSource = Uint8Array | ArrayBuffer | ResourcePath;

/** Pixel dimensions as the image is meant to be seen. */
export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

/** An image stored in a document. */
export interface StoredImage extends ImageSize {
  readonly index: number;
}

// ─── Header sniffing ─────────────────────────────────────────────────────────

const byteAt = (data: Uint8Array, index: number): number => data[index] ?? 0;

function startsWith(data: Uint8Array, signature: readonly number[], at = 0): boolean {
  return signature.every((byte, index) => data[at + index] === byte);
}

const PNG = [0x89, 0x50, 0x4e, 0x47];
const JPEG = [0xff, 0xd8];
const GIF = [0x47, 0x49, 0x46];
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];
const EXIF = [0x45, 0x78, 0x69, 0x66, 0, 0];

const big16 = (d: Uint8Array, i: number): number => (byteAt(d, i) << 8) | byteAt(d, i + 1);
const little16 = (d: Uint8Array, i: number): number => byteAt(d, i) | (byteAt(d, i + 1) << 8);
const big32 = (d: Uint8Array, i: number): number => ((big16(d, i) << 16) | big16(d, i + 2)) >>> 0;
const little24 = (d: Uint8Array, i: number): number => little16(d, i) | (byteAt(d, i + 2) << 16);

/** Tag 0x0112 (Orientation) from a TIFF header, or 1. */
function tiffOrientation(tiff: Uint8Array): number {
  // "II" or "MM". Anything else isn't a TIFF header, and the core, which
  // draws the image, reads it as upright too.
  const order = byteAt(tiff, 0);
  if ((order !== 0x49 && order !== 0x4d) || byteAt(tiff, 1) !== order) return 1;
  const littleEndian = order === 0x49;
  const read16 = littleEndian ? little16 : big16;
  const read32 = (at: number): number =>
    littleEndian ? ((read16(tiff, at + 2) << 16) | read16(tiff, at)) >>> 0 : big32(tiff, at);

  const directory = read32(4);
  const entries = read16(tiff, directory);
  for (let entry = 0; entry < entries; entry++) {
    const at = directory + 2 + entry * 12;
    if (at + 10 > tiff.length) return 1;
    if (read16(tiff, at) === 0x0112) {
      const value = read16(tiff, at + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

/** Mirrors `jpeg_orientation()` in `core/src/image.rs`. */
function jpegOrientation(data: Uint8Array): number {
  let at = 2;
  while (at + 4 <= data.length && data[at] === 0xff) {
    const marker = byteAt(data, at + 1);
    if (marker === 0xff) {
      at += 1; // fill byte
      continue;
    }
    if (marker === 0xda || marker === 0xd9) break; // no metadata past start of scan
    const length = big16(data, at + 2);
    if (marker === 0xe1 && startsWith(data, EXIF, at + 4)) {
      return tiffOrientation(data.subarray(at + 10, at + 2 + length));
    }
    at += 2 + length;
  }
  return 1;
}

function isStartOfFrame(marker: number): boolean {
  return (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
}

function jpegSize(data: Uint8Array): ImageSize | null {
  let at = 2;
  while (at + 8 < data.length && data[at] === 0xff) {
    if (isStartOfFrame(byteAt(data, at + 1))) {
      const height = big16(data, at + 5);
      const width = big16(data, at + 7);
      // Orientations 5–8 turn the image 90°: phones store portrait photos sideways.
      return jpegOrientation(data) >= 5 ? { width: height, height: width } : { width, height };
    }
    at += 2 + big16(data, at + 2);
  }
  return null;
}

function webpSize(data: Uint8Array): ImageSize | null {
  const chunk = String.fromCharCode(...data.subarray(12, 16));
  if (chunk === "VP8 " && startsWith(data, [0x9d, 0x01, 0x2a], 23)) {
    return { width: little16(data, 26) & 0x3fff, height: little16(data, 28) & 0x3fff };
  }
  if (chunk === "VP8L" && data[20] === 0x2f) {
    const bits = (little16(data, 23) * 0x10000 + little16(data, 21)) >>> 0;
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X") {
    return { width: little24(data, 24) + 1, height: little24(data, 27) + 1 };
  }
  return null;
}

/**
 * An image's displayed size, read from its header. A JPEG whose EXIF
 * orientation turns it 90° reports the rotated size. Returns `null` for
 * anything that isn't a readable PNG, JPEG, GIF or WebP.
 */
export function imageSize(data: Uint8Array): ImageSize | null {
  if (startsWith(data, PNG) && data.length >= 24) {
    return { width: big32(data, 16), height: big32(data, 20) };
  }
  if (startsWith(data, JPEG)) return jpegSize(data);
  if (startsWith(data, GIF) && data.length >= 10) {
    return { width: little16(data, 6), height: little16(data, 8) };
  }
  if (startsWith(data, RIFF) && startsWith(data, WEBP, 8) && data.length >= 30) {
    return webpSize(data);
  }
  return null;
}

// ─── Image table ─────────────────────────────────────────────────────────────

/**
 * The most pixels an image may have unless the document says otherwise. The
 * core decodes PNG, GIF and WebP to raw pixels, four bytes each, so a small
 * file that claims an enormous size could exhaust the memory of the WASM
 * instance. This is far above any photo and far below that.
 */
export const DEFAULT_MAX_IMAGE_PIXELS = 100_000_000;

/** Sample positions for the content key: enough to separate real images. */
const KEY_SAMPLES = 64;

function contentKey(data: Uint8Array): string {
  const stride = Math.max(1, Math.floor(data.length / KEY_SAMPLES));
  let hash = 2166136261;
  for (let at = 0; at < data.length; at += stride) {
    hash = Math.imul(hash ^ byteAt(data, at), 16777619);
  }
  return `${data.length}:${hash >>> 0}`;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  // The usual repeat is the very same array (a logo in a header, stored once
  // per page), or a new view of the same buffer. Neither needs a comparison.
  if (a === b || (a.buffer === b.buffer && a.byteOffset === b.byteOffset)) return true;
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

/**
 * The images of one render. A logo in a header is laid out once per page, and
 * this is what makes it travel to the core only once.
 */
export class ImageTable {
  readonly images: Uint8Array[] = [];
  private readonly stored = new Map<string, StoredImage[]>();
  private readonly loading = new Map<string, Promise<StoredImage>>();
  private readonly maxPixels: number;
  /** Cancels reads still under way when the render is aborted. */
  private readonly signal: AbortSignal | undefined;

  constructor(maxPixels: number = DEFAULT_MAX_IMAGE_PIXELS, signal?: AbortSignal) {
    this.maxPixels = maxPixels;
    this.signal = signal;
  }

  private store(data: Uint8Array): StoredImage {
    const size = imageSize(data);
    if (size === null || size.width === 0 || size.height === 0) {
      throw new SaurioError("image", "Unsupported image: expected PNG, JPEG, GIF or WebP");
    }
    if (size.width * size.height > this.maxPixels) {
      throw new SaurioError(
        "image",
        `An image of ${size.width}×${size.height} pixels is over the limit of ` +
          `${this.maxPixels} pixels. Raise { maxImagePixels } if it's meant to be this large.`,
      );
    }

    const key = contentKey(data);
    const bucket = this.stored.get(key) ?? [];
    const known = bucket.find((image) => {
      const bytes = this.images[image.index];
      return bytes !== undefined && sameBytes(bytes, data);
    });
    if (known !== undefined) return known;

    const image = { ...size, index: this.images.push(data) - 1 };
    this.stored.set(key, [...bucket, image]);
    return image;
  }

  private read(path: ResourcePath): Promise<StoredImage> {
    const key = String(path);
    let pending = this.loading.get(key);
    if (pending === undefined) {
      pending = readBytes(path, this.signal).then((bytes) => this.store(bytes));
      this.loading.set(key, pending);
    }
    return pending;
  }

  /** Store an image, parking the task while a path or URL is read. */
  *load(source: ImageSource): Work<StoredImage> {
    if (source instanceof Uint8Array) return this.store(source);
    if (source instanceof ArrayBuffer) return this.store(new Uint8Array(source));

    // The scheduler only waits for a yielded promise, so the result comes back
    // through this holder.
    const result: { image?: StoredImage; failure?: unknown } = {};
    yield this.read(source).then(
      (image) => (result.image = image),
      (failure: unknown) => (result.failure = failure),
    );
    if (result.image === undefined) throw result.failure;
    return result.image;
  }
}
