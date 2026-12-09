// End-to-end verification against the running PayLink server + local chain.
// Exercises: name registration, NL parse, agent invoice creation, agent-budget
// payment, direct human payment, gasless EIP-3009 relay, request listing.
// Writes a machine-readable summary to deployments/verification-local.json.
// Run: node scripts/verify-local.mjs   (server must be running on :3000)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { ethers } from "ethers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const API = "http://localhost:3000";
const RPC = "http://127.0.0.1:8545";
const U = (n) => BigInt(Math.round(n * 1e6));

const results = {};
function log(step, ok, detail = "") {
  results[step] = { ok, detail };
  console.log(`${ok ? "  ok  " : " FAIL "} ${step}${detail ? " — " + detail : ""}`);
}

async function api(path, body) {
  const res = await fetch(API + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function main() {
  const provider = new ethers.JsonRpcProvider(RPC);
  const deployment = JSON.parse(readFileSync(path.join(ROOT, "deployments", "local.json"), "utf8"));
  const linkAddr = deployment.payLink;
  const tokenAddr = deployment.token;
  const abi = JSON.parse(readFileSync(path.join(ROOT, "server", "src", "paylink-abi.json"), "utf8"));
  const tokenAbi = [
    "function approve(address spender, uint256 amount) returns (bool)",
    "function balanceOf(address account) view returns (uint256)",
    "function mint(address to, uint256 amount)",
  ];

  const signers = await provider.listAccounts();
  const funder = signers[0]; // also "alice"
  const bobSigner = signers[1]; // "bob"
  const funderAddr = await funder.getAddress();
  const bobAddr = await bobSigner.getAddress();
  const link = new ethers.Contract(linkAddr, abi, provider);
  const linkFunder = link.connect(funder);
  const token = new ethers.Contract(tokenAddr, tokenAbi, provider);

  // 1. Register names alice + bob on-chain (idempotent: skip if taken)
  if ((await link.resolveName("alice")) === ethers.ZeroAddress) {
    await (await linkFunder.registerName("alice", { type: 0 })).wait();
  }
  if ((await link.resolveName("bob")) === ethers.ZeroAddress) {
    await (await link.connect(bobSigner).registerName("bob", { type: 0 })).wait();
  }
  log("names registered (alice, bob)", (await link.resolveName("alice")) === funderAddr);

  // 2. NL parse samples
  const samples = [
    "pay Alice 50 USDC for design work",
    "send 25.5 tUSD8 to 0xE2e983125917f371040086cF08DD2A4f625b3dA3 for invoice #12",
    "pay bob 10 usd",
  ];
  for (const s of samples) {
    const p = await api("/api/agent/parse", { text: s });
    log(`parse: "${s}"`, p.confidence !== "low", JSON.stringify({ amount: p.amount, payee: p.payee, payeeName: p.payeeName, memo: p.memo }));
  }

  // 3. Agent budget: funder funds 100 (cap 30) for the operator as agent
  const operatorAddr = deployment.operatorAddress;
  await (await token.connect(funder).approve(linkAddr, U(100), { type: 0 })).wait();
  const fundTx = await linkFunder.fundAgentBudget(operatorAddr, U(100), U(30), Math.floor(Date.now() / 1000) + 86400, { type: 0 });
  await fundTx.wait();
  log("agent budget funded (100, cap 30)", true, `tx ${fundTx.hash}`);

  // 4. Agent invoice 25 USDC to Alice, then pay it from the agent budget
  const inv1 = await api("/api/agent/invoice", { text: "pay Alice 25 USDC for design work" });
  log("agent invoice created (25 to Alice)", !!inv1.id, `id ${inv1.id.slice(0, 18)}… tx ${inv1.txHash.slice(0, 18)}…`);
  const pay1 = await api("/api/agent/pay", { id: inv1.id, owner: funderAddr, agent: operatorAddr });
  log("agentPay executed from budget", !!pay1.txHash, `tx ${pay1.txHash}`);
  const req1 = await api(`/api/request/${inv1.id}`);
  log("request 1 status Paid", req1.statusLabel === "Paid", `status=${req1.statusLabel}`);

  // 5. Direct human payment: invoice 50 to Bob, funder approves + pays
  const inv2 = await api("/api/agent/invoice", { text: "pay Bob 50 USDC for design work" });
  const bobBefore = await token.balanceOf(bobAddr);
  await (await token.connect(funder).approve(linkAddr, U(50), { type: 0 })).wait();
  const payTx = await linkFunder.pay(inv2.id, { type: 0 });
  const payRc = await payTx.wait();
  const bobAfter = await token.balanceOf(bobAddr);
  log("direct pay settled (Bob +50)", bobAfter - bobBefore === U(50), `tx ${payRc.hash}`);
  const req2 = await api(`/api/request/${inv2.id}`);
  log("request 2 status Paid", req2.statusLabel === "Paid");

  // 6. Gasless: random payer wallet signs EIP-3009, relayer submits
  const payerWallet = ethers.Wallet.createRandom().connect(provider);
  await (await funder.sendTransaction({ to: payerWallet.address, value: ethers.parseEther("1"), type: 0 })).wait();
  await (await token.connect(funder).mint(payerWallet.address, U(100), { type: 0 })).wait();
  const inv3 = await api("/api/agent/invoice", { text: "pay Bob 20 USDC for review" });
  const nowSec = Math.floor(Date.now() / 1000);
  const validBefore = nowSec + 3600;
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
    value: U(20),
    validAfter: 0,
    validBefore,
    nonce,
  });
  // The invoice's payer is anyone, but the gasless flow pays from the signer.
  // The request above has no designated payer, so the relayer call is valid.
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

  // 7. Listing
  const list = await api("/api/requests");
  log("list requests", list.count >= 3, `${list.count} requests`);

  const failed = Object.values(results).filter((r) => !r.ok).length;
  mkdirSync(path.join(ROOT, "deployments"), { recursive: true });
  writeFileSync(
    path.join(ROOT, "deployments", "verification-local.json"),
    JSON.stringify({ chain: "local 44005 (ganache, Shanghai)", payLink: linkAddr, token: tokenAddr, steps: results, failed, at: new Date().toISOString() }, null, 2)
  );
  console.log(`\n${Object.keys(results).length - failed} passed, ${failed} failed — wrote deployments/verification-local.json`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("verification failed:", e.message || e);
  process.exit(1);
});
