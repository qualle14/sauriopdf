/**
 * Example: layout mode.
 * The cursor advances on its own and pages break automatically — you only say WHAT.
 * Run: deno run --allow-read --allow-write example-layout.ts
 */

import { init, PDF } from "./mod.ts";

await init();

const pdf = new PDF({ title: "Invoice #1042", author: "El Borrego Taqueria" });

// Header on every page.
pdf.header(44, (ctx) => {
  ctx.add({
    Shape: {
      Rectangle: {
        rect: { x: 0, y: 0, width: ctx.width, height: ctx.height },
        fill_color: { r: 180, g: 30, b: 30, a: 1 },
        stroke_color: null,
        stroke_width: 0,
        border_radius: 0,
      },
    },
  });
});

// Footer with the page number.
pdf.footer(24, (ctx) => {
  ctx.add({
    Text: {
      content: `Page ${ctx.pageNum} of ${ctx.totalPages}`,
      position: { x: 0, y: 8 },
      font_family: "Liberation Sans",
      font_size: 9,
      color: { r: 120, g: 120, b: 120, a: 1 },
      bold: false,
      italic: false,
      align: "Center",
      max_width: ctx.width,
    },
  });
});

pdf
  .h1("Invoice #1042")
  .spacer(4)
  .p("Date: March 1, 2026  |  Due: March 31, 2026", { color: "slategray" })
  .spacer(20)
  .section({ background: "#f8fafc", borderColor: "#cbd5e1", padding: 14 }, (s) => {
    s.p("Bill to:", { bold: true, size: 10, color: "slategray" });
    s.p("Globex Corporation\n742 Evergreen Terrace\nMexico City, Mexico");
  })
  .spacer(20)
  .h2("Items")
  .spacer(6)
  .table({
    headers: ["Description", "Qty", "Unit price", "Total"],
    rows: [
      ["Basket tacos (dozen)", "5", "$85.00", "$425.00"],
      ["Horchata (liter)", "3", "$35.00", "$105.00"],
      ["Pork leg torta", "10", "$55.00", "$550.00"],
      ["Potato flautas (order)", "2", "$70.00", "$140.00"],
    ],
    striped: true,
    headerBg: "#b41e1e",
    widths: [0.45, 0.1, 0.25, 0.2],
  })
  .spacer(8)
  .p("Subtotal: $1,220.00", { align: "Right", size: 11 })
  .p("VAT 16%:  $195.20", { align: "Right", size: 11, color: "slategray" })
  .p("Total:    $1,415.20", { align: "Right", size: 14, bold: true })
  .spacer(24)
  .hr({ color: "#e2e8f0" })
  .spacer(12)
  .p(
    "Payment by cash or bank transfer within 30 days. Thank you for your business!",
    {
      color: "slategray",
      align: "Center",
      size: 10,
    },
  );

await pdf.save("example-layout.pdf");
console.log("✓ example-layout.pdf generated");
