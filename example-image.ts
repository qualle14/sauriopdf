/**
 * Example: images.
 * Downloads a real image from the internet and embeds it in the PDF.
 * Run: deno run --allow-read --allow-write --allow-net example-image.ts
 */

import { init, PDF } from "./mod.ts";

await init();

// Download a real JPEG image.
console.log("Downloading image...");
const resp = await fetch("https://www.gstatic.com/webp/gallery/1.jpg");
const imgBytes = new Uint8Array(await resp.arrayBuffer());
console.log(
  `Image loaded: ${imgBytes.length} bytes (${
    (imgBytes.length / 1024).toFixed(1)
  } KB)`,
);

const pdf = new PDF({ title: "Image example" });

pdf
  .h1("Images in SaurioPDF")
  .spacer(8)
  .p(
    `${(imgBytes.length / 1024).toFixed(1)} KB JPEG image embedded successfully.`,
    { color: "slategray" },
  )
  .spacer(16);

// Layout mode — the image at whatever size you want.
pdf.img(imgBytes, { width: 400, height: 265 });

pdf
  .spacer(12)
  .p("Image rendered with Krilla/WASM — bytes sent as base64.", {
    size: 9,
    color: "gray",
    align: "Center",
  });

await pdf.save("example-image.pdf");
console.log("✓ example-image.pdf generated");
