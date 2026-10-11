/**
 * Node.js smoke test — init + image + PDF.
 * Run: npm run build:ts && node test-node.mjs
 */

import { init, PDF } from "./dist/mod.js";
import { writeFileSync } from "node:fs";

console.log("Initializing WASM in Node.js...");
await init();
console.log("WASM ready.");

// Download an image.
const resp = await fetch("https://www.gstatic.com/webp/gallery/1.jpg");
const imgBytes = new Uint8Array(await resp.arrayBuffer());
console.log(`Image loaded: ${(imgBytes.length / 1024).toFixed(1)} KB`);

const pdf = new PDF({ title: "Node.js test" });

pdf
  .h1("Generated from Node.js")
  .spacer(8)
  .p("If you can see this, SaurioPDF works in Node.js with WASM loaded via readFileSync.", {
    color: "slategray",
  })
  .spacer(16)
  .img(imgBytes, { width: 400, height: 265 })
  .spacer(12)
  .table({
    headers: ["Runtime", "Status", "WASM"],
    rows: [
      ["Deno", "✓ OK", "fetch(URL)"],
      ["Node.js", "✓ OK", "readFileSync"],
      ["Browser", "✓ OK", "fetch(URL)"],
    ],
    striped: true,
    headerBg: "#1a1a2e",
  });

const bytes = await pdf.generate();
writeFileSync("test-node-output.pdf", bytes);
console.log(`✓ test-node-output.pdf generated (${(bytes.length / 1024).toFixed(1)} KB)`);
