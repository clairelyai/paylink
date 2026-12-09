// PayLink server — static frontend + agent API.
// No framework: Node built-in http + ethers only.
//
// Endpoints:
//   GET  /                       -> frontend
//   GET  /api/health             -> { ok, chainId, payLink, token }
//   GET  /api/config             -> chain, rpc, explorer, contract + token addresses
//   GET  /api/request/:id        -> one request, from chain
//   GET  /api/requests?address=  -> requests involving an address (chunked logs)
//   POST /api/agent/parse        { text } -> structured invoice (no chain write)
//   POST /api/agent/invoice      { text } or { payee, payeeName, amount, memo, expiryHours }
//                                -> creates the request on-chain with the operator
//                                   key, returns { id, link, txHash }
//   POST /api/agent/pay          { id, owner, agent } -> executes agentPay via relayer key
//   POST /api/relay/pay          { id, from, validAfter, validBefore, signature }
//                                -> submits gasless EIP-3009 payment
//
// Env (see server/.env.example):
//   PORT, RPC_URL, CHAIN_ID, PAYLINK_ADDRESS, TUSD8_ADDRESS,
//   OPERATOR_PRIVATE_KEY (testnet-only operator/relayer key), RELAYER_DAILY_CAP
//
// Relayer rails (per the Aevum kit's advice): only our PayLink contract,
// only the request's own amount, skip already-paid requests, simulate with
// eth_call before sending, 1-hour signature window, per-IP rate limit,
// daily cap, in-memory counters.
import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { ethers } from "ethers";
import { parsePaymentText } from "./nl.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..", "..");
const APP_DIR = path.join(ROOT, "app");

const PORT = Number(process.env.PORT || 3000);
const RPC_URL = process.env.RPC_URL || "https://rpc-test.qday.info";
const CHAIN_ID = Number(process.env.CHAIN_ID || 44005);
const TUSD8 = process.env.TUSD8_ADDRESS || "0x456569838f1d43009A91ebA4263147Afd7233483";
const EXPLORER = "https://explorer-test.qday.info";
const DAILY_CAP = Number(process.env.RELAYER_DAILY_CAP || 50); // max relayed txs/day

// Share links: on the public testnet the link a payer opens should be the
// public demo, not this server's own origin (useless to anyone else).
// Override with SHARE_BASE; local chains fall back to location.origin.
const SHARE_BASE = process.env.SHARE_BASE || (RPC_URL === "https://rpc-test.qday.info" ? "https://paylink-bbr.pages.dev" : null);

// PayLink address: env wins, else deployments/<network>.json, else unset.
function loadPayLinkAddress() {
  if (process.env.PAYLINK_ADDRESS) return process.env.PAYLINK_ADDRESS;
  for (const net of ["aevum", "local"]) {
    const p = path.join(ROOT, "deployments", `${net}.json`);
    if (existsSync(p)) {
      try {
        return JSON.parse(readFileSync(p, "utf8")).payLink;
      } catch { /* ignore */ }
    }
  }
  return null;
}
const PAYLINK_ADDRESS = loadPayLinkAddress();

// Dashboard scan start: the contract cannot exist before its deploy block,
// so scanning from there (instead of block 0) keeps /api/requests fast on
// testnet, where the chain is already past block 5.2M.
function loadDeployBlock() {
  for (const net of ["aevum", "local"]) {
    const p = path.join(ROOT, "deployments", `${net}.json`);
    if (existsSync(p)) {
      try {
        const n = JSON.parse(readFileSync(p, "utf8")).blockNumber;
        if (Number.isInteger(n)) return n;
      } catch { /* ignore */ }
    }
  }
  return 0;
}
const DEPLOY_BLOCK = loadDeployBlock();
const ABI = JSON.parse(readFileSync(path.join(__dirname, "paylink-abi.json"), "utf8"));

const provider = new ethers.JsonRpcProvider(RPC_URL);
const linkRead = PAYLINK_ADDRESS ? new ethers.Contract(PAYLINK_ADDRESS, ABI, provider) : null;

