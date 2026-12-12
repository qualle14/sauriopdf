/**
 * The theme: the only place in the library that knows what anything looks like.
 *
 * Layout code never contains a color or a size. It asks for a named token
 * (`border`, `surface`, `metrics.cellPadding`), and this file derives every
 * token from a few seeds. `defineTheme({ accent: "#0f766e" })` is enough for a
 * coherent document: neutrals are blended from `ink` and `paper`, and status
 * colors keep the accent's lightness and chroma at their own hue, so they look
 * like they belong to it. Any derived token can still be overridden, and extra
 * tokens become valid color names, with autocompletion, everywhere.
 */

import { nonNegative, positive, SaurioError } from "../errors.ts";
import type { Rgba } from "../protocol.ts";
import { contrast, fromOklch, mix, parseHex, toOklch, withAlpha } from "./color.ts";

// ─── Tokens ──────────────────────────────────────────────────────────────────

/** Color tokens every theme has. */
export type ColorToken =
  | "ink"
  | "paper"
  | "accent"
  | "onAccent"
  | "text"
  | "heading"
  | "muted"
  | "border"
  | "surface"
  | "info"
  | "infoSurface"
  | "success"
  | "successSurface"
  | "warning"
  | "warningSurface"
  | "danger"
  | "dangerSurface";

/** A literal color: hex, `[r, g, b]` or `[r, g, b, alpha]`. */
export type ColorLiteral =
  | `#${string}`
  | readonly [number, number, number]
  | readonly [number, number, number, number];

/**
 * Any color the API accepts: a theme token (`"accent"`), a token at an opacity
 * from 0 to 100 (`"accent/40"`), or a literal. `C` is a theme's extra tokens.
 */
export type Color<C extends string = never> =
  | ColorToken
  | C
  | `${ColorToken | C}/${number}`
  | ColorLiteral;

/** What a theme is built from. Everything is optional. */
export interface ThemeInput<C extends string = never> {
  /** Text color, and the dark end of every neutral. */
  readonly ink?: ColorLiteral;
  /** Page color, and the light end of every neutral. */
  readonly paper?: ColorLiteral;
  /** The brand color. Status colors are derived from it. */
  readonly accent?: ColorLiteral;
  /** Overrides for derived tokens, plus any tokens of your own. */
  readonly colors?: Readonly<Partial<Record<ColorToken, ColorLiteral>> & Record<C, ColorLiteral>>;
  /** Font families. */
  readonly fonts?: Readonly<Partial<ThemeFonts>>;
  /** Body text size in points. */
  readonly size?: number;
  /** Size ratio between heading levels. */
  readonly scale?: number;
  /** Body line height, as a multiple of the font size. */
  readonly lineHeight?: number;
  /** Base spacing unit in points. Every gap and padding scales with it. */
  readonly space?: number;
  /** Corner radius of boxes in points. */
  readonly radius?: number;
}

/** Font families a theme assigns to each role. */
export interface ThemeFonts {
  readonly body: string;
  readonly heading: string;
  readonly mono: string;
}

/** Text sizes and line heights. */
export interface ThemeType {
  readonly size: number;
  readonly small: number;
  /** Sizes of heading levels 1–4. */
  readonly headings: readonly [number, number, number, number];
  readonly lineHeight: number;
  readonly headingLineHeight: number;
}

/** Every spacing used by a block, in points. */
export interface ThemeMetrics {
  readonly gap: number;
  readonly smallGap: number;
  /** Below a heading. */
  readonly headingGap: number;
  /** Above a heading. */
  readonly headingSpace: number;
  readonly cellPadding: number;
  readonly boxPadding: number;
  readonly listIndent: number;
  readonly columnGap: number;
  readonly barWidth: number;
  readonly hairline: number;
  readonly radius: number;
}

/** A complete theme. Create one with `defineTheme()`. */
export interface Theme<C extends string = never> {
  readonly colors: Readonly<Record<ColorToken | C, Rgba>>;
  readonly fonts: ThemeFonts;
  readonly type: ThemeType;
  readonly metrics: ThemeMetrics;
}

