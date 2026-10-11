/**
 * Example: manual mode.
 * You control the exact x,y coordinates of every element.
 * Useful for ID badges, cards, tickets, certificates, etc.
 * Run: deno run --allow-read --allow-write example-manual.ts
 */

import { circle, init, line, PDF, rect, text } from "./mod.ts";

await init();

// Employee badge — credit-card size: 85.6mm × 54mm = 243 × 153 pt.
const W = 243;
const H = 153;

const pdf = new PDF({
  title: "Employee Badge",
  pageSize: "A4", // regular A4 page
  margin: 72,
});

// ─── Card background ─────────────────────────────────────────────────────────
pdf.add(rect(0, 0, W, H).fill("#1a1a2e"));

// ─── Accent stripe ───────────────────────────────────────────────────────────
pdf.add(rect(0, 0, 8, H).fill("#e11d48"));

// ─── Round avatar ────────────────────────────────────────────────────────────
pdf.add(circle(48, 62, 28).fill("#334155").stroke("#e11d48", 2));
// Name initials.
pdf.add(text("MG").at(37, 55).size(18).bold().color("white"));

// ─── Name and role ───────────────────────────────────────────────────────────
pdf.add(text("Mario García").at(88, 38).size(14).bold().color("white"));
pdf.add(text("Full Stack Developer").at(88, 56).size(9).color("#94a3b8"));

// ─── Divider ─────────────────────────────────────────────────────────────────
pdf.add(line(88, 72, W - 14, 72).color("#334155").width(0.5));

// ─── Company ─────────────────────────────────────────────────────────────────
pdf.add(text("ACME CORP").at(88, 82).size(8).color("#e11d48").bold());

// ─── ID and department ───────────────────────────────────────────────────────
pdf.add(text("ID: EMP-2024-042").at(88, 98).size(8).color("#64748b"));
pdf.add(text("Dept: Engineering").at(88, 112).size(8).color("#64748b"));

// ─── Card border ─────────────────────────────────────────────────────────────
pdf.add(rect(0, 0, W, H).stroke("#334155", 1));

// ─── Validity ────────────────────────────────────────────────────────────────
pdf.add(text("Valid: 2024–2025").at(14, H - 14).size(7).color("#475569"));

await pdf.save("example-manual.pdf");
console.log("✓ example-manual.pdf generated");