let operator = null;
if (process.env.OPERATOR_PRIVATE_KEY) {
  operator = new ethers.Wallet(process.env.OPERATOR_PRIVATE_KEY, provider);
}
const linkWrite = operator && PAYLINK_ADDRESS ? new ethers.Contract(PAYLINK_ADDRESS, ABI, operator) : null;

// ---- in-memory relay rails -------------------------------------------
const ipHits = new Map(); // ip -> { count, resetAt }
const DAY = 24 * 3600 * 1000;
let relayedToday = 0;
let relayDay = new Date().toISOString().slice(0, 10);
const inFlight = new Set();

// Serialize all operator-signed sends through one promise chain, with an
// in-process nonce counter. The counter is required because ganache's
// eth_getTransactionCount lags by one after a mined transaction (verified
// 2026-11-25: it returns 6 after the nonce-6 tx is already mined), which
// made rapid sequential sends reuse a nonce. The counter is initialised
// once from chain and only advanced after a broadcast is accepted, so a
// send that fails before broadcast never creates a gap.
let operatorQueue = Promise.resolve();
let operatorNonce = null;
function withOperator(fn) {
  const run = operatorQueue.then(fn, fn);
  operatorQueue = run.catch(() => {});
  return run;
}
async function operatorSend(sendFn) {
  return withOperator(async () => {
    if (operatorNonce === null) {
      operatorNonce = await provider.getTransactionCount(operator.address, "latest");
    }
    const nonce = operatorNonce;
    const tx = await sendFn(nonce); // throws before broadcast -> nonce not consumed
    operatorNonce = nonce + 1; // broadcast accepted: this nonce is now used
    return tx.wait();
  });
}

function rateLimit(ip) {
  const now = Date.now();
  const rec = ipHits.get(ip) || { count: 0, resetAt: now + 60_000 };
  if (now > rec.resetAt) {
    rec.count = 0;
    rec.resetAt = now + 60_000;
  }
  rec.count += 1;
  ipHits.set(ip, rec);
  return rec.count <= 20; // 20 req/min per IP
}
function dailyCapOk() {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== relayDay) {
    relayDay = today;
    relayedToday = 0;
  }
  return relayedToday < DAILY_CAP;
}

// ---- helpers ----------------------------------------------------------
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

function requireLink(res) {
  if (!linkRead) {
    sendJson(res, 503, { error: "PayLink not deployed yet: set PAYLINK_ADDRESS or run scripts/deploy.mjs" });
    return false;
  }
  return true;
}

async function resolvePayee(payee, payeeName) {
  if (payee && ethers.isAddress(payee)) return { address: payee, resolvedFrom: "address" };
  if (payeeName && linkRead) {
    const addr = await linkRead.resolveName(payeeName.toLowerCase());
    if (addr && addr !== ethers.ZeroAddress) return { address: addr, resolvedFrom: `name:${payeeName}` };
    return { address: null, error: `name '${payeeName}' is not registered on-chain` };
  }
  return { address: null, error: "no payee address or registered name" };
}

function requestToJson(id, r) {
  return {
    id,
    creator: r.creator,
    payee: r.payee,
    payer: r.payer,
    amount: r.amount.toString(),
    amountDisplay: (Number(r.amount) / 1e6).toString(),
    expiry: Number(r.expiry),
    memoHash: r.memoHash,
    status: Number(r.status), // 0 Open, 1 Paid, 2 Cancelled
    statusLabel: ["Open", "Paid", "Cancelled"][Number(r.status)],
    explorer: `${EXPLORER}/address/${PAYLINK_ADDRESS}`,
  };
}