// ─── Defaults ────────────────────────────────────────────────────────────────

// The only color literals in the library, other than the dark preset below.
const DEFAULT_INK: ColorLiteral = "#16181d";
const DEFAULT_PAPER: ColorLiteral = "#ffffff";
const DEFAULT_ACCENT: ColorLiteral = "#2563eb";

/** OKLCH hues people read as "good", "careful" and "bad". */
const STATUS_HUES = { success: 150, warning: 75, danger: 25 } as const;

/** Keeps status colors legible and colorful, whatever the accent is. */
const STATUS_LIGHTNESS = { min: 0.45, max: 0.72 } as const;
const STATUS_CHROMA = { min: 0.12, max: 0.2 } as const;

/** Amber turns brown when dark, so warnings stay lighter than their siblings. */
const WARNING_LIGHTNESS = { min: 0.7, max: 0.8 } as const;

/** How far each neutral sits from `ink` towards `paper`. */
const NEUTRAL_MIX = { muted: 0.42, border: 0.8, surface: 0.95 } as const;

/** How far a status tint sits from its color towards `paper`. */
const SURFACE_MIX = 0.9;

const DEFAULT_FONTS: ThemeFonts = {
  body: "Liberation Sans",
  heading: "Liberation Sans",
  mono: "Liberation Mono",
};

const DEFAULT_SIZE = 11;
const DEFAULT_SCALE = 1.25;
const DEFAULT_LINE_HEIGHT = 1.4;
const DEFAULT_SPACE = 8;
const DEFAULT_RADIUS = 4;

const HEADING_LINE_HEIGHT = 1.2;
const SMALL_TEXT_RATIO = 0.85;

// ─── Building a theme ────────────────────────────────────────────────────────

const CHANNEL_MAX = 255;

/** Opacity suffixes (`"accent/40"`) are percentages. */
const PERCENT = 100;

function literal(value: ColorLiteral): Rgba {
  if (typeof value !== "string") {
    const [red, green, blue, alpha = 1] = value;
    const channels = [red, green, blue];
    const sound = channels.every((channel) =>
      Number.isFinite(channel) && channel >= 0 && channel <= CHANNEL_MAX
    ) && Number.isFinite(alpha) && alpha >= 0 && alpha <= 1;
    if (!sound) {
      throw new SaurioError(
        "theme",
        `Invalid color [${value.join(", ")}]: expected red, green and blue from 0 to ` +
          `${CHANNEL_MAX}, and an optional alpha from 0 to 1`,
      );
    }
    // The core reads channels as whole bytes.
    return [Math.round(red), Math.round(green), Math.round(blue), alpha];
  }
  const parsed = parseHex(value);
  if (parsed === null) {
    throw new SaurioError("theme", `Invalid color "${value}": expected a hex color`);
  }
  return parsed;
}

function clamp(value: number, range: { readonly min: number; readonly max: number }): number {
  return Math.min(range.max, Math.max(range.min, value));
}

/** The token set before overrides: everything derived from the three seeds. */
function deriveColors(ink: Rgba, paper: Rgba, accent: Rgba): Record<ColorToken, Rgba> {
  const seed = toOklch(accent);
  const status = (hue: number, lightness: typeof STATUS_LIGHTNESS | typeof WARNING_LIGHTNESS): Rgba =>
    fromOklch({ l: clamp(seed.l, lightness), c: clamp(seed.c, STATUS_CHROMA), h: hue });
  const tint = (color: Rgba): Rgba => mix(color, paper, SURFACE_MIX);

  const success = status(STATUS_HUES.success, STATUS_LIGHTNESS);
  const warning = status(STATUS_HUES.warning, WARNING_LIGHTNESS);
  const danger = status(STATUS_HUES.danger, STATUS_LIGHTNESS);

  return {
    ink,
    paper,
    accent,
    onAccent: contrast(ink, accent) > contrast(paper, accent) ? ink : paper,
    text: ink,
    heading: ink,
    muted: mix(ink, paper, NEUTRAL_MIX.muted),
    border: mix(ink, paper, NEUTRAL_MIX.border),
    surface: mix(ink, paper, NEUTRAL_MIX.surface),
    info: accent,
    infoSurface: tint(accent),
    success,
    successSurface: tint(success),
    warning,
    warningSurface: tint(warning),
    danger,
    dangerSurface: tint(danger),
  };
}

