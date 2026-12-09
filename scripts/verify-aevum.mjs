// End-to-end verification against the running PayLink server + REAL Aevum testnet.
// Mirrors scripts/verify-local.mjs (same 13 steps) but:
//   - RPC is https://rpc-test.qday.info, reads deployments/aevum.json
//   - wallets come from env keys (no unlocked ganache accounts, no mint)
//   - amounts are scaled to the 5 tUSD8 faucet drip (budget 2 / cap 1,
//     invoices 0.5 each) instead of the local 100/25/50/20
//   - the gasless payer is funded by a real tUSD8 transfer, not a mint
// Writes a machine-readable summary to deployments/verification-aevum.json.
// Run: DEPLOYER_PRIVATE_KEY=... OPERATOR_PRIVATE_KEY=... node scripts/verify-aevum.mjs
//   (server must be running on :3000, pointed at the testnet deployment)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { ethers } from "ethers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const API = "http://localhost:3000";
const RPC = "https://rpc-test.qday.info";
const U = (n) => BigInt(Math.round(n * 1e6));

const results = {};
function log(step, ok, detail = "") {
  results[step] = { ok, detail };
  console.log(`${ok ? "  ok  " : " FAIL "} ${step}${detail ? " — " + detail : ""}`);
}

async function api(path, body, timeoutMs = 30000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(API + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  } finally {
    clearTimeout(t);
  }
}