// ---- HTTP server ------------------------------------------------------
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const ip = req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.socket.remoteAddress || "unknown";

    if (!rateLimit(ip)) return sendJson(res, 429, { error: "rate limited: 20 req/min per IP" });

    // ---- static frontend ----
    if (req.method === "GET") {
      const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\//, "");
      const filePath = path.join(APP_DIR, rel);
      if (filePath.startsWith(APP_DIR) && existsSync(filePath)) {
        const { statSync } = await import("node:fs");
        if (statSync(filePath).isFile()) {
          res.writeHead(200, { "Content-Type": MIME[path.extname(filePath)] || "application/octet-stream" });
          return res.end(readFileSync(filePath));
        }
      }
    }

    // ---- API ----
    if (url.pathname === "/api/health" && req.method === "GET") {
      const block = await provider.getBlockNumber().catch(() => null);
      return sendJson(res, 200, { ok: true, chainId: CHAIN_ID, payLink: PAYLINK_ADDRESS, token: TUSD8, block });
    }

    if (url.pathname === "/api/config" && req.method === "GET") {
      return sendJson(res, 200, {
        chainId: CHAIN_ID,
        rpc: RPC_URL,
        explorer: EXPLORER,
        payLink: PAYLINK_ADDRESS,
        token: TUSD8,
        tokenDecimals: 6,
        shareBase: SHARE_BASE,
        operator: operator ? operator.address : null,
      });
    }

    if (url.pathname.startsWith("/api/request/") && req.method === "GET") {
      if (!requireLink(res)) return;
      const id = url.pathname.split("/").pop();
      const r = await linkRead.getRequest(id);
      if (r.creator === ethers.ZeroAddress) return sendJson(res, 404, { error: "request not found" });
      return sendJson(res, 200, requestToJson(id, r));
    }

    if (url.pathname === "/api/requests" && req.method === "GET") {
      if (!requireLink(res)) return;
      const address = (url.query?.address || url.searchParams.get("address") || "").toLowerCase();
      const fromBlock = DEPLOY_BLOCK;
      const latest = await provider.getBlockNumber();
      const out = [];
      // Aevum caps eth_getLogs at 1,000 blocks: read in chunks.
      for (let from = fromBlock; from <= latest; from += 1000) {
        const to = Math.min(from + 999, latest);
        const logs = await linkRead.queryFilter(linkRead.filters.RequestCreated, from, to);
        for (const log of logs) {
          const r = await linkRead.getRequest(log.args.id);
          const j = requestToJson(log.args.id, r);
          if (!address || j.creator.toLowerCase() === address || j.payee.toLowerCase() === address || j.payer.toLowerCase() === address) {
            out.push(j);
          }
        }
      }
      out.sort((a, b) => b.id.localeCompare(a.id));
      return sendJson(res, 200, { count: out.length, requests: out.slice(0, 100) });
    }

    if (url.pathname === "/api/agent/parse" && req.method === "POST") {
      const body = await readBody(req);
      const parsed = parsePaymentText(body.text || "");
      let resolved = null;
      if (parsed.payeeName && linkRead) {
        const addr = await linkRead.resolveName(parsed.payeeName).catch(() => ethers.ZeroAddress);
        resolved = addr !== ethers.ZeroAddress ? addr : null;
      }
      return sendJson(res, 200, { ...parsed, resolvedAddress: resolved });
    }

    if (url.pathname === "/api/agent/invoice" && req.method === "POST") {
      if (!requireLink(res)) return;
      if (!linkWrite) return sendJson(res, 503, { error: "operator key not configured (OPERATOR_PRIVATE_KEY)" });
      const body = await readBody(req);
      let parsed = body.text ? parsePaymentText(body.text) : null;
      const payeeInput = body.payee || parsed?.payee || null;
      const payeeName = body.payeeName || parsed?.payeeName || null;
      const amountUnits = body.amountUnits || parsed?.amountUnits || null;
      const memo = body.memo || parsed?.memo || "";
      const expiryHours = Number(body.expiryHours ?? 24);
      if (!amountUnits) return sendJson(res, 400, { error: "no amount parsed", parsed });
      const { address, error } = await resolvePayee(payeeInput, payeeName);
      if (!address) return sendJson(res, 400, { error, parsed });
      const expiry = expiryHours > 0 ? Math.floor(Date.now() / 1000) + expiryHours * 3600 : 0;
      const memoHash = ethers.keccak256(ethers.toUtf8Bytes(memo));
      // The operator creates the request; the request's payee is the parsed
      // payee and the operator is only the creator (msg.sender).
      const receipt = await operatorSend((nonce) =>
        linkWrite.createRequest(address, ethers.ZeroAddress, amountUnits, expiry, memoHash, { type: 0, nonce })
      );
      const created = receipt.logs.map((l) => { try { return linkWrite.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "RequestCreated");
      const id = created.args.id;
      return sendJson(res, 200, {
        id,
        link: `/pay/${id}`,
        txHash: receipt.hash,
        explorer: `${EXPLORER}/tx/${receipt.hash}`,
        payee: address,
        amount: amountUnits,
        memo,
        parsed,
      });
    }

    if (url.pathname === "/api/agent/pay" && req.method === "POST") {
      if (!requireLink(res)) return;
      if (!linkWrite) return sendJson(res, 503, { error: "operator key not configured (OPERATOR_PRIVATE_KEY)" });
      if (!dailyCapOk()) return sendJson(res, 429, { error: "daily relay cap reached" });
      const body = await readBody(req);
      const { id, owner, agent } = body;
      if (!id || !owner || !agent) return sendJson(res, 400, { error: "id, owner and agent are required" });
      if (inFlight.has(id)) return sendJson(res, 409, { error: "payment already in flight for this request" });
      const r = await linkRead.getRequest(id);
      if (r.status !== 0n) return sendJson(res, 409, { error: "request is not open" });
      inFlight.add(id);
      try {
        const receipt = await operatorSend(async (nonce) => {
          // Simulate first: surfaces cap/expiry/budget errors before spending gas.
          await linkWrite.agentPay.staticCall(id, owner, agent, { type: 0 });
          return linkWrite.agentPay(id, owner, agent, { type: 0, nonce });
        });
        relayedToday += 1;
        return sendJson(res, 200, { ok: true, txHash: receipt.hash, explorer: `${EXPLORER}/tx/${receipt.hash}` });
      } finally {
        inFlight.delete(id);
      }
    }

    if (url.pathname === "/api/relay/pay" && req.method === "POST") {
      if (!requireLink(res)) return;
      if (!linkWrite) return sendJson(res, 503, { error: "operator key not configured (OPERATOR_PRIVATE_KEY)" });
      if (!dailyCapOk()) return sendJson(res, 429, { error: "daily relay cap reached" });
      const body = await readBody(req);
      const { id, from, validAfter, validBefore, signature } = body;
      if (!id || !from || !signature || validBefore === undefined) {
        return sendJson(res, 400, { error: "id, from, validBefore and signature are required" });
      }
      const nowSec = Math.floor(Date.now() / 1000);
      if (validBefore > nowSec + 3600) return sendJson(res, 400, { error: "signature window exceeds 1 hour" });
      if (inFlight.has(id)) return sendJson(res, 409, { error: "payment already in flight for this request" });
      const r = await linkRead.getRequest(id);
      if (r.status !== 0n) return sendJson(res, 409, { error: "request is not open" });
      inFlight.add(id);
      try {
        const receipt = await operatorSend(async (nonce) => {
          await linkWrite.payWithAuthorization.staticCall(id, from, validAfter || 0, validBefore, signature, { type: 0 });
          return linkWrite.payWithAuthorization(id, from, validAfter || 0, validBefore, signature, { type: 0, nonce });
        });
        relayedToday += 1;
        return sendJson(res, 200, { ok: true, txHash: receipt.hash, explorer: `${EXPLORER}/tx/${receipt.hash}` });
      } finally {
        inFlight.delete(id);
      }
    }

    return sendJson(res, 404, { error: "not found" });
  } catch (e) {
    console.error(e);
    return sendJson(res, 500, { error: e.reason || e.message || "internal error" });
  }
});

server.listen(PORT, () => {
  console.log(`PayLink server on http://localhost:${PORT}`);
  console.log(`chain ${CHAIN_ID} rpc ${RPC_URL}`);
  console.log(`PayLink: ${PAYLINK_ADDRESS || "(not deployed — set PAYLINK_ADDRESS or deploy first)"}`);
  console.log(`operator: ${operator ? operator.address : "(not configured)"}`);
});
