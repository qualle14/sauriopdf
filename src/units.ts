/**
 * Conversions to points, the unit used everywhere in the API.
 */

const POINTS_PER_INCH = 72;
const MILLIMETERS_PER_INCH = 25.4;

/** Inches to points. */
export function inch(value: number): number {
  return value * POINTS_PER_INCH;
}

/** Millimeters to points. */
export function mm(value: number): number {
  return (value / MILLIMETERS_PER_INCH) * POINTS_PER_INCH;
}

/** Centimeters to points. */
export function cm(value: number): number {
  return mm(value * 10);
}
