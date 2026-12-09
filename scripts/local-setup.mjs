// Local end-to-end setup: deploys MockUSD8 + PayLink to a local ganache
// chain configured like Aevum (chain 44005, Shanghai hardfork), funds the
// throwaway deployer/operator wallets, and writes deployments/local.json.
// Prerequisite: ganache running on 127.0.0.1:8545
//   node_modules/.bin/ganache --chain.chainId 44005 --chain.hardfork shanghai --port 8545
// Run: node scripts/local-setup.mjs
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import solc from "solc";
import { ethers } from "ethers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const RPC = "http://127.0.0.1:8545";

function compile(sources) {
  const input = {
    language: "Solidity",
    sources,
    settings: {
      evmVersion: "shanghai",
      optimizer: { enabled: true, runs: 200 },
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (output.errors || []).filter((e) => e.severity === "error");
  if (errors.length > 0) throw new Error("compile failed: " + JSON.stringify(errors, null, 2));
  return output.contracts;
}

async function main() {
  const provider = new ethers.JsonRpcProvider(RPC);
  const chainId = Number((await provider.getNetwork()).chainId);
  if (chainId !== 44005) throw new Error(`local chain is ${chainId}, expected 44005`);
  console.log("local chain 44005 up");

  const signers = await provider.listAccounts();
  const funder = signers[0];
  const funderAddr = await funder.getAddress();
  console.log(`funder ${funderAddr}`);

  const contracts = compile({
    "PayLink.sol": { content: readFileSync(path.join(ROOT, "contracts", "src", "PayLink.sol"), "utf8") },
    "MockUSD8.sol": { content: readFileSync(path.join(ROOT, "contracts", "test", "MockUSD8.sol"), "utf8") },
  });
  const mockCompiled = contracts["MockUSD8.sol"].MockUSD8;
  const linkCompiled = contracts["PayLink.sol"].PayLink;

  // Deploy MockUSD8
  const MockFactory = new ethers.ContractFactory(mockCompiled.abi, "0x" + mockCompiled.evm.bytecode.object, funder);
  const token = await MockFactory.deploy({ type: 0 });
  await token.waitForDeployment();
  const tokenAddr = await token.getAddress();
  console.log(`MockUSD8 deployed at ${tokenAddr}`);

  // Deploy PayLink against the mock
  const LinkFactory = new ethers.ContractFactory(linkCompiled.abi, "0x" + linkCompiled.evm.bytecode.object, funder);
  const link = await LinkFactory.deploy(tokenAddr, { type: 0 });
  await link.waitForDeployment();
  const linkAddr = await link.getAddress();
  const linkDeployTx = link.deploymentTransaction().hash;
  console.log(`PayLink deployed at ${linkAddr} (tx ${linkDeployTx})`);

  // Fund the throwaway deployer + operator wallets with gas + mock tUSD8
  const deployerKey = readFileSync(path.join(ROOT, "deployments", "deployer.key"), "utf8").trim();
  const operatorKey = readFileSync(path.join(ROOT, "deployments", "operator.key"), "utf8").trim();
  const deployer = new ethers.Wallet(deployerKey, provider);
  const operator = new ethers.Wallet(operatorKey, provider);
  for (const w of [deployer, operator]) {
    const tx = await funder.sendTransaction({ to: w.address, value: ethers.parseEther("10"), type: 0 });
    await tx.wait();
  }
  const U = (n) => BigInt(Math.round(n * 1e6));
  for (const addr of [deployer.address, operator.address, funderAddr]) {
    await (await token.mint(addr, U(10000), { type: 0 })).wait();
  }
  console.log(`funded deployer ${deployer.address} + operator ${operator.address} (10 ETH, 10,000 mock tUSD8 each)`);

  mkdirSync(path.join(ROOT, "deployments"), { recursive: true });
  const record = {
    network: "local",
    chainId: 44005,
    rpc: RPC,
    payLink: linkAddr,
    token: tokenAddr,
    tokenNote: "MockUSD8 (local stand-in for tUSD8)",
    deployTx: linkDeployTx,
    deployer: funderAddr,
    deployerKeyAddress: deployer.address,
    operatorAddress: operator.address,
    blockNumber: await provider.getBlockNumber(),
    deployedAt: new Date().toISOString(),
  };
  writeFileSync(path.join(ROOT, "deployments", "local.json"), JSON.stringify(record, null, 2));
  console.log("wrote deployments/local.json");
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
