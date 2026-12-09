# PayLink — stablecoin payment links for humans & AI agents

**Aevum Builder Challenge #1 (QDay) · DoraHacks · solo entry: Claire Yao**

PayLink lets anyone create a stablecoin payment request on the Aevum testnet,
share it as a link, and get paid in **tUSD8** — no account, no app install.
An AI agent can do the same from one plain-language sentence
("pay Alice 50 USDC for design work"), and can settle invoices from a
**capped agent budget** the owner funds, revokes, and refunds. Agents never
hold the owner's keys. Payers who hold no gas token can pay **gasless** via an
EIP-3009 signed authorisation relayed by the server.

> **Status (9 Dec 2026):** PayLink is **deployed on the Aevum testnet** —
> contract `0x57D4678286D3F666481a5579A4Cd646728759174` (block 5278635,
> deploy tx `0x5c24560635c7130b78e9bae6f71ba73a6d394098f415ada21e3efc5104646508`).
> Verified end-to-end on the testnet the same evening: 12 of 13 live-flow
> steps passed (the dashboard list endpoint timed out during the run; fixed
> the same evening — it now scans from the deploy block and returns the 3
> requests in ~2.5 s).
> Local chain: 22/22 contract tests, 13/13 live flow.
> Details: [docs/SUBMISSION.md](docs/SUBMISSION.md).

- Hackathon: https://dorahacks.io/hackathon/qday/detail
- Live demo: https://paylink-bbr.pages.dev/ — open it, connect MetaMask on
  Aevum testnet (chain 44005), create a link and pay it in tUSD8 from the
  faucet. The public demo runs the frontend only: create / pay / view-by-link
  work in the browser; the Agent console, "My links" list and gasless relay
  need the server (Docker or local, below).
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

## Run it with Docker

```bash
docker build -t paylink .
docker run -p 3000:3000 paylink
# Full function (agent endpoints + gasless relay) needs a testnet operator key:
# docker run -p 3000:3000 -e OPERATOR_PRIVATE_KEY=0x... paylink
# Without it, wallet flows work; agent endpoints return 503.
```

No secrets are baked into the image: `.dockerignore` excludes `server/.env`
and `deployments/*.key`; the contract address comes from
`deployments/aevum.json` (public on-chain data).

## Tests & verification

```bash
node contracts/test/paylink.test.mjs   # 22 contract tests (ganache) — all passing
node scripts/verify-local.mjs         # 13-step live flow against server+chain — all passing
node scripts/verify-aevum.mjs         # 13-step live flow against the real testnet — 12/13 (list endpoint timeout)
node scripts/shoot.mjs               # re-captures the 6 demo screenshots
bash scripts/make-video.sh           # rebuilds demo/paylink-demo.mp4 from the shots
```

Latest verified run (9 Dec 2026, Aevum testnet 44005):

| Check | Result |
|---|---|
| Live flow (13 steps, amounts scaled: budget 2 / cap 1, invoices 0.5) | 12/13 pass — names, parse ×3, budget, agent invoice + agentPay, direct pay, gasless relay, 3 requests Paid |
| List via API | FAIL during the run — `/api/requests` timed out after 240 s (full-history scan from block 0); on-chain count confirms 3 requests, all Paid. Fixed afterwards: the scan starts at the deploy block (5278635) and now returns the 3 requests in ~2.5 s. |
| Full log | [deployments/verification-aevum.json](deployments/verification-aevum.json) |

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

Aevum testnet deployment (9 Dec 2026):

- PayLink: `0x57D4678286D3F666481a5579A4Cd646728759174` (block 5278635, deploy tx `0x5c24560635c7130b78e9bae6f71ba73a6d394098f415ada21e3efc5104646508`)
- Explorer: https://explorer-test.qday.info/address/0x57D4678286D3F666481a5579A4Cd646728759174
- Chain ID **44005**, RPC `https://rpc-test.qday.info`
- tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals, EIP-2612 + EIP-3009)

## Deploy to the Aevum testnet

```bash
node scripts/deploy.mjs --network aevum        # writes deployments/aevum.json
```

Deployed 9 Dec 2026 — see the addresses above. The server reads
`deployments/aevum.json` automatically (or `PAYLINK_ADDRESS` in
`server/.env`).

## Safety rails (server operator)

The operator key only ever sends transactions to the PayLink contract, only
for the exact request amount, and every send is simulated first. Agent
signatures are valid for 1 hour. API: 20 req/min per IP, 50 operator sends/day.

## Roadmap & business model

**Challenge tracks covered:** Decentralized Payments (the payment-link
flow), Native AI Assistants (plain-language invoices + capped agent
budgets), Confirmation of Payee (the name registry: pay `alice`, not
`0x…`, and the registry confirms the payee before you pay).

**Why this exists:** getting paid in stablecoin is still awkward — paste an
address, hold gas, and AI agents cannot pay at all without holding keys.
PayLink makes a payment a shareable link and gives agents a capped budget
instead of a key.

**Business model:** free for individuals. The paying customers are
merchants and agent operators: (1) agent operators who run AI agents that
must pay for tools, data, or services — they pay for the budget primitive,
because it is the only way to let an agent spend without handing it a key;
(2) merchants, freelancers, and small sellers who invoice in stablecoin —
they pay per settled payment (or a monthly plan) for higher agent-budget
limits, team workspaces, and settlement reporting. The agent-budget
primitive is the paid feature — it is what businesses need and individuals
do not.

**Who pays and why (distribution):** QDay mainnet builder program
(participants get a fast track); agent frameworks (AgentKit / Eliza-style
integrations, so an agent pays from a budget inside the framework it
already runs in); merchant onboarding starting with freelancers and small
sellers who already invoice in stablecoin.

**Path to mainnet:** redeploy on QDay mainnet when it launches, swap tUSD8
for the mainnet stablecoin, keep the same contract interface so demo links
and the Docker image carry over.

**Honest status:** pre-launch. No user interviews, waitlist, or paying
users yet, and none are claimed. Validation so far is the challenge's own
problem definition plus a working product on the real testnet — not market
validation.

**Roadmap:**
- Now (Dec 2026): testnet live, public demo, Docker image, 12/13 live-flow
  verification on the real testnet.
- Next: mainnet redeployment and the first merchant onboarding (see above).
- Later: recurring invoices and payroll (the same request primitive with a
  schedule), multi-stablecoin support, and a merchant dashboard.

## Third-party licenses

- PayLink code: MIT (see `LICENSE`).
- ethers v6 (MIT, © Richard Moore): vendored in
  `app/vendor/ethers.umd.min.js`; its license is copied at
  `app/vendor/LICENSE.md`. The public demo loads the same version from the
  jsDelivr CDN.
- Dev tooling only: solc (compile) and ganache (local testing).

## Repo layout

```
contracts/src/PayLink.sol      the contract (original, no dependencies)
contracts/test/                MockUSD8 + 22 contract tests
server/src/                    API + agent endpoint + NL parser (no framework)
app/                           frontend (vanilla JS + vendored ethers v6)
Dockerfile                     one-image build (serves app + API on :3000)
scripts/                       compile / deploy / local-setup / verify / shoot / make-video / pages-build / pages-deploy
docs/                          ARCHITECTURE.md, SUBMISSION.md
demo/                          paylink-demo.mp4, shots/
deployments/                   local.json, aevum.json, verification-local.json, verification-aevum.json
pages-deploy/                  Cloudflare Pages worker build for the public demo (dist/ is generated, not committed)
```
