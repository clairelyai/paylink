// Screenshot the working PayLink app for the demo video.
// Drives the real UI in headless Chromium against the local server + chain:
// agent parse -> on-chain invoice -> agent-budget payment -> dashboard -> pay view.
//
// Why Playwright + route interception: the only Chromium on this machine is the
// Hatch-managed build (/opt/meta-chromium/chrome), which refuses to start
// without the Hatch WebGL domain policy and only runs inside the
// hatch-chromium-sandbox. The sandboxed browser has no network of its own, so
// it cannot reach http://localhost:3000 directly. We therefore launch it the
// same way the platform's own audit tooling does (sandbox launcher + policy
// flags) and proxy every request through Node, which can reach the server.
// The app, server and chain are all real; only the transport is proxied.
// Run: node scripts/shoot.mjs   (server must be running on :3000)
// Playwright: use the copy vendored on this machine when present, otherwise the
// installed `playwright-core` package (npm i playwright-core).
let chromium;
try {
  ({ chromium } = await import('/opt/hatch/skills/spaces/ts-runtime/dist/node_modules/playwright-core/index.mjs'));
} catch {
  ({ chromium } = await import('playwright-core'));
}
import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const SHOTS = path.join(ROOT, "demo", "shots");
const APP = "http://localhost:3000/";
const POLICY = "/var/lib/hatch-browser/rootfs-base/usr/share/hatch/chromium/webgl-allowed-domains.txt";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const policy = readFileSync(POLICY);
  const sha = createHash("sha256").update(policy).digest("hex");
  const browser = await chromium.launch({
    headless: true,
    executablePath: "/opt/hatch/bin/hatch-chromium-sandbox",
    chromiumSandbox: true,
    args: [
      "--disable-sync",
      "--disable-domain-reliability",
      "--disable-component-update",
      "--disable-http2",
      "--disable-quic",
      `--hatch-sandbox-read=${ROOT}`,
      `--hatch-webgl-allowed-domains-file=${POLICY}`,
      `--hatch-webgl-allowed-domains-sha256=${sha}`,
    ],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

  // Proxy every browser request through Node (sandboxed browser has no network).
  await page.route("**/*", async (route) => {
    const req = route.request();
    try {
      const headers = { ...req.headers() };
      delete headers.host;
      delete headers["accept-encoding"];
      const init = { method: req.method(), headers };
      const post = req.postDataBuffer();
      if (post) init.body = post;
      const res = await fetch(req.url(), init);
      const body = Buffer.from(await res.arrayBuffer());
      const outHeaders = {};
      const ct = res.headers.get("content-type");
      if (ct) outHeaders["content-type"] = ct;
      await route.fulfill({ status: res.status, headers: outHeaders, body });
    } catch (e) {
      await route.abort("failed");
    }
  });

  await page.goto(APP, { waitUntil: "load", timeout: 30000 });
  await page.waitForFunction(() => document.getElementById("configLine") && !document.getElementById("configLine").textContent.includes("Loading"), { timeout: 15000 });
  await sleep(800);

  // 1. Hero + Create tab
  await page.screenshot({ path: path.join(SHOTS, "01-hero.png") });
  console.log("shot 01-hero");

  // 2. Agent console: type instruction, parse only
  await page.click('[data-tab="agent"]');
  await sleep(400);
  await page.type("#agentText", "pay Bob 25 USDC for design work");
  await page.click("#parseBtn");
  await page.waitForFunction(
    () => document.getElementById("agentResult").textContent.includes("payeeName"),
    { timeout: 10000 }
  );
  await sleep(400);
  await page.screenshot({ path: path.join(SHOTS, "02-agent-parse.png") });
  console.log("shot 02-agent-parse");

  // 3. Parse + create invoice on-chain (real tx via the server operator)
  await page.click("#invoiceBtn");
  await page.waitForFunction(
    () => document.getElementById("agentResult").textContent.includes("Invoice created on-chain"),
    { timeout: 30000 }
  );
  await sleep(400);
  await page.screenshot({ path: path.join(SHOTS, "03-invoice-created.png") });
  const resultText = await page.$eval("#agentResult", (el) => el.textContent);
  const idMatch = resultText.match(/ID:\s*(0x[0-9a-fA-F]{64})/);
  const requestId = idMatch ? idMatch[1] : null;
  console.log("shot 03-invoice-created", "requestId:", requestId);
  if (!requestId) throw new Error("could not read request id from invoice result");

  // Owner = funder (ganache account 0), agent = operator (from deployments/local.json)
  const deployment = JSON.parse(readFileSync(path.join(ROOT, "deployments", "local.json"), "utf8"));
  const owner = "0xE2e983125917f371040086cF08DD2A4f625b3dA3"; // ganache account 0 (funded the budget)
  const agent = deployment.operatorAddress;

  // 4. Run the agent payment from the budget, through the UI
  await page.type("#agentPayId", requestId);
  await page.type("#agentPayOwner", owner);
  await page.type("#agentPayAgent", agent);
  await page.click("#agentPayBtn");
  await page.waitForFunction(
    () => document.getElementById("agentPayResult").textContent.includes("executed"),
    { timeout: 30000 }
  );
  await sleep(400);
  await page.screenshot({ path: path.join(SHOTS, "04-agent-pay.png") });
  console.log("shot 04-agent-pay");

  // 5. My links: refresh and show the Paid request
  await page.click('[data-tab="mine"]');
  await sleep(300);
  await page.click("#refreshMineBtn");
  await page.waitForFunction(() => document.querySelectorAll("#mineList .card").length > 0, { timeout: 15000 });
  await sleep(400);
  await page.screenshot({ path: path.join(SHOTS, "05-my-links.png") });
  console.log("shot 05-my-links");

  // 6. Pay tab: load the same request, showing Paid status
  await page.click('[data-tab="pay"]');
  await sleep(300);
  await page.type("#payId", requestId);
  await page.click("#loadBtn");
  await page.waitForFunction(
    () => document.getElementById("payDetail").textContent.includes("Paid"),
    { timeout: 15000 }
  );
  await sleep(400);
  await page.screenshot({ path: path.join(SHOTS, "06-pay-detail.png") });
  console.log("shot 06-pay-detail");

  await browser.close();
  console.log("shots saved to demo/shots/");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
