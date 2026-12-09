// Capture the GASLESS (EIP-3009) payment flow on the REAL Aevum testnet.
// Testnet variant of scripts/shoot-aevum.mjs, same browser launch + proxy.
//
// The gasless flow needs a wallet signature, but headless Chromium has no
// MetaMask. So this script injects a minimal EIP-1193 provider
// (page.addInitScript + page.exposeFunction) backed by an ethers Wallet in
// Node. The injected provider ONLY stands in for MetaMask's popup UI: the
// EIP-712 signature is a REAL signature by the payer wallet, and the
// settlement is a REAL on-chain transaction submitted by the server relayer.
// Nothing is mocked: the signature, the relay tx and the Paid state are all
// real testnet activity.
//
// Payer: the operator wallet (0x92b8DB792EBb49b6337383094531c4775fA0262f),
// which holds 1.0 tUSD8. Its key is read from deployments/operator.key and
// used ONLY in Node to sign; it never appears on screen, in any file,
// log or report. The request is created beforehand via /api/agent/invoice
// (0.5 tUSD8 to Alice, payer = anyone) — see REQUEST_ID below.
//
// Run: node scripts/shoot-gasless-aevum.mjs   (server must be running on
// :3000, pointed at the testnet deployment)
// Output: demo/shots-aevum/07-gasless-request.png,
//         demo/shots-aevum/08-gasless-paid.png, gasless-aevum.webm
// (video is best-effort, same as shoot-aevum.mjs).
let chromium;
try {
  ({ chromium } = await import('/opt/hatch/skills/spaces/ts-runtime/dist/node_modules/playwright-core/index.mjs'));
} catch {
  ({ chromium } = await import('playwright-core'));
}
import { mkdirSync, readFileSync, existsSync, renameSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import path from "node:path";
import { ethers } from "ethers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const SHOTS = path.join(ROOT, "demo", "shots-aevum");
const APP = "http://localhost:3000/";
const POLICY = "/var/lib/hatch-browser/rootfs-base/usr/share/hatch/chromium/webgl-allowed-domains.txt";
const RPC_URL = "https://rpc-test.qday.info";

// Request created before this run via /api/agent/invoice:
// "pay Alice 0.5 USDC for gasless demo" — 0.5 tUSD8 to Alice, payer anyone.
const REQUEST_ID = "0x2bbd5e7531c0b3eb365a6d261d792367ba981a3313f3a9086a946e61fa49eda3";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // Payer wallet lives in Node only. Never log the key.
  const operatorKey = readFileSync(path.join(ROOT, "deployments", "operator.key"), "utf8").trim();
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const payer = new ethers.Wallet(operatorKey, provider);
  console.log("gasless payer:", payer.address);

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
  const page = await context.newPage();

  // ---- injected EIP-1193 provider (stands in for MetaMask's popup UI) ----
  // Handled in Node: chain/account answers, EIP-712 signing with the payer
  // wallet, read-only calls forwarded to the public testnet RPC.
  // eth_sendTransaction is refused outright — the gasless flow never sends
  // a transaction from the wallet (the relayer submits it).
  const READ_METHODS = new Set([
    "eth_call", "eth_getBalance", "eth_blockNumber", "eth_getTransactionCount",
    "eth_gasPrice", "eth_estimateGas", "eth_getTransactionReceipt",
    "eth_getTransactionByHash", "eth_getCode", "eth_getLogs",
  ]);
  await page.exposeFunction("__paylinkRpc", async (method, params) => {
    params = params || [];
    if (method === "eth_chainId") return "0xabe5";
    if (method === "net_version") return "44005";
    if (method === "eth_requestAccounts" || method === "eth_accounts") return [payer.address];
    if (method === "wallet_switchEthereumChain" || method === "wallet_addEthereumChain") return null;
    if (method === "eth_sendTransaction" || method === "eth_sendRawTransaction") {
      throw new Error("sendTransaction is not supported by the injected provider");
    }
    if (method === "eth_signTypedData_v4") {
      const [, data] = params;
      const payload = typeof data === "string" ? JSON.parse(data) : data;
      const { EIP712Domain, ...types } = payload.types || {};
      const sig = await payer.signTypedData(payload.domain, types, payload.message);
      return sig;
    }
    if (READ_METHODS.has(method)) {
      const res = await fetch(RPC_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      const body = await res.json();
      if (body.error) throw new Error(body.error.message || JSON.stringify(body.error));
      return body.result;
    }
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
  }, payer.address);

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

  // 1. Connect the injected wallet.
  await page.click("#connectBtn");
  await page.waitForFunction(
    () => document.getElementById("netBadge").textContent.includes("Aevum testnet"),
    { timeout: 30000 }
  );
  await sleep(500);
  console.log("wallet connected:", await page.$eval("#netBadge", (el) => el.textContent));

  // 2. Pay tab: load the gasless request, showing Open status.
  await page.click('[data-tab="pay"]');
  await sleep(300);
  await page.type("#payId", REQUEST_ID);
  await page.click("#loadBtn");
  await page.waitForFunction(
    () => document.getElementById("payDetail").textContent.includes("Open"),
    { timeout: 30000 }
  );
  await sleep(500);
  await page.screenshot({ path: path.join(SHOTS, "07-gasless-request.png") });
  console.log("shot 07-gasless-request");

  // 3. Gasless: sign the EIP-3009 authorisation (injected provider signs in
  //    Node with the real payer key), relayer submits, request flips to Paid.
  await page.click("#gaslessBtn");
  await page.waitForFunction(
    () => document.getElementById("payResult").textContent.includes("Paid gaslessly!"),
    { timeout: 180000 }
  );
  const payText = await page.$eval("#payResult", (el) => el.textContent);
  console.log("gasless pay result:", payText);
  const txMatch = payText.match(/0x[0-9a-fA-F]{64}/);
  console.log("relay tx:", txMatch ? txMatch[0] : "(none found in text)");
  await page.waitForFunction(
    () => document.getElementById("payDetail").textContent.includes("Paid"),
    { timeout: 60000 }
  );
  await sleep(500);
  await page.screenshot({ path: path.join(SHOTS, "08-gasless-paid.png") });
  console.log("shot 08-gasless-paid");

  // Close the context first: that finalizes the video file, if any.
  let videoPath = null;
  try {
    const v = page.video();
    await context.close();
    if (v) {
      videoPath = await v.path();
      const finalPath = path.join(SHOTS, "gasless-aevum.webm");
      if (videoPath && existsSync(videoPath) && videoPath !== finalPath) renameSync(videoPath, finalPath);
      videoPath = finalPath;
      console.log("video path:", videoPath, "exists:", existsSync(videoPath));
    }
  } catch (e) {
    console.log("video finalization failed:", e.message);
    try { await context.close(); } catch { /* already closed */ }
  }

  await browser.close();
  console.log("shots saved to demo/shots-aevum/");
  console.log(JSON.stringify({ requestId: REQUEST_ID, relayTx: txMatch ? txMatch[0] : null, videoEnabled, videoPath }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
