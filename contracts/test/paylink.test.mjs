// PayLink test suite — runs against a local ganache chain configured like
// Aevum testnet (chain 44005, Shanghai hardfork) with MockUSD8 standing in
// for tUSD8. Covers: create/pay/cancel, expiry, designated payer, names,
// agent budgets (cap/expiry/revoke) and gasless EIP-3009 payment.
// Run:  node contracts/test/paylink.test.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import solc from "solc";
import ganache from "ganache";
import { ethers } from "ethers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(__dirname, "..", "src", "PayLink.sol");
const MOCK = path.join(__dirname, "MockUSD8.sol");

let pass = 0;
let fail = 0;
function check(name, cond, extra = "") {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name} ${extra}`);
  }
}

async function main() {
  console.log("== PayLink tests (local Aevum-like chain) ==\n");

  // ---- compile -------------------------------------------------------
  const input = {
    language: "Solidity",
    sources: {
      "PayLink.sol": { content: readFileSync(SRC, "utf8") },
      "MockUSD8.sol": { content: readFileSync(MOCK, "utf8") },
    },
    settings: {
      evmVersion: "shanghai",
      optimizer: { enabled: true, runs: 200 },
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (output.errors || []).filter((e) => e.severity === "error");
  if (errors.length > 0) {
    console.error("compile errors:", JSON.stringify(errors, null, 2));
    process.exit(1);
  }
  const payLinkCompiled = output.contracts["PayLink.sol"].PayLink;
  const mockCompiled = output.contracts["MockUSD8.sol"].MockUSD8;
  console.log("compiled PayLink.sol + MockUSD8.sol (evmVersion: shanghai)");

  // ---- local chain ---------------------------------------------------
  const server = ganache.server({
    chain: { chainId: 44005, hardfork: "shanghai" },
    wallet: { totalAccounts: 10, defaultBalance: 1000 },
    logging: { quiet: true },
  });
  await server.listen(8545);
  const provider = new ethers.JsonRpcProvider("http://127.0.0.1:8545");
  const [deployer, alice, bob, agent, relayer] = (await provider.listAccounts()).slice(0, 5);
  const deployerAddr = await deployer.getAddress();
  const aliceAddr = await alice.getAddress();
  const bobAddr = await bob.getAddress();
  const agentAddr = await agent.getAddress();
  console.log(`chain 44005 up; deployer ${deployerAddr}\n`);

  const MockFactory = new ethers.ContractFactory(mockCompiled.abi, "0x" + mockCompiled.evm.bytecode.object, deployer);
  const token = await MockFactory.deploy();
  await token.waitForDeployment();
  const tokenAddr = await token.getAddress();
  console.log(`MockUSD8 deployed at ${tokenAddr}`);

  const LinkFactory = new ethers.ContractFactory(payLinkCompiled.abi, "0x" + payLinkCompiled.evm.bytecode.object, deployer);
  const link = await LinkFactory.deploy(tokenAddr);
  await link.waitForDeployment();
  const linkAddr = await link.getAddress();
  console.log(`PayLink deployed at ${linkAddr}\n`);

  const mint = async (to, amount) => token.mint(to, amount);
  const U = (n) => BigInt(Math.round(n * 1e6)); // tUSD8 has 6 decimals
  const now = async () => (await provider.getBlock("latest")).timestamp;

  // fund test accounts
  await mint(aliceAddr, U(1000));
  await mint(bobAddr, U(1000));
  await mint(agentAddr, U(1000));
  await mint(deployerAddr, U(1000));

  // ---- 1. create + pay (approve flow) -------------------------------
  console.log("-- create + pay --");
  const memoHash = ethers.keccak256(ethers.toUtf8Bytes("Design work - invoice #42"));
  const expiry = (await now()) + 3600;
  const tx1 = await link.connect(alice).createRequest(bobAddr, ethers.ZeroAddress, U(50), expiry, memoHash);
  const rc1 = await tx1.wait();
  const createdEv = rc1.logs.map((l) => { try { return link.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "RequestCreated");
  const reqId = createdEv.args.id;
  check("request id is 32 bytes", reqId.length === 66);
  const req = await link.getRequest(reqId);
  check("request stored open, amount 50", req.status === 0n && req.amount === U(50) && req.payee === bobAddr);

  await token.connect(alice).approve(linkAddr, U(50));
  const bobBefore = await token.balanceOf(bobAddr);
  await link.connect(alice).pay(reqId);
  const reqAfter = await link.getRequest(reqId);
  check("request Paid after pay()", reqAfter.status === 1n);
  check("payee received 50 tUSD8", (await token.balanceOf(bobAddr)) - bobBefore === U(50));
  // double-pay must revert (await the receipt: the revert only surfaces on-chain)
  let reverted = false;
  try {
    const tx = await link.connect(alice).pay(reqId);
    await tx.wait();
  } catch { reverted = true; }
  check("double pay reverts", reverted);

  // ---- 2. cancel -----------------------------------------------------
  console.log("-- cancel --");
  const tx2 = await link.connect(alice).createRequest(bobAddr, ethers.ZeroAddress, U(10), 0, ethers.ZeroHash);
  const id2 = (await tx2.wait()).logs.map((l) => { try { return link.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "RequestCreated").args.id;
  await link.connect(alice).cancel(id2);
  check("cancelled request status", (await link.getRequest(id2)).status === 2n);
  reverted = false;
  try { await link.connect(bob).pay(id2); } catch { reverted = true; }
  check("paying cancelled request reverts", reverted);
  reverted = false;
  try { await link.connect(bob).cancel(id2); } catch { reverted = true; }
  check("non-creator cancel reverts", reverted);

  // ---- 3. designated payer + expiry ----------------------------------
  console.log("-- designated payer + expiry --");
  const tx3 = await link.connect(alice).createRequest(bobAddr, bobAddr, U(5), 0, ethers.ZeroHash);
  const id3 = (await tx3.wait()).logs.map((l) => { try { return link.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "RequestCreated").args.id;
  reverted = false;
  try { await link.connect(alice).pay(id3); } catch { reverted = true; }
  check("wrong payer reverts", reverted);
  const tx4 = await link.connect(alice).createRequest(bobAddr, ethers.ZeroAddress, U(5), (await now()) + 1, ethers.ZeroHash);
  const id4 = (await tx4.wait()).logs.map((l) => { try { return link.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "RequestCreated").args.id;
  await new Promise((r) => setTimeout(r, 1500));
  await provider.send("evm_mine", []);
  reverted = false;
  try { await link.connect(bob).pay(id4); } catch { reverted = true; }
  check("expired request cannot be paid", reverted);

  // ---- 4. names ------------------------------------------------------
  console.log("-- names --");
  await link.connect(alice).registerName("alice");
  check("resolveName('alice')", (await link.resolveName("alice")) === aliceAddr);
  reverted = false;
  try { await link.connect(bob).registerName("alice"); } catch { reverted = true; }
  check("duplicate name reverts", reverted);
  reverted = false;
  try { await link.connect(bob).registerName("Alice"); } catch { reverted = true; }
  check("uppercase name reverts", reverted);
  reverted = false;
  try { await link.connect(bob).registerName("ab"); } catch { reverted = true; }
  check("short name reverts", reverted);

  // ---- 5. agent budgets ----------------------------------------------
  console.log("-- agent budgets --");
  const budgetExpiry = (await now()) + 86400;
  await token.connect(deployer).approve(linkAddr, U(100));
  await link.connect(deployer).fundAgentBudget(agentAddr, U(100), U(30), budgetExpiry);
  const b = await link.agentBudgets(deployerAddr, agentAddr);
  check("budget funded 100, cap 30, active", b.balance === U(100) && b.cap === U(30) && b.active === true);

  // agent pays a 25 request from the budget
  const tx5 = await link.connect(alice).createRequest(bobAddr, agentAddr, U(25), 0, ethers.ZeroHash);
  const id5 = (await tx5.wait()).logs.map((l) => { try { return link.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "RequestCreated").args.id;
  const bobBefore2 = await token.balanceOf(bobAddr);
  await link.connect(relayer).agentPay(id5, deployerAddr, agentAddr);
  check("agentPay settled to payee", (await token.balanceOf(bobAddr)) - bobBefore2 === U(25));
  check("budget debited 25", (await link.agentBudgets(deployerAddr, agentAddr)).balance === U(75));

  // over-cap payment must revert
  const tx6 = await link.connect(alice).createRequest(bobAddr, agentAddr, U(31), 0, ethers.ZeroHash);
  const id6 = (await tx6.wait()).logs.map((l) => { try { return link.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "RequestCreated").args.id;
  reverted = false;
  try { await link.connect(relayer).agentPay(id6, deployerAddr, agentAddr); } catch { reverted = true; }
  check("over-cap agentPay reverts", reverted);

  // revoke refunds the remainder
  const depBefore = await token.balanceOf(deployerAddr);
  await link.connect(deployer).revokeAgentBudget(agentAddr);
  check("revoke refunded 75", (await token.balanceOf(deployerAddr)) - depBefore === U(75));
  check("budget inactive after revoke", (await link.agentBudgets(deployerAddr, agentAddr)).active === false);

  // ---- 6. gasless EIP-3009 payment -----------------------------------
  console.log("-- gasless EIP-3009 --");
  // Alice creates a request for herself, designated payer Bob.
  // Bob signs an EIP-3009 authorization off-chain; the relayer submits it.
  // NOTE: ganache rejects eth_signTypedData_v4 when ethers sends the payload
  // as a JSON string, so Bob signs locally with a throwaway key here.
  // MetaMask (the real flow) accepts the string form.
  const bobWallet = ethers.Wallet.createRandom().connect(provider);
  const bobWalletAddr = await bobWallet.getAddress();
  await deployer.sendTransaction({ to: bobWalletAddr, value: ethers.parseEther("1") });
  await mint(bobWalletAddr, U(1000));
  const tx7 = await link.connect(alice).createRequest(aliceAddr, bobWalletAddr, U(20), 0, ethers.ZeroHash);
  const id7 = (await tx7.wait()).logs.map((l) => { try { return link.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "RequestCreated").args.id;
  const t = await now();
  const domain = {
    name: "tUSD8",
    version: "2",
    chainId: 44005,
    verifyingContract: tokenAddr,
  };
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
  const nonce = ethers.keccak256(ethers.solidityPacked(["bytes32"], [id7]));
  const value = {
    from: bobWalletAddr,
    to: linkAddr,
    value: U(20),
    validAfter: 0,
    validBefore: t + 3600,
    nonce,
  };
  const sig = await bobWallet.signTypedData(domain, types, value);
  const aliceBefore = await token.balanceOf(aliceAddr);
  const bobBefore3 = await token.balanceOf(bobWalletAddr);
  await link.connect(relayer).payWithAuthorization(id7, bobWalletAddr, 0, t + 3600, sig);
  check(
    "gasless pay settled (bob -20, alice +20, Paid)",
    (await token.balanceOf(bobWalletAddr)) === bobBefore3 - U(20) &&
      (await token.balanceOf(aliceAddr)) === aliceBefore + U(20) &&
      (await link.getRequest(id7)).status === 1n
  );
  // replay must revert (token marks the nonce used; await the receipt)
  reverted = false;
  try {
    const tx = await link.connect(relayer).payWithAuthorization(id7, bobWalletAddr, 0, t + 3600, sig);
    await tx.wait();
  } catch { reverted = true; }
  check("replayed authorization reverts", reverted);

  await server.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
