// Generate fresh throwaway TESTNET-ONLY keypairs for the deployer and the
// server operator/relayer. Private keys are written to files that are
// git-ignored and are NEVER printed. Only the public addresses are printed.
// Run once: node scripts/genkeys.mjs
import { writeFileSync, existsSync, readFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { ethers } from "ethers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");

function gen(role) {
  const wallet = ethers.Wallet.createRandom();
  return { role, address: wallet.address, privateKey: wallet.privateKey };
}

const deployer = gen("deployer");
const operator = gen("operator");

mkdirSync(path.join(ROOT, "deployments"), { recursive: true });
writeFileSync(path.join(ROOT, "deployments", "deployer.key"), deployer.privateKey + "\n", { mode: 0o600 });
writeFileSync(path.join(ROOT, "deployments", "operator.key"), operator.privateKey + "\n", { mode: 0o600 });

const envPath = path.join(ROOT, "server", ".env");
let env = "";
if (existsSync(envPath)) env = readFileSync(envPath, "utf8");
if (!env.includes("OPERATOR_PRIVATE_KEY=")) {
  env += `\nOPERATOR_PRIVATE_KEY=${operator.privateKey}\n`;
  writeFileSync(envPath, env);
}

console.log("TESTNET-ONLY throwaway wallets (fund these from the QDay Discord faucet: /faucet)");
console.log(`deployer: ${deployer.address}`);
console.log(`operator: ${operator.address}`);
console.log("Private keys saved to deployments/deployer.key and deployments/operator.key (git-ignored, never share).");
console.log("Operator key also added to server/.env (git-ignored).");
