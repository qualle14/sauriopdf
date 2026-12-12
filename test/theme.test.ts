/**
 * Theme derivation and color resolution.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { defineTheme, PDF, SaurioError, themes } from "../src/index.ts";
import { contrast, fromOklch, mix, parseHex, toOklch } from "../src/theme/color.ts";
import { resolveColor } from "../src/theme/theme.ts";
import { pagesOf, textsOf } from "./helpers.ts";

test("hex parsing covers every form and rejects the rest", () => {
  assert.deepEqual(parseHex("#fff"), [255, 255, 255, 1]);
  assert.deepEqual(parseHex("#102030"), [16, 32, 48, 1]);
  assert.deepEqual(parseHex("#10203080")?.slice(0, 3), [16, 32, 48]);
  assert.equal(parseHex("#12"), null);
  assert.equal(parseHex("red"), null);
});

test("OKLCH round-trips sRGB", () => {
  for (const color of [[255, 0, 0, 1], [37, 99, 235, 1], [15, 118, 110, 1]] as const) {
    assert.deepEqual(fromOklch(toOklch(color)), color);
  }
});

test("mixing stays between its ends", () => {
  const middle = mix([0, 0, 0, 1], [255, 255, 255, 1], 0.5);
  assert.ok(middle[0] > 80 && middle[0] < 170);
  assert.deepEqual(mix([10, 20, 30, 1], [200, 200, 200, 1], 0), [10, 20, 30, 1]);
});

test("one seed produces a whole palette", () => {
  const { colors } = defineTheme({ accent: "#0f766e" });
  assert.deepEqual(colors.accent, [15, 118, 110, 1]);
  assert.deepEqual(colors.info, colors.accent);
  assert.notDeepEqual(colors.success, colors.danger);
});

test("status colors follow the accent's character", () => {
  const dull = defineTheme({ accent: "#808080" }).colors.success;
  const vivid = defineTheme({ accent: "#2563eb" }).colors.success;
  assert.ok(toOklch(dull).c >= 0.09, "a gray accent still gives readable status colors");
  assert.notDeepEqual(dull, vivid);
});

test("every default token keeps its text readable", () => {
  for (const { colors } of [themes.light, themes.dark]) {
    assert.ok(contrast(colors.text, colors.paper) >= 7);
    assert.ok(contrast(colors.muted, colors.paper) >= 3);
    assert.ok(contrast(colors.onAccent, colors.accent) >= 3);
    for (const surface of [colors.surface, colors.infoSurface, colors.dangerSurface]) {
      assert.ok(contrast(colors.text, surface) >= 4.5);
    }
  }
});

test("overrides and extra tokens are usable by name", () => {
  const theme = defineTheme({ colors: { brand: "#7c3aed", border: [1, 2, 3] } });
  assert.deepEqual(resolveColor(theme, "brand"), [124, 58, 237, 1]);
  assert.deepEqual(resolveColor(theme, "border"), [1, 2, 3, 1]);
});

test("opacity suffixes and literals resolve", () => {
  assert.equal(resolveColor(themes.light, "accent/25")[3], 0.25);
  assert.deepEqual(resolveColor(themes.light, "#ff0000"), [255, 0, 0, 1]);
  assert.deepEqual(resolveColor(themes.light, [1, 2, 3, 0.5]), [1, 2, 3, 0.5]);
});

test("regression: colors and sizes that can't be drawn are theme errors", () => {
  const isThemeError = (error: SaurioError): boolean => error.code === "theme";
  assert.throws(() => resolveColor(themes.light, [300, 0, 0]), isThemeError);
  assert.throws(() => resolveColor(themes.light, [0, 0, Number.NaN]), isThemeError);
  assert.throws(() => resolveColor(themes.light, [0, 0, 0, 2]), isThemeError);
  assert.throws(() => resolveColor(themes.light, "accent/x" as "accent/1"), isThemeError);
  assert.throws(() => resolveColor(themes.light, "accent/140"), isThemeError);
  assert.throws(() => defineTheme({ size: Number.NaN }), isThemeError);
  assert.throws(() => defineTheme({ lineHeight: 0 }), isThemeError);
  // The core reads channels as whole bytes.
  assert.deepEqual(resolveColor(themes.light, [1.4, 2.6, 3]), [1, 3, 3, 1]);
});

test("a typo throws and lists the valid tokens", () => {
  assert.throws(
    () => resolveColor(themes.light, "acent" as "accent"),
    (error: SaurioError) => error.code === "theme" && error.message.includes("accent"),
  );
});

test("a non-white paper paints the page", async () => {
  const pdf = new PDF({ theme: themes.dark });
  pdf.p("Hi");
  const [page] = await pagesOf(pdf);
  assert.ok(page?.elements[0] !== undefined && "rect" in page.elements[0]);
  assert.deepEqual(textsOf(page)[0]?.color, [...themes.dark.colors.text]);
});

test("custom tokens work through the document API", async () => {
  const theme = defineTheme({ colors: { brand: "#7c3aed" } });
  const pdf = new PDF({ theme });
  pdf.p("Hi", { color: "brand" });
  assert.deepEqual(textsOf((await pagesOf(pdf))[0])[0]?.color, [124, 58, 237, 1]);
});

test("the compiler knows a theme's tokens", () => {
  const pdf = new PDF({ theme: defineTheme({ colors: { brand: "#7c3aed" } }) });
  pdf.p("custom token", { color: "brand" });
  pdf.p("custom token at an opacity", { color: "brand/40" });
  pdf.p("built-in token", { color: "accent" });
  pdf.p("literal", { color: "#ff0000" });
  // @ts-expect-error A misspelled token doesn't compile.
  pdf.p("typo", { color: "brnad" });
  // @ts-expect-error Neither does another theme's token.
  new PDF().p("foreign", { color: "brand" });
  assert.ok(pdf);
});

test("the library has no color literals outside the theme", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const root = new URL("../src/", import.meta.url);
  const files = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !file.startsWith("theme"));
  const offenders = files.filter((file) => {
    const code = readFileSync(new URL(file.replaceAll("\\", "/"), root), "utf8")
      .split("\n")
      .filter((line) => !/^\s*(\*|\/\/)/.test(line))
      .join("\n");
    return /"#[0-9a-f]{3,8}"/i.test(code);
  });
  assert.deepEqual(offenders, []);
});