function roundToHalf(value: number): number {
  return Math.round(value * 2) / 2;
}

/**
 * Build a theme from seeds. Pass extra tokens in `colors` to use them by name
 * anywhere a color is accepted.
 *
 * @example
 * ```ts
 * const theme = defineTheme({ accent: "#0f766e", colors: { brand: "#7c3aed" } });
 * const pdf = new PDF({ theme });
 * pdf.p("Hello", { color: "brand" });
 * ```
 */
export function defineTheme<const C extends string = never>(
  input: ThemeInput<C> = {},
): Theme<C> {
  const derived = deriveColors(
    literal(input.ink ?? DEFAULT_INK),
    literal(input.paper ?? DEFAULT_PAPER),
    literal(input.accent ?? DEFAULT_ACCENT),
  );

  const overrides: Record<string, Rgba> = {};
  for (const [token, value] of Object.entries(input.colors ?? {})) {
    overrides[token] = literal(value as ColorLiteral);
  }

  const size = positive("theme size", input.size ?? DEFAULT_SIZE, "theme");
  const scale = positive("theme scale", input.scale ?? DEFAULT_SCALE, "theme");
  const space = nonNegative("theme space", input.space ?? DEFAULT_SPACE, "theme");
  const heading = (level: number): number => roundToHalf(size * scale ** (5 - level));

  return {
    colors: { ...derived, ...overrides } as Record<ColorToken | C, Rgba>,
    fonts: { ...DEFAULT_FONTS, ...input.fonts },
    type: {
      size,
      small: roundToHalf(size * SMALL_TEXT_RATIO),
      headings: [heading(1), heading(2), heading(3), heading(4)],
      lineHeight: positive("theme lineHeight", input.lineHeight ?? DEFAULT_LINE_HEIGHT, "theme"),
      headingLineHeight: HEADING_LINE_HEIGHT,
    },
    metrics: {
      gap: space,
      smallGap: space / 2,
      headingGap: space * 0.75,
      headingSpace: space * 2,
      cellPadding: space * 0.75,
      boxPadding: space * 1.5,
      listIndent: space * 2.5,
      columnGap: space * 2,
      barWidth: space / 2,
      hairline: 0.75,
      radius: nonNegative("theme radius", input.radius ?? DEFAULT_RADIUS, "theme"),
    },
  };
}

/** Ready-made themes. */
export const themes: { readonly light: Theme; readonly dark: Theme } = {
  light: defineTheme(),
  dark: defineTheme({ ink: "#e8eaed", paper: "#14161a", accent: "#7aa2f7" }),
};

// ─── Resolving colors ────────────────────────────────────────────────────────

/**
 * Turn any accepted color into its RGBA value. An unknown name throws and lists
 * the valid ones: a typo should never produce a silently wrong document.
 */
export function resolveColor<C extends string>(theme: Theme<C>, value: Color<C>): Rgba {
  if (typeof value !== "string") return literal(value);
  if (value.startsWith("#")) return literal(value as ColorLiteral);

  const [token = "", opacity] = value.split("/");
  const color = (theme.colors as Readonly<Record<string, Rgba>>)[token];
  if (color === undefined) {
    const known = Object.keys(theme.colors).join(", ");
    throw new SaurioError("theme", `Unknown color "${value}". Theme tokens: ${known}`);
  }
  if (opacity === undefined) return color;

  const percent = opacity === "" ? Number.NaN : Number(opacity);
  if (!(percent >= 0 && percent <= PERCENT)) {
    throw new SaurioError(
      "theme",
      `Invalid opacity in "${value}": expected a number from 0 to ${PERCENT} after the slash`,
    );
  }
  return withAlpha(color, percent / PERCENT);
}