async function main() {
  const deployerKey = process.env.DEPLOYER_PRIVATE_KEY;
  const operatorKey = process.env.OPERATOR_PRIVATE_KEY;
  if (!deployerKey) throw new Error("set DEPLOYER_PRIVATE_KEY (testnet-only deployer key)");
  if (!operatorKey) throw new Error("set OPERATOR_PRIVATE_KEY (testnet-only operator key)");

  const provider = new ethers.JsonRpcProvider(RPC);
  const deployment = JSON.parse(readFileSync(path.join(ROOT, "deployments", "aevum.json"), "utf8"));
  const linkAddr = deployment.payLink;
  const tokenAddr = deployment.token;
  const deployBlock = deployment.blockNumber;
  const abi = JSON.parse(readFileSync(path.join(ROOT, "server", "src", "paylink-abi.json"), "utf8"));
  const tokenAbi = [
    "function approve(address spender, uint256 amount) returns (bool)",
    "function balanceOf(address account) view returns (uint256)",
    "function transfer(address to, uint256 amount) returns (bool)",
    "function decimals() view returns (uint8)",
  ];

  const funder = new ethers.Wallet(deployerKey, provider); // also "alice"
  const operator = new ethers.Wallet(operatorKey, provider); // agent + "bob"
  const funderAddr = funder.address;
  const operatorAddr = operator.address;
  const link = new ethers.Contract(linkAddr, abi, provider);
  const linkFunder = link.connect(funder);
  const linkOperator = link.connect(operator);
  const token = new ethers.Contract(tokenAddr, tokenAbi, provider);
  const tokenFunder = token.connect(funder);

  const startBalances = {
    funderTQDAY: (await provider.getBalance(funderAddr)).toString(),
    operatorTQDAY: (await provider.getBalance(operatorAddr)).toString(),
    funderTUSD8: (await token.balanceOf(funderAddr)).toString(),
    operatorTUSD8: (await token.balanceOf(operatorAddr)).toString(),
  };
  console.log("funder", funderAddr, "tQDAY", ethers.formatEther(startBalances.funderTQDAY), "tUSD8", Number(startBalances.funderTUSD8) / 1e6);
  console.log("operator", operatorAddr, "tQDAY", ethers.formatEther(startBalances.operatorTQDAY), "tUSD8", Number(startBalances.operatorTUSD8) / 1e6);

  if (BigInt(startBalances.funderTUSD8) < U(3)) {
    throw new Error(`funder needs >= 3 tUSD8 for this run, has ${Number(startBalances.funderTUSD8) / 1e6}`);
  }

  // Setup: make sure the operator (server relayer) has gas.
  if (BigInt(startBalances.operatorTQDAY) < ethers.parseEther("0.05")) {
    const tx = await funder.sendTransaction({ to: operatorAddr, value: ethers.parseEther("0.1"), type: 0 });
    await tx.wait();
    log("setup: operator funded with 0.1 tQDAY", true, `tx ${tx.hash}`);
  } else {
    log("setup: operator already has gas", true, `${ethers.formatEther(startBalances.operatorTQDAY)} tQDAY`);
  }

  // 1. Register names alice + bob on-chain (idempotent: skip if taken)
  if ((await link.resolveName("alice")) === ethers.ZeroAddress) {
    await (await linkFunder.registerName("alice", { type: 0 })).wait();
  }
  if ((await link.resolveName("bob")) === ethers.ZeroAddress) {
    await (await linkOperator.registerName("bob", { type: 0 })).wait();
  }
  log("names registered (alice, bob)", (await link.resolveName("alice")) === funderAddr && (await link.resolveName("bob")) === operatorAddr);

  // 2. NL parse samples (same three as the local run)
  const samples = [
    "pay Alice 50 USDC for design work",
    "send 25.5 tUSD8 to 0xE2e983125917f371040086cF08DD2A4f625b3dA3 for invoice #12",
    "pay bob 10 usd",
  ];
  for (const s of samples) {
    const p = await api("/api/agent/parse", { text: s });
    log(`parse: "${s}"`, p.confidence !== "low", JSON.stringify({ amount: p.amount, payee: p.payee, payeeName: p.payeeName, memo: p.memo }));
  }

  // 3. Agent budget: funder funds 2 (cap 1) for the operator as agent.
  //    Top up only what is missing, so a re-run does not double-fund.
  const budgetBefore = await link.agentBudgets(funderAddr, operatorAddr);
  const need = U(2) - budgetBefore.balance;
  let fundDetail = `existing balance ${Number(budgetBefore.balance) / 1e6}`;
  if (need > 0n) {
    await (await tokenFunder.approve(linkAddr, need, { type: 0 })).wait();
    const fundTx = await linkFunder.fundAgentBudget(operatorAddr, need, U(1), Math.floor(Date.now() / 1000) + 86400, { type: 0 });
    await fundTx.wait();
    fundDetail = `topped up ${Number(need) / 1e6} tx ${fundTx.hash}`;
  }
  const budgetAfter = await link.agentBudgets(funderAddr, operatorAddr);
  log("agent budget funded (2, cap 1)", budgetAfter.balance >= U(2) && budgetAfter.cap >= U(1) && budgetAfter.active, fundDetail);

  // 4. Agent invoice 0.5 USDC to Alice, then pay it from the agent budget
  const inv1 = await api("/api/agent/invoice", { text: "pay Alice 0.5 USDC for design work" });
  log("agent invoice created (0.5 to Alice)", !!inv1.id, `id ${inv1.id.slice(0, 18)}… tx ${inv1.txHash.slice(0, 18)}…`);
  const pay1 = await api("/api/agent/pay", { id: inv1.id, owner: funderAddr, agent: operatorAddr });
  log("agentPay executed from budget", !!pay1.txHash, `tx ${pay1.txHash}`);
  const req1 = await api(`/api/request/${inv1.id}`);
  log("request 1 status Paid", req1.statusLabel === "Paid", `status=${req1.statusLabel}`);

  // 5. Direct human payment: invoice 0.5 to Bob, funder approves + pays
  const inv2 = await api("/api/agent/invoice", { text: "pay Bob 0.5 USDC for design work" });
  const bobBefore = await token.balanceOf(operatorAddr);
  await (await tokenFunder.approve(linkAddr, U(0.5), { type: 0 })).wait();
  const payTx = await linkFunder.pay(inv2.id, { type: 0 });
  const payRc = await payTx.wait();
  const bobAfter = await token.balanceOf(operatorAddr);
  log("direct pay settled (Bob +0.5)", bobAfter - bobBefore === U(0.5), `tx ${payRc.hash}`);
  const req2 = await api(`/api/request/${inv2.id}`);
  log("request 2 status Paid", req2.statusLabel === "Paid");

  // 6. Gasless: random payer wallet signs EIP-3009, relayer submits.
  //    No mint on the real tUSD8: the funder transfers 0.5 to the payer.
  const payerWallet = ethers.Wallet.createRandom().connect(provider);
  await (await tokenFunder.transfer(payerWallet.address, U(0.5), { type: 0 })).wait();
  const inv3 = await api("/api/agent/invoice", { text: "pay Bob 0.5 USDC for review" });
  const nowSec = Math.floor(Date.now() / 1000);
  const validBefore = nowSec + 3000; // 50 min: inside the 1-hour cap with margin
  const domain = { name: "tUSD8", version: "2", chainId: 44005, verifyingContract: tokenAddr };
  const types = {
    ReceiveWithAuthorization: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce", type: "bytes32" },
    ],
  };
  const nonce = ethers.keccak256(ethers.solidityPacked(["bytes32"], [inv3.id]));
  const sig = await payerWallet.signTypedData(domain, types, {
    from: payerWallet.address,
    to: linkAddr,
    value: U(0.5),
    validAfter: 0,
    validBefore,
    nonce,
  });
  const relay = await api("/api/relay/pay", {
    id: inv3.id,
    from: payerWallet.address,
    validAfter: 0,
    validBefore,
    signature: sig,
  });
  log("gasless relay executed", !!relay.txHash, `tx ${relay.txHash}`);
  const req3 = await api(`/api/request/${inv3.id}`);
  log("request 3 status Paid", req3.statusLabel === "Paid");

  // 7. Listing: the API scans the full chain history, which is slow on
  //    testnet — allow up to 4 minutes, then fall back to a direct
  //    on-chain count from the deploy block and report both honestly.
  const listStart = Date.now();
  let listOk = false;
  let listDetail = "";
  try {
    const list = await api("/api/requests", null, 240_000);
    listOk = list.count >= 3;
    listDetail = `${list.count} requests via API in ${Math.round((Date.now() - listStart) / 1000)}s`;
  } catch (e) {
    listDetail = `API list timed out/failed after ${Math.round((Date.now() - listStart) / 1000)}s: ${e.message}`;
  }
  log("list requests (API)", listOk, listDetail);
  const latestBlock = await provider.getBlockNumber();
  const directLogs = [];
  for (let from = deployBlock; from <= latestBlock; from += 1000) {
    const to = Math.min(from + 999, latestBlock);
    directLogs.push(...(await link.queryFilter(link.filters.RequestCreated, from, to)));
  }
  log("list requests (on-chain count, direct)", directLogs.length >= 3, `${directLogs.length} RequestCreated events since deploy block ${deployBlock}`);

  const endBalances = {
    funderTQDAY: (await provider.getBalance(funderAddr)).toString(),
    operatorTQDAY: (await provider.getBalance(operatorAddr)).toString(),
    funderTUSD8: (await token.balanceOf(funderAddr)).toString(),
    operatorTUSD8: (await token.balanceOf(operatorAddr)).toString(),
  };

  const failed = Object.values(results).filter((r) => !r.ok).length;
  mkdirSync(path.join(ROOT, "deployments"), { recursive: true });
  writeFileSync(
    path.join(ROOT, "deployments", "verification-aevum.json"),
    JSON.stringify({
      chain: "aevum testnet 44005",
      payLink: linkAddr,
      token: tokenAddr,
      deployTx: deployment.deployTx,
      deployBlock,
      funder: funderAddr,
      operator: operatorAddr,
      amounts: { budget: "2", cap: "1", invoice1: "0.5", directPay: "0.5", gasless: "0.5" },
      startBalances,
      endBalances,
      steps: results,
      failed,
      at: new Date().toISOString(),
    }, null, 2)
  );
  console.log(`\n${Object.keys(results).length - failed} passed, ${failed} failed — wrote deployments/verification-aevum.json`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("verification failed:", e.message || e);
  process.exit(1);
});
