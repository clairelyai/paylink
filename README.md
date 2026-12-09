# PayLink — stablecoin payment links for humans & AI agents

**Aevum Builder Challenge #1 (QDay) · DoraHacks · solo entry: Claire Yao**

PayLink lets anyone create a stablecoin payment request on the Aevum testnet,
share it as a link, and get paid in **tUSD8** — no account, no app install.
An AI agent can do the same from one plain-language sentence
("pay Alice 50 USDC for design work"), and can settle invoices from a
**capped agent budget** the owner funds, revokes, and refunds. Agents never
hold the owner's keys. Payers who hold no gas token can pay **gasless** via an
EIP-3009 signed authorisation relayed by the server.

> **Status, stated plainly (25 Nov 2026):** the app is complete and verified
> end-to-end on a local Aevum-equivalent chain (chain 44005, Shanghai EVM,
> MockUSD8 standing in for tUSD8). The real Aevum testnet deployment is
> **pending** — the deployer wallet needs tQDAY + tUSD8 from the faucet, and
> the deployment command still needs its network call approved. Nothing in
> this repo pretends the local results are testnet results: the demo video,
> the verification log and `docs/SUBMISSION.md` all say which chain each
> result came from. See [docs/SUBMISSION.md](docs/SUBMISSION.md) for the
> exact unblock steps.

- Hackathon: https://dorahacks.io/hackathon/qday/detail
- Submissions close: **11 Dec 2026, 16:00 HKT (08:00 UTC)** · Demo Day 15 Dec
- Prizes: $1,500 USDT (1st $800 / 2nd $500 / 3rd $200)
- Demo video: [demo/paylink-demo.mp4](demo/paylink-demo.mp4) (25 s, captions, no audio)
- License: MIT

## What it does

| Flow | How | Where |
|---|---|---|
| Human creates a payment link | Wallet connect (MetaMask) → create request → shareable `#/pay/<id>` link | `app/` + `PayLink.createRequest` |
| Human pays a link | Approve tUSD8 → Pay, or gasless EIP-3009 sign (no tQDAY needed) | `app/` + `PayLink.pay` / `payWithAuthorization` |
| Name registry | Register `alice` → address, pay by name instead of `0x…` | `PayLink.registerName` / `resolveName` |
| Agent invoice | Plain language → deterministic parse → on-chain invoice | `server/src/nl.js` + `/api/agent/invoice` |
| Agent budget | Owner funds tUSD8 for an agent with per-payment cap + expiry; revoke refunds the remainder | `PayLink.fundAgentBudget` / `revokeAgentBudget` / `agentPay` |
| Dashboard | "My links" lists requests with live status (Open / Paid / Expired / Cancelled) | `app/` + `/api/requests` |

## Architecture (short version)

```
app/ (static frontend, ethers v6, MetaMask) ─┐
server/src/index.js (Node, no framework)     │  HTTP :3000
  ├─ /api/agent/parse    deterministic NL parser (server/src/nl.js)
  ├─ /api/agent/invoice  creates the request on-chain (operator wallet)
  ├─ /api/agent/pay      agentPay from a funded budget
  ├─ /api/relay/pay      gasless EIP-3009 relay
  └─ /api/request(s)     reads request state from chain events
contracts/src/PayLink.sol (original, dependency-free Solidity 0.8)
  requests · name registry · agent budgets · gasless payWithAuthorization
```

Full detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run it locally

```bash
# 1. Install (Node >= 20)
bun install            # or: npm install

# 2. Start a local Aevum-equivalent chain (chain 44005, Shanghai)
npx ganache --chain.chainId 44005 --chain.hardfork shanghai --port 8545 \
  --wallet.totalAccounts 10 --wallet.defaultBalance 1000 --logging.quiet

# 3. Deploy the contracts + MockUSD8 to the local chain
node scripts/deploy.mjs --network local        # writes deployments/local.json

# 4. Start the server (serves the app + agent API on :3000)
cp server/.env.example server/.env             # optional; defaults work locally
node server/src/index.js

# 5. Open http://localhost:3000
#    Wallet flows need MetaMask pointed at the local chain; the Agent console
#    works without a wallet (it uses the server operator).
```

## Tests & verification

