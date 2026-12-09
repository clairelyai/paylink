// Capture the agent-budget CAP REJECTION on the REAL Aevum testnet.
// Testnet variant of scripts/shoot-gasless-aevum.mjs, same browser launch +
// proxy. Do NOT modify the earlier scripts.
//
// The existing budget (owner=funder, agent=operator) has cap 1.0, so a 0.6
// payment would NOT be rejected. This run funds it through the UI with
// amount 1.0 and cap 0.5 (fundAgentBudget tops up the balance to 2.0 and
// overwrites the cap to 0.5), then creates a 0.6 invoice and pays it from
// the budget. agentPay reverts on-chain with OverCap() (0.6 > 0.5); the
// server surfaces the revert via its pre-flight staticCall, so the app
// shows the real rejection message and no tUSD8 moves.
//
// The funder wallet (0x7a28...) funds the budget through the UI, so the
// injected EIP-1193 provider is backed by the funder key and DOES support
// eth_sendTransaction here (sign in Node, broadcast raw to the RPC) —
// unlike the gasless capture, where the wallet never sends a transaction.
// The funder key is read from deployments/deployer.key and used ONLY in
// Node to sign; it never appears on screen, in any file, log or report.
//
// Run: node scripts/shoot-cap-rejection-aevum.mjs   (server must be
// running on :3000, pointed at the testnet deployment)
// Output: demo/shots-aevum/09-cap-budget.png, 10-cap-rejection.png,
//         cap-rejection-aevum.webm (trimmed to 8-12 s), plus the raw
//         recording cap-rejection-aevum-raw.webm.
let chromium;
try {
  ({ chromium } = await import('/opt/hatch/skills/spaces/ts-runtime/dist/node_modules/playwright-core/index.mjs'));
} catch {
  ({ chromium } = await import('playwright-core'));
}
import { mkdirSync, readFileSync, existsSync, renameSync, writeFileSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { ethers } from "ethers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const SHOTS = path.join(ROOT, "demo", "shots-aevum");
const APP = "http://localhost:3000/";
const POLICY = "/var/lib/hatch-browser/rootfs-base/usr/share/hatch/chromium/webgl-allowed-domains.txt";
const RPC_URL = "https://rpc-test.qday.info";

const FUNDER = "0x7a281C75E7902c855F4786A4999d20B54439A7e8";
const OPERATOR = "0x92b8DB792EBb49b6337383094531c4775fA0262f";
const INSTRUCTION = "pay Alice 0.6 USDC for cap test";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpc(method, params) {
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: params || [] }),
  });
  const body = await res.json();
  if (body.error) throw new Error(body.error.message || JSON.stringify(body.error));
  return body.result;
}

