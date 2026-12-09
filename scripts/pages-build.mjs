// Build the self-contained PayLink demo worker for Cloudflare Pages.
// Inlines app/ (index.html, app.js, styles.css, paylink-abi.js, config.json)
// into pages-deploy/dist/worker.js. Ethers loads from the jsDelivr CDN
// (same version the repo vendors, 6.13.2) to keep the worker small.
// Static-file upload through the connector does not survive transport
// (0-byte responses), so the worker route is used instead — see the
// Pages deploy notes in README.md.
// Run: node scripts/pages-build.mjs   (from the repo root)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const APP = path.join(ROOT, "app");

const FILES = {
  "/index.html": "text/html; charset=utf-8",
  "/app.js": "text/javascript; charset=utf-8",
  "/styles.css": "text/css; charset=utf-8",
  "/paylink-abi.js": "text/javascript; charset=utf-8",
  "/config.json": "application/json; charset=utf-8",
};

const out = {};
for (const file of Object.keys(FILES)) {
  let content = readFileSync(path.join(APP, file), "utf8");
  if (file === "/index.html") {
    // Serve ethers from the CDN in the worker build (same version as vendored).
    content = content.replace(
      '<script src="vendor/ethers.umd.min.js"></script>',
      '<script src="https://cdn.jsdelivr.net/npm/ethers@6.13.2/dist/ethers.umd.min.js"></script>'
    );
  }
  out[file] = content;
}

const worker = `const FILES = ${JSON.stringify(out)};
const TYPES = ${JSON.stringify(FILES)};

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname === "/" ? "/index.html" : url.pathname;
    const body = FILES[path];
    if (body === undefined) return new Response("Not found", { status: 404 });
    return new Response(body, { headers: { "content-type": TYPES[path] } });
  },
};
`;

const dist = path.join(ROOT, "pages-deploy", "dist");
mkdirSync(dist, { recursive: true });
writeFileSync(path.join(dist, "worker.js"), worker);
console.log("built pages-deploy/dist/worker.js:", worker.length, "bytes");
for (const file of Object.keys(FILES)) console.log(" ", file);
