/* tslint:disable */
/* eslint-disable */

/**
 * A document being drawn, one call per image or page, so JavaScript can
 * return to the event loop between them. A call is short for ordinary pages,
 * but a page with tens of thousands of elements or a large PNG (decoded in
 * `addImage`) can block for tens to hundreds of milliseconds; the worker pool
 * keeps those off the main thread.
 */
export class PdfSession {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Store an image; returns the index `Element::Image` refers to it by.
     */
    addImage(bytes: Uint8Array | number[]): number;
    /**
     * Draw one page from its JSON.
     */
    addPage(page_json: string): void;
    /**
     * Serialize the document and return its bytes.
     */
    finish(): Uint8Array<ArrayBuffer>;
    constructor(config_json: string);
}

declare function __wbg_reset_state(): void;

/**
 * The width in ems of the space between two words drawn in one string, for
 * each `\n`-separated line of `pairs` (two words, one space between them).
 */
export function measureGaps(family: string, bold: boolean, italic: boolean, pairs: string): Float32Array<ArrayBuffer>;

/**
 * For each `\n`-separated line of `texts`, three numbers: its width in ems
 * (kerning and ligatures included, exactly as it will be drawn) and the ids
 * of the glyphs it begins and ends with, -1 when it has none.
 */
export function measureShaped(family: string, bold: boolean, italic: boolean, texts: string): Float32Array<ArrayBuffer>;

/**
 * Advance widths in ems, one per UTF-16 code unit of `text`, each character
 * on its own. For breaking inside a word; whole words use `measureShaped`.
 */
export function measureText(family: string, bold: boolean, italic: boolean, text: string): Float32Array<ArrayBuffer>;

/**
 * Register one variant of a font family in this WASM instance.
 */
export function registerFont(family: string, bold: boolean, italic: boolean, bytes: Uint8Array | number[]): void;

/**
 * Replace this instance with a fresh one on the next call into the module.
 *
 * A panic here aborts (unwinding on WebAssembly still needs a nightly
 * compiler), and an abort stops mid-call: locks stay taken and memory stays
 * allocated, so the instance can't be trusted again. TypeScript calls this
 * after any such trap, then `version()` to make the swap happen at once (see
 * `src/runtime/wasm.ts` for why). Everything the old instance held is gone
 * with it, registered fonts included, which TypeScript registers again.
 */
export function resetCore(): void;

/**
 * Route Rust panics to `console.error`.
 */
export function start(): void;

/**
 * The version of this crate.
 */
export function version(): string;

/**
 * `[ascender, descender, capHeight]` in ems.
 */
export function verticalMetrics(family: string, bold: boolean, italic: boolean): Float32Array<ArrayBuffer>;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_pdfsession_free: (a: number, b: number) => void;
    readonly measureGaps: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly measureShaped: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly measureText: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly pdfsession_addImage: (a: number, b: number, c: number) => [number, number, number];
    readonly pdfsession_addPage: (a: number, b: number, c: number) => [number, number];
    readonly pdfsession_finish: (a: number) => [number, number, number, number];
    readonly pdfsession_new: (a: number, b: number) => [number, number, number];
    readonly registerFont: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly resetCore: () => void;
    readonly start: () => void;
    readonly version: () => [number, number];
    readonly verticalMetrics: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
