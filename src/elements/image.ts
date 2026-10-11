/**
 * Image builder — embeds PNG/JPEG/GIF/WebP bytes, plus `imageSize()` to read
 * an image's displayed dimensions from its header without decoding it.
 */

import type { Buildable, ImageDimensions, RawElement } from "../types.ts";

// ─── Base64 encoding ─────────────────────────────────────────────────────────

/**
 * Encode a Uint8Array to a base64 string. Uses the runtime's native encoder
 * when there is one (`Uint8Array.prototype.toBase64` in Deno and recent
 * browsers, `Buffer` in Node.js / Bun) — ~100x faster than building a binary
 * string, which took ~350ms for an 8MB image.
 */
function toBase64(data: Uint8Array): string {
  const native = (data as Uint8Array & { toBase64?: () => string }).toBase64;
  if (typeof native === "function") return native.call(data);

  // deno-lint-ignore no-explicit-any
  const NodeBuffer = (globalThis as any).Buffer;
  if (NodeBuffer !== undefined) {
    return NodeBuffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");
  }

  // Fallback: chunked so `String.fromCharCode` never gets too many arguments.
  let binary = "";
  for (let i = 0; i < data.length; i += 0x8000) {
    binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

// ─── Dimension sniffing ──────────────────────────────────────────────────────

/**
 * Read an image's displayed pixel dimensions (PNG, JPEG, GIF or WebP) from its
 * header, without decoding it. For a JPEG with an EXIF orientation that turns
 * it 90° (most portrait phone photos) width and height come back swapped, i.e.
 * as the photo is meant to be seen — the renderer rotates it the same way.
 * Returns `null` for unknown formats or truncated data.
 *
 * @example
 * ```ts
 * const dims = imageSize(pngBytes);
 * if (dims) console.log(dims.width, dims.height);
 * ```
 */
export function imageSize(data: Uint8Array): ImageDimensions | null {
  // PNG: signature is \x89PNG\r\n\x1a\n (8 bytes), followed by IHDR chunk.
  // IHDR layout: 4B length | 4B "IHDR" | 4B width | 4B height | ...
  if (
    data.length >= 24 &&
    data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47
  ) {
    const w = ((data[16] << 24) | (data[17] << 16) | (data[18] << 8) | data[19]) >>> 0;
    const h = ((data[20] << 24) | (data[21] << 16) | (data[22] << 8) | data[23]) >>> 0;
    return { width: w, height: h };
  }

  // JPEG: starts with FF D8; scan for SOF markers.
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
    let i = 2;
    while (i < data.length - 8) {
      if (data[i] !== 0xff) break;
      const marker = data[i + 1];
      // SOF0–SOF3, SOF5–SOF7, SOF9–SOF11, SOF13–SOF15 (exclude DHT=C4, JPG=C8)
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        // [FF marker][2B segment len][1B precision][2B height][2B width]
        const h = (data[i + 5] << 8) | data[i + 6];
        const w = (data[i + 7] << 8) | data[i + 8];
        const rotated = jpegOrientation(data) >= 5;
        return rotated ? { width: h, height: w } : { width: w, height: h };
      }
      const segLen = (data[i + 2] << 8) | data[i + 3];
      i += 2 + segLen;
    }
  }

  // GIF: "GIF87a" or "GIF89a", then the logical screen width/height (16-bit LE).
  if (data.length >= 10 && data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46) {
    return { width: data[6] | (data[7] << 8), height: data[8] | (data[9] << 8) };
  }

  // WebP: RIFF....WEBP, three sub-formats (VP8, VP8L, VP8X).
  if (
    data.length >= 30 &&
    data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46 &&
    data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50
  ) {
    const cc = String.fromCharCode(data[12], data[13], data[14], data[15]);
    if (cc === "VP8 ") {
      // Lossy: magic 9D 01 2A at offset 23; width/height at 26-29 (14-bit LE)
      if (data[23] === 0x9d && data[24] === 0x01 && data[25] === 0x2a) {
        const w = ((data[27] << 8) | data[26]) & 0x3fff;
        const h = ((data[29] << 8) | data[28]) & 0x3fff;
        return { width: w, height: h };
      }
    } else if (cc === "VP8L") {
      // Lossless: signature 0x2F at offset 20; width/height packed in next 4 bytes.
      if (data[20] === 0x2f && data.length >= 25) {
        const bits = data[21] | (data[22] << 8) | (data[23] << 16) | (data[24] << 24);
        return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
      }
    } else if (cc === "VP8X") {
      // Extended: canvas width-1 at bytes 24-26 (LE 24-bit), height-1 at 27-29.
      const w = (data[24] | (data[25] << 8) | (data[26] << 16)) + 1;
      const h = (data[27] | (data[28] << 8) | (data[29] << 16)) + 1;
      return { width: w, height: h };
    }
  }

  return null;
}

