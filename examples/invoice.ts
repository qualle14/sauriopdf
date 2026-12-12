/**
 * An invoice: one brand color in, a whole coherent document out.
 *
 * Run `node examples/invoice.ts` to write invoice.pdf, or pass another path
 * as the first argument.
 */

import { bold, defineTheme, link, PDF } from "../src/index.ts";

interface Line {
  readonly item: string;
  readonly quantity: number;
  readonly price: number;
}

const lines: readonly Line[] = [
  { item: "Widget Pro, annual license", quantity: 3, price: 199.99 },
  { item: "Consulting, senior engineer", quantity: 12, price: 150 },
  { item: "Priority support", quantity: 1, price: 480 },
];

const money = (value: number): string => `$${value.toFixed(2)}`;
const total = lines.reduce((sum, line) => sum + line.quantity * line.price, 0);

const theme = defineTheme({ accent: "#0f766e", colors: { brand: "#134e4a" } });
const pdf = new PDF({ title: "Invoice #1042", author: "ACME", language: "en", theme });

pdf.header((band) => band.p("ACME Corporation", { bold: true, color: "brand" }));
pdf.footer((band, { page, pages }) => {
  band.hr().p(`Page ${page} of ${pages}`, { size: 9, color: "muted", align: "center" });
});

pdf.h1("Invoice #1042");
pdf.columns(2, ([billed, details]) => {
  billed.h4("Billed to").p("Jane Doe\nExample LLC\n1 Main Street");
  details.h4("Details").p(["Issued ", bold("March 1, 2026"), "\nDue ", bold("March 31, 2026")]);
});

pdf.table({
  columns: [
    { header: "Item", key: "item", width: "1fr" },
    { header: "Qty", key: "quantity", width: 40, align: "right" },
    { header: "Price", key: "price", width: 70, align: "right", format: money },
    {
      header: "Total",
      width: 80,
      align: "right",
      format: (_, line) => money(line.quantity * line.price),
    },
  ],
  rows: lines,
  striped: true,
});

pdf.p([{ text: `Total due: ${money(total)}`, bold: true, size: 14 }], { align: "right" });
pdf.callout(["Pay online at ", link("acme.example/pay", "https://acme.example/pay"), "."], {
  tone: "success",
  title: "Thank you",
});

await pdf.save(process.argv[2] ?? "invoice.pdf");
