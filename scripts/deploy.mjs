// Deploy PayLink to a target network and record the deployment.
// Usage:
//   node scripts/deploy.mjs --network local     (ganache on 127.0.0.1:8545, chain 44005)
//   node scripts/deploy.mjs --network aevum     (https://rpc-test.qday.info, chain 44005)
// Env:
//   DEPLOYER_PRIVATE_KEY  test-only key that funds deployment (never commit)
//   TUSD8_ADDRESS         override the tUSD8 address (default: Aevum testnet tUSD8)
// Writes: deployments/<network>.json  { chainId, payLink, token, deployTx, deployer, blockNumber }
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import solc from "solc";
import { ethers } from "ethers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");

const NETWORKS = {
  local: { rpc: "http://127.0.0.1:8545", chainId: 44005 },
  aevum: { rpc: "https://rpc-test.qday.info", chainId: 44005 },
};

const TUSD8_AEVUM = "0x456569838f1d43009A91ebA4263147Afd7233483";

async function main() {
  const args = process.argv.slice(2);
  const netArg = args[args.indexOf("--network") + 1] || "local";
  const net = NETWORKS[netArg];
  if (!net) throw new Error(`unknown network ${netArg} (local | aevum)`);

  const pk = process.env.DEPLOYER_PRIVATE_KEY;
  if (!pk) throw new Error("set DEPLOYER_PRIVATE_KEY (test-only key)");
  const tokenAddr = process.env.TUSD8_ADDRESS || TUSD8_AEVUM;

  console.log(`deploying to ${netArg} (${net.rpc}, chain ${net.chainId})`);
  const provider = new ethers.JsonRpcProvider(net.rpc);
  const chainId = Number((await provider.getNetwork()).chainId);
  if (chainId !== net.chainId) throw new Error(`wrong chain: connected to ${chainId}, expected ${net.chainId}`);
  const wallet = new ethers.Wallet(pk, provider);
  console.log(`deployer ${wallet.address}`);
  console.log(`gas balance: ${ethers.formatEther(await provider.getBalance(wallet.address))} tQDAY`);

  const source = readFileSync(path.join(ROOT, "contracts", "src", "PayLink.sol"), "utf8");
  const input = {
    language: "Solidity",
    sources: { "PayLink.sol": { content: source } },
    settings: {
      evmVersion: "shanghai",
      optimizer: { enabled: true, runs: 200 },
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (output.errors || []).filter((e) => e.severity === "error");
  if (errors.length > 0) throw new Error("compile failed: " + JSON.stringify(errors, null, 2));
  const compiled = output.contracts["PayLink.sol"].PayLink;

  const factory = new ethers.ContractFactory(compiled.abi, "0x" + compiled.evm.bytecode.object, wallet);
  const contract = await factory.deploy(tokenAddr, { type: 0 }); // legacy tx (Aevum quirk)
  console.log(`deploy tx: ${contract.deploymentTransaction().hash}`);
  await contract.waitForDeployment();
  const address = await contract.getAddress();
  const receipt = await provider.getTransactionReceipt(contract.deploymentTransaction().hash);
  console.log(`PayLink deployed at ${address} (block ${receipt.blockNumber})`);

  // sanity: token() points at tUSD8
  const onChain = new ethers.Contract(address, compiled.abi, provider);
  const tokenOnChain = await onChain.token();
  if (tokenOnChain.toLowerCase() !== tokenAddr.toLowerCase()) {
    throw new Error(`token() mismatch: ${tokenOnChain} != ${tokenAddr}`);
  }
  console.log(`token() verified: ${tokenOnChain}`);

  mkdirSync(path.join(ROOT, "deployments"), { recursive: true });
  const record = {
    network: netArg,
    chainId: net.chainId,
    rpc: net.rpc,
    payLink: address,
    token: tokenAddr,
    deployTx: contract.deploymentTransaction().hash,
    deployer: wallet.address,
    blockNumber: receipt.blockNumber,
    explorer: `https://explorer-test.qday.info/address/${address}`,
    deployedAt: new Date().toISOString(),
  };
  writeFileSync(path.join(ROOT, "deployments", `${netArg}.json`), JSON.stringify(record, null, 2));
  console.log(`wrote deployments/${netArg}.json`);
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