/**
 * The EXIF orientation (1–8) in a JPEG's APP1 segment, or 1 when there is none.
 * Mirrors `jpeg_orientation()` in `rust-core/src/document/image.rs`.
 */
function jpegOrientation(data: Uint8Array): number {
  let i = 2;
  while (i + 4 <= data.length && data[i] === 0xff) {
    const marker = data[i + 1];
    if (marker === 0xff) {
      i += 1; // fill byte
      continue;
    }
    if (marker === 0xda || marker === 0xd9) break; // no metadata past start of scan
    const len = (data[i + 2] << 8) | data[i + 3];
    const isExif = marker === 0xe1 && data[i + 4] === 0x45 && data[i + 5] === 0x78 &&
      data[i + 6] === 0x69 && data[i + 7] === 0x66 && data[i + 8] === 0 && data[i + 9] === 0;
    if (isExif) return tiffOrientation(data.subarray(i + 10, i + 2 + len));
    i += 2 + len;
  }
  return 1;
}

/** Tag 0x0112 (Orientation) from IFD0 of a TIFF header, or 1. */
function tiffOrientation(t: Uint8Array): number {
  if (t.length < 8) return 1;
  const le = t[0] === 0x49 && t[1] === 0x49;
  if (!le && !(t[0] === 0x4d && t[1] === 0x4d)) return 1;
  const u16 = (at: number) => le ? t[at] | (t[at + 1] << 8) : (t[at] << 8) | t[at + 1];
  const u32 = (at: number) =>
    (le
      ? t[at] | (t[at + 1] << 8) | (t[at + 2] << 16) | (t[at + 3] << 24)
      : (t[at] << 24) | (t[at + 1] << 16) | (t[at + 2] << 8) | t[at + 3]) >>> 0;

  const ifd = u32(4);
  if (ifd + 2 > t.length) return 1;
  const entries = u16(ifd);
  for (let k = 0; k < entries; k++) {
    const entry = ifd + 2 + k * 12;
    if (entry + 10 > t.length) return 1;
    if (u16(entry) === 0x0112) {
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

// ─── Builder ─────────────────────────────────────────────────────────────────

export class ImageElement implements Buildable {
  private _x: number;
  private _y: number;
  private _w: number | null;
  private _h: number | null;

  constructor(
    private readonly _data: Uint8Array,
    x = 0,
    y = 0,
    width?: number,
    height?: number,
  ) {
    this._x = x;
    this._y = y;
    this._w = width ?? null;
    this._h = height ?? null;
  }

  at(x: number, y: number): this {
    this._x = x;
    this._y = y;
    return this;
  }
  width(w: number): this {
    this._w = w;
    return this;
  }
  height(h: number): this {
    this._h = h;
    return this;
  }
  size(w: number, h: number): this {
    this._w = w;
    this._h = h;
    return this;
  }

  /**
   * Scale the image to fit within `maxWidth`, preserving aspect ratio.
   * Height is computed from the image's pixel dimensions.
   * If the dimensions can't be read, only the width is set and the renderer
   * fills in the height from the image's own aspect ratio.
   */
  fit(maxWidth: number): this {
    const dims = imageSize(this._data);
    if (dims && dims.width > 0) {
      const scale = Math.min(1, maxWidth / dims.width);
      this._w = Math.round(dims.width * scale);
      this._h = Math.round(dims.height * scale);
    } else {
      this._w = maxWidth;
    }
    return this;
  }

  build(): RawElement {
    // Detect format from magic bytes.
    let format = "Png";
    if (this._data[0] === 0xff && this._data[1] === 0xd8) {
      format = "Jpeg";
    } else if (this._data[0] === 0x47 && this._data[1] === 0x49 && this._data[2] === 0x46) {
      format = "Gif";
    } else if (
      this._data[0] === 0x52 && this._data[1] === 0x49 &&
      this._data[2] === 0x46 && this._data[3] === 0x46 &&
      this._data.length > 11 &&
      this._data[8] === 0x57 && this._data[9] === 0x45 &&
      this._data[10] === 0x42 && this._data[11] === 0x50
    ) {
      format = "Webp";
    }

    return {
      Image: {
        data: toBase64(this._data),
        position: { x: this._x, y: this._y },
        width: this._w,
        height: this._h,
        format,
      },
    };
  }
}

// ─── Factory ─────────────────────────────────────────────────────────────────

/** Create an image element from raw bytes. */
export function image(
  data: Uint8Array,
  opts?: { x?: number; y?: number; width?: number; height?: number },
): ImageElement {
  return new ImageElement(data, opts?.x ?? 0, opts?.y ?? 0, opts?.width, opts?.height);
}