async function main() {
  // Funder wallet lives in Node only. Never log the key.
  const funderKey = readFileSync(path.join(ROOT, "deployments", "deployer.key"), "utf8").trim();
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const funder = new ethers.Wallet(funderKey, provider);
  if (funder.address.toLowerCase() !== FUNDER.toLowerCase()) throw new Error("deployer key does not match the funder address");
  console.log("funder wallet:", funder.address);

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

  // Video-relative clock: recording starts when the page is created.
  const t0 = Date.now();
  const page = await context.newPage();
  const mark = (label) => {
    const t = (Date.now() - t0) / 1000;
    console.log(`mark ${label}: ${t.toFixed(2)}s`);
    return t;
  };

  // ---- injected EIP-1193 provider backed by the funder wallet ----
  // Read-only calls are forwarded to the public testnet RPC. Sends are
  // signed in Node with the funder key and broadcast as raw transactions.
  const READ_METHODS = new Set([
    "eth_call", "eth_getBalance", "eth_blockNumber", "eth_getTransactionCount",
    "eth_gasPrice", "eth_estimateGas", "eth_getTransactionReceipt",
    "eth_getTransactionByHash", "eth_getCode", "eth_getLogs",
    "eth_maxPriorityFeePerGas", "eth_maxFeePerGas", "eth_feeHistory",
  ]);
  await page.exposeFunction("__paylinkRpc", async (method, params) => {
    params = params || [];
    if (method === "eth_chainId") return "0xabe5";
    if (method === "net_version") return "44005";
    if (method === "eth_requestAccounts" || method === "eth_accounts") return [funder.address];
    if (method === "wallet_switchEthereumChain" || method === "wallet_addEthereumChain") return null;
    if (method === "eth_sendTransaction") {
      // ethers v6's BrowserProvider sends JSON-RPC-style fields (gas, hex
      // strings), but ethers' signTransaction wants gasLimit and BigInts.
      const raw = params[0] || {};
      const tx = {
        to: raw.to,
        data: raw.data,
        value: raw.value !== undefined ? BigInt(raw.value) : 0n,
        gasLimit: raw.gasLimit !== undefined ? BigInt(raw.gasLimit) : raw.gas !== undefined ? BigInt(raw.gas) : undefined,
        gasPrice: raw.gasPrice !== undefined ? BigInt(raw.gasPrice) : undefined,
        nonce: raw.nonce !== undefined ? Number(raw.nonce) : undefined,
        type: raw.type !== undefined ? Number(raw.type) : 0,
        chainId: 44005,
      };
      if (tx.nonce === undefined) tx.nonce = Number(await rpc("eth_getTransactionCount", [funder.address, "pending"]));
      if (tx.gasPrice === undefined) tx.gasPrice = BigInt(await rpc("eth_gasPrice", []));
      const signed = await funder.signTransaction(tx);
      return rpc("eth_sendRawTransaction", [signed]);
    }
    if (READ_METHODS.has(method)) return rpc(method, params);
    throw new Error(`unsupported method ${method}`);
  });
  await page.addInitScript((address) => {
    window.ethereum = {
      isMetaMask: true,
      chainId: "0xabe5",
      selectedAddress: address,
      request: async ({ method, params }) => window.__paylinkRpc(method, params || []),
      send: async (method, params) => {
        if (typeof method === "string") return window.__paylinkRpc(method, params || []);
        return window.__paylinkRpc(method.method, method.params || []);
      },
      on: () => {},
      removeListener: () => {},
    };
  }, funder.address);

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
  await page.waitForFunction(() => document.getElementById("configLine") && !document.getElementById("configLine").textContent.includes("Loading"), undefined, { timeout: 15000 });
  await sleep(500);

  // 1. Connect the funder wallet, open the agent tab. Retry the click once:
  //    the first sandboxed-Chromium run can be slow to settle.
  await page.click("#connectBtn");
  try {
    await page.waitForFunction(
      () => document.getElementById("netBadge").textContent.includes("Aevum testnet"),
      undefined,
      { timeout: 15000 }
    );
  } catch {
    console.log("connect retry; toast was:", await page.$eval("#toast", (el) => el.textContent));
    await page.click("#connectBtn");
    await page.waitForFunction(
      () => document.getElementById("netBadge").textContent.includes("Aevum testnet"),
      undefined,
      { timeout: 30000 }
    );
  }
  await sleep(400);
  await page.click('[data-tab="agent"]');
  await sleep(400);

  // 2. Fund the budget through the UI: amount 1.0, per-payment cap 0.5,
  //    24h. This tops the existing budget up (balance 1.0 -> 2.0) and
  //    overwrites its cap 1.0 -> 0.5.
  await page.$eval("#budgetAgent", (el) => el.scrollIntoView({ block: "center" }));
  await sleep(300);
  await page.type("#budgetAgent", OPERATOR);
  await page.type("#budgetAmount", "1.0");
  await page.type("#budgetCap", "0.5");
  await page.click("#fundBudgetBtn");
  await page.waitForFunction(
    () => document.getElementById("budgetResult").textContent.includes("Agent budget funded"),
    undefined,
    { timeout: 180000 }
  );
  await page.$eval("#budgetResult", (el) => el.scrollIntoView({ block: "center" }));
  await sleep(600);
  const tFund = mark("budget funded (cap 0.5 visible)");
  const budgetText = await page.$eval("#budgetResult", (el) => el.textContent);
  console.log("budget result:", budgetText);
  await page.screenshot({ path: path.join(SHOTS, "09-cap-budget.png") });
  console.log("shot 09-cap-budget");

  // 3. Create the 0.6 invoice from a plain-language instruction.
  await page.$eval("#agentText", (el) => el.scrollIntoView({ block: "center" }));
  await sleep(300);
  await page.type("#agentText", INSTRUCTION);
  await page.click("#invoiceBtn");
  await page.waitForFunction(
    () => document.getElementById("agentResult").textContent.includes("Invoice created on-chain"),
    undefined,
    { timeout: 120000 }
  );
  await page.$eval("#agentResult", (el) => el.scrollIntoView({ block: "center" }));
  await sleep(600);
  const tInvoice = mark("0.6 invoice created");
  const invoiceText = await page.$eval("#agentResult", (el) => el.textContent);
  console.log("invoice result:", invoiceText);
  const idMatch = invoiceText.match(/ID:\s*(0x[0-9a-fA-F]{64})/);
  const txMatch = invoiceText.match(/0x[0-9a-fA-F]{64}/g);
  const requestId = idMatch ? idMatch[1] : null;
  // The tx hash is the last 0x-hash in the result (the explorer link).
  const invoiceTx = txMatch ? txMatch[txMatch.length - 1] : null;
  console.log("requestId:", requestId, "invoiceTx:", invoiceTx);
  if (!requestId) throw new Error("could not read request id from invoice result");

  // 4. Pay from the agent budget — must be REJECTED (0.6 > 0.5 cap).
  //    Hold the app's real rejection message on screen.
  await page.$eval("#agentPayBtn", (el) => el.scrollIntoView({ block: "center" }));
  await sleep(300);
  await page.type("#agentPayId", requestId);
  await page.type("#agentPayOwner", FUNDER);
  await page.type("#agentPayAgent", OPERATOR);
  await page.click("#agentPayBtn");
  await page.waitForFunction(
    () => document.getElementById("agentPayResult").textContent.includes("❌"),
    undefined,
    { timeout: 120000 }
  );
  await page.$eval("#agentPayResult", (el) => el.scrollIntoView({ block: "center" }));
  const tReject = mark("rejection shown");
  const rejectText = await page.$eval("#agentPayResult", (el) => el.textContent);
  console.log("rejection message:", rejectText);
  await sleep(3000);
  await page.screenshot({ path: path.join(SHOTS, "10-cap-rejection.png") });
  console.log("shot 10-cap-rejection");

  // Close the context first: that finalizes the video file, if any.
  let videoPath = null;
  try {
    const v = page.video();
    await context.close();
    if (v) {
      videoPath = await v.path();
      const rawPath = path.join(SHOTS, "cap-rejection-aevum-raw.webm");
      if (videoPath && existsSync(videoPath) && videoPath !== rawPath) renameSync(videoPath, rawPath);
      videoPath = rawPath;
      console.log("raw video path:", videoPath, "exists:", existsSync(videoPath));
    }
  } catch (e) {
    console.log("video finalization failed:", e.message);
    try { await context.close(); } catch { /* already closed */ }
  }

  await browser.close();

  // ---- trim the raw recording to 8-12 s ----
  // Keep three beats: budget funded (cap 0.5), invoice created, rejection held.
  let finalVideo = videoPath;
  if (videoPath && existsSync(videoPath)) {
    try {
      const durOut = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", videoPath], { encoding: "utf8" }).trim();
      const duration = parseFloat(durOut);
      console.log("raw video duration:", duration.toFixed(2), "s");
      const segs = [
        [Math.max(0, tFund - 1.0), Math.min(duration, tFund + 2.0)],
        [Math.max(0, tInvoice - 1.0), Math.min(duration, tInvoice + 2.5)],
        [Math.max(0, tReject - 1.0), Math.min(duration, tReject + 3.0)],
      ];
      console.log("trim segments:", segs.map(([a, b]) => `${a.toFixed(2)}-${b.toFixed(2)}`).join(", "));
      const segFiles = [];
      segs.forEach(([start, end], i) => {
        const seg = path.join(SHOTS, `cap-seg-${i}.webm`);
        execFileSync("ffmpeg", [
          "-v", "error", "-y",
          "-ss", start.toFixed(2), "-to", end.toFixed(2), "-i", videoPath,
          "-vf", "scale=1280:800", "-r", "25", "-c:v", "libvpx-vp9", "-b:v", "1M",
          "-an", seg,
        ], { stdio: "inherit" });
        segFiles.push(seg);
      });
      const listFile = path.join(SHOTS, "cap-concat.txt");
      writeFileSync(listFile, segFiles.map((f) => `file '${f}'`).join("\n"));
      const outPath = path.join(SHOTS, "cap-rejection-aevum.webm");
      execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", outPath], { stdio: "inherit" });
      const outDur = parseFloat(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", outPath], { encoding: "utf8" }).trim());
      console.log("trimmed video:", outPath, outDur.toFixed(2), "s");
      segFiles.forEach((f) => { try { unlinkSync(f); } catch {} });
      try { unlinkSync(listFile); } catch {}
      finalVideo = outPath;
    } catch (e) {
      console.log("trim failed, keeping raw video:", e.message);
    }
  }

  console.log("shots saved to demo/shots-aevum/");
  console.log(JSON.stringify({ requestId, invoiceTx, rejection: rejectText, videoEnabled, finalVideo, marks: { tFund, tInvoice, tReject } }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
