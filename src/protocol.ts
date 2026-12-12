/**
 * The messages sent to the Rust core: the TypeScript half of
 * `core/src/protocol.rs`.
 *
 * Rust rejects unknown fields, and `test/render.test.ts` renders every
 * element kind, so a mismatch between the two files fails a test.
 */

/** `[red, green, blue, alpha]`, channels 0–255 and alpha 0–1. */
export type Rgba = readonly [red: number, green: number, blue: number, alpha: number];

/** Line ends. */
export type LineCap = "butt" | "round" | "square";

/** Line corners. */
export type LineJoin = "miter" | "round" | "bevel";

/** How a line is drawn. */
export interface StrokeMessage {
  readonly color: Rgba;
  readonly width: number;
  readonly cap?: LineCap;
  readonly join?: LineJoin;
  readonly dash?: readonly number[];
}

/**
 * Something painted on a page. Coordinates are absolute points from the page's
 * top-left corner, with y growing downward. Text `y` is the baseline.
 */
export type Element =
  | {
    readonly text: {
      readonly text: string;
      readonly x: number;
      readonly y: number;
      readonly font: string;
      readonly size: number;
      readonly bold: boolean;
      readonly italic: boolean;
      readonly color: Rgba;
    };
  }
  | {
    readonly rect: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly radius: number;
      readonly fill: Rgba | null;
      readonly stroke: StrokeMessage | null;
    };
  }
  | {
    readonly circle: {
      readonly x: number;
      readonly y: number;
      readonly radius: number;
      readonly fill: Rgba | null;
      readonly stroke: StrokeMessage | null;
    };
  }
  | {
    readonly line: {
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
      readonly stroke: StrokeMessage;
    };
  }
  | {
    readonly path: {
      readonly points: readonly (readonly [number, number])[];
      readonly closed: boolean;
      readonly fill: Rgba | null;
      readonly stroke: StrokeMessage | null;
    };
  }
  | {
    readonly image: {
      readonly image: number;
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    };
  }
  | {
    readonly link: {
      readonly url: string;
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    };
  };

/** One page of elements, painted in order. */
export interface PageMessage {
  readonly width: number;
  readonly height: number;
  readonly elements: readonly Element[];
}

/** Document-wide settings, sent once when a session starts. */
export interface ConfigMessage {
  readonly title: string | null;
  readonly author: string | null;
  readonly subject: string | null;
  readonly keywords: readonly string[];
  readonly language: string | null;
  readonly creator: string;
  readonly producer: string;
  readonly pdfa: string | null;
  readonly compress: boolean;
}

/** A finished layout: everything the core needs, ready to cross a thread. */
export interface PreparedDocument {
  readonly config: string;
  readonly images: readonly Uint8Array[];
  readonly pages: readonly string[];
}
