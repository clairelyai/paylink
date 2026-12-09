// Screenshot (+ video attempt) of the working PayLink app on the REAL Aevum testnet.
// Testnet variant of scripts/shoot.mjs (which is local-chain only).
// Drives the same UI flow — agent parse -> on-chain invoice -> agent-budget
// payment -> dashboard -> pay view — against the testnet server on :3000.
//
// Setup (copied from the 9 Dec verification run, deployments/verification-aevum.json):
//   owner (funder, "alice")  0x7a281C75E7902c855F4786A4999d20B54439A7e8
//   agent (operator, "bob")  0x92b8DB792EBb49b6337383094531c4775fA0262f
//   agent budget: balance 1.5 tUSD8, per-payment cap 1, active — a 0.5 invoice
//   fits, so this run REUSES the existing budget and funds nothing new.
//   Invoice text: "pay Alice 0.5 USDC for design work" (same as the verify run).
//
// Run: node scripts/shoot-aevum.mjs   (server must be running on :3000,
// pointed at the testnet deployment)
// Output: demo/shots-aevum/01..06.png + agent-flow.webm (video is best-effort:
// Playwright recordVideo may not work in the sandboxed Chromium; if it does
// not, the stills are still delivered and the failure is reported, not faked).
// Playwright: same vendored copy as shoot.mjs.
let chromium;
try {
  ({ chromium } = await import('/opt/hatch/skills/spaces/ts-runtime/dist/node_modules/playwright-core/index.mjs'));
} catch {
  ({ chromium } = await import('playwright-core'));
}
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const SHOTS = path.join(ROOT, "demo", "shots-aevum");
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

  // Video is best-effort: if the sandboxed Chromium rejects recordVideo,
  // fall back to a plain context and deliver stills only.
  let context;
  let videoEnabled = false;
  try {
    context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      recordVideo: { dir: SHOTS, size: { width: 1280, height: 800 } },
    });
    videoEnabled = true;
    console.log("recordVideo context created");
  } catch (e) {
    console.log("recordVideo NOT available, continuing with stills only:", e.message);
    context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  }
  const page = await context.newPage();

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
  await page.type("#agentText", "pay Alice 0.5 USDC for design work");
  await page.click("#parseBtn");
  await page.waitForFunction(
    () => document.getElementById("agentResult").textContent.includes("payeeName"),
    { timeout: 15000 }
  );
  await sleep(400);
  await page.screenshot({ path: path.join(SHOTS, "02-agent-parse.png") });
  console.log("shot 02-agent-parse");

  // 3. Parse + create invoice on-chain (real testnet tx via the server operator)
  await page.click("#invoiceBtn");
  await page.waitForFunction(
    () => document.getElementById("agentResult").textContent.includes("Invoice created on-chain"),
    { timeout: 90000 }
  );
  await sleep(400);
  await page.screenshot({ path: path.join(SHOTS, "03-invoice-created.png") });
  const resultText = await page.$eval("#agentResult", (el) => el.textContent);
  const idMatch = resultText.match(/ID:\s*(0x[0-9a-fA-F]{64})/);
  const requestId = idMatch ? idMatch[1] : null;
  console.log("shot 03-invoice-created", "requestId:", requestId);
  console.log("invoice result:", resultText);
  if (!requestId) throw new Error("could not read request id from invoice result");

  // Owner = funder (alice), agent = operator (bob) — from deployments/verification-aevum.json
  const verification = JSON.parse(readFileSync(path.join(ROOT, "deployments", "verification-aevum.json"), "utf8"));
  const owner = verification.funder;
  const agent = verification.operator;

  // 4. Run the agent payment from the budget, through the UI
  await page.type("#agentPayId", requestId);
  await page.type("#agentPayOwner", owner);
  await page.type("#agentPayAgent", agent);
  await page.click("#agentPayBtn");
  await page.waitForFunction(
    () => document.getElementById("agentPayResult").textContent.includes("executed"),
    { timeout: 90000 }
  );
  await sleep(400);
  await page.screenshot({ path: path.join(SHOTS, "04-agent-pay.png") });
  const payText = await page.$eval("#agentPayResult", (el) => el.textContent);
  console.log("shot 04-agent-pay", "agentPay result:", payText);

  // 5. My links: refresh and show the Paid request
  await page.click('[data-tab="mine"]');
  await sleep(300);
  await page.click("#refreshMineBtn");
  await page.waitForFunction(() => document.querySelectorAll("#mineList .card").length > 0, { timeout: 90000 });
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
    { timeout: 30000 }
  );
  await sleep(400);
  await page.screenshot({ path: path.join(SHOTS, "06-pay-detail.png") });
  console.log("shot 06-pay-detail");

  // Close the context first: that finalizes the video file, if any.
  let videoPath = null;
  try {
    const v = page.video();
    await context.close();
    if (v) {
      videoPath = await v.path();
      console.log("video path:", videoPath, "exists:", existsSync(videoPath));
    }
  } catch (e) {
    console.log("video finalization failed:", e.message);
    try { await context.close(); } catch { /* already closed */ }
  }

  await browser.close();
  console.log("shots saved to demo/shots-aevum/");
  console.log(JSON.stringify({ requestId, videoEnabled, videoPath }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