```bash
node contracts/test/paylink.test.mjs   # 22 contract tests (ganache) — all passing
node scripts/verify-local.mjs         # 13-step live flow against server+chain — all passing
node scripts/shoot.mjs               # re-captures the 6 demo screenshots
bash scripts/make-video.sh           # rebuilds demo/paylink-demo.mp4 from the shots
```

Latest verified run (25 Nov 2026, local chain 44005):

| Check | Result |
|---|---|
| Contract tests | 22/22 pass — create/pay/cancel, expiry, designated payer, names, agent budgets (over-cap, revoke), gasless + replay rejection |
| NL parse ×3 | `pay Alice 50 USDC for design work` → 50 / alice / "design work"; address + memo variants pass |
| Agent budget funded 100, cap 30 | tx `0xf42669…37d95` |
| Agent invoice 25 → Alice, paid from budget | invoice tx `0x48ddec…`, agentPay tx `0xaf087c…`, status **Paid** |
| Direct pay, Bob +50 tUSD8 | tx `0xea9a54…`, status **Paid** |
| Gasless EIP-3009 relay | tx `0x336a09…`, status **Paid** |
| Request listing | 11 requests |

Local deployment (ganache, chain 44005):

- PayLink: `0x4c7100f7Aa1d5c49389611355367B7e67F51cDbE`
  (deploy tx `0x4cef148608c4c329260e9655be0d7d6e0ff9c63905773ce6ab46522e58aba9d8`)
- MockUSD8 (local stand-in for tUSD8): `0x012AbC31D47c73196B62FBF779eC557DA31833F4`
- Full machine-readable log: [deployments/verification-local.json](deployments/verification-local.json)

Real Aevum testnet values (for deployment, once funded):

- Chain ID **44005**, RPC `https://rpc-test.qday.info`, explorer `https://explorer-test.qday.info`
- tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals, EIP-2612 + EIP-3009)
- Faucet contract `0xE5074CBbd046AFb491EB8692abD6cF7ECCC6dEE5`; Multicall3 `0xcA11bde05977b3631167028862bE2a173976CA11`

## Deploy to the Aevum testnet (pending)

```bash
node scripts/deploy.mjs --network aevum        # writes deployments/aevum.json
```

Blocked on two things (see [docs/SUBMISSION.md](docs/SUBMISSION.md)):

1. **Funds.** The deployer wallet `0x7a281C75E7902c855F4786A4999d20B54439A7e8`
   holds 0 tQDAY / 0 tUSD8. Claim the Discord faucet (1 tQDAY + 5 tUSD8,
   once per Discord account + address) for that address, or fund it from an
   address that already holds mainnet ETH/USDT and use the web faucet.
2. **Network approval.** The deploy command's call to the testnet RPC still
   needs its user-confirmation step approved; the script itself is ready.

After deployment: set `PAYLINK_ADDRESS` in `server/.env`, restart the server,
re-run `node scripts/verify-local.mjs` against the testnet deployment, and
re-record the demo against the live testnet.

## Safety rails (server operator)

The operator key only ever sends transactions to the PayLink contract, only
for the exact request amount, and every send is simulated first. Agent
signatures are valid for 1 hour. API: 20 req/min per IP, 50 operator sends/day.
The deployer/operator keys in `deployments/*.key` are throwaway
**testnet-only** wallets, git-ignored, and must never hold real value.

## Submission checklist

- [x] Public GitHub repo (this repo — push it; nothing here is private)
- [x] Aevum integration evidence (local chain 44005; testnet pending — see above)
- [x] Live deployment / demo — local server + chain verified; public deployment after testnet deploy
- [x] Video pitch & demo — [demo/paylink-demo.mp4](demo/paylink-demo.mp4)
- [x] Documentation — this README + [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) + [docs/SUBMISSION.md](docs/SUBMISSION.md)
- [ ] DoraHacks registration + submission — **the entrant does this herself**
      (entry and prize payout require her own identity/KYC)

## Repo layout

```
contracts/src/PayLink.sol      the contract (original, no dependencies)
contracts/test/                MockUSD8 + 22 contract tests
server/src/                    API + agent endpoint + NL parser (no framework)
app/                           frontend (vanilla JS + vendored ethers v6)
scripts/                       compile / deploy / local-setup / verify / shoot / make-video
docs/                          ARCHITECTURE.md, SUBMISSION.md
demo/                          paylink-demo.mp4, shots/
deployments/                   local.json, verification-local.json (+ *.key, git-ignored)
```
