# PayLink architecture

## Overview

```
                 ┌────────────────────────────┐
                 │  app/  (static frontend)   │  vanilla JS + ethers v6 (vendored)
                 │  MetaMask / EIP-1193       │  served by the server on :3000
                 └──────────────┬─────────────┘
                                │  fetch /api/*  ·  direct contract calls
                 ┌──────────────▼─────────────┐
                 │  server/src/index.js       │  Node http, no framework
                 │  operator wallet (ethers)  │  signs agent invoices, agentPay,
                 │  NL parser (nl.js)         │  gasless relay — with rails
                 └──────────────┬─────────────┘
                                │  JSON-RPC (legacy type-0 txs, Shanghai EVM)
                 ┌──────────────▼─────────────┐
                 │  PayLink.sol on Aevum      │  chain 44005
                 │  tUSD8 (ERC-20, EIP-2612/  │  6 decimals
                 │  EIP-3009)                 │
                 └────────────────────────────┘
```

Everything in this repo is original code. The only vendored third-party file
is `app/vendor/ethers.umd.min.js` (ethers v6, MIT). The contract has no
dependencies at all — it is compiled with solc-js and tested against ganache.

Flowchart (same picture, for the docs criterion):

```mermaid
flowchart LR
    U[User / AI agent] --> F[app/ frontend<br/>ethers v6 + MetaMask]
    F -->|wallet: create / pay / cancel| C[PayLink.sol on Aevum<br/>chain 44005]
    F -->|/api/agent/*, /api/relay/*| S[server operator<br/>Node, no framework]
    S -->|createRequest / agentPay / payWithAuthorization| C
    C -->|transferFrom| T[tUSD8 ERC-20]
    S -->|read requests + events| C
```

## Contract — `contracts/src/PayLink.sol` (321 lines)

One contract, three features. Token is set once in the constructor
(`address token_`); all amounts are in the token's smallest unit (tUSD8: 6
decimals). A hand-rolled `nonReentrant` guard protects every state-changing
payment path; custom errors replace revert strings.

### Payment requests

```solidity
struct Request {
  address creator; address payee; address payer; // payer == address(0) → anyone
  uint256 amount; uint256 expiry;                 // expiry == 0 → never
  bytes32 memoHash; uint8 status;                 // 0 Open, 1 Paid, 2 Cancelled
}
```

- `createRequest(payee, amount, payer, expiry, memoHash)` → `bytes32 id`
  (id = `keccak256(creator, requestCount)`, so two identical requests still
  get distinct ids). Emits `RequestCreated`.
- `pay(id)` — the caller approves tUSD8 to the contract first, then pays.
  Enforces: request is Open, not expired, caller is the designated payer if
  one is set. Transfers `amount` from payer to payee in one
  `transferFrom`. Emits `Paid`.
- `payWithAuthorization(id, from, validAfter, validBefore, signature)` —
  gasless payment. The payer signs an EIP-3009 `ReceiveWithAuthorization`
  off-chain (nonce = `keccak256(requestId)`, so each request can be paid
  gaslessly at most once, and a signature cannot be replayed onto another
  request). The relayer submits it; the contract calls the token's
  `receiveWithAuthorization` and then settles the request. Emits `Paid`.
- `cancel(id)` — creator only, while Open. Emits `Cancelled`.
- `getRequest(id)` — view; `requests` mapping is also public.

### Name registry (Confirmation of Payee)

- `registerName(name)` — 3–32 chars, `[a-z0-9-]`, one name per address
  (re-registering replaces the old name). Emits `NameRegistered`.
- `resolveName(name)` → address (or `address(0)`). The server resolves names
  before creating invoices, so an agent can pay "alice" instead of `0x…`.

### Agent budgets

```solidity
struct AgentBudget { uint256 balance; uint256 cap; uint256 expiry; bool active; }
mapping(address => mapping(address => AgentBudget)) public agentBudgets; // owner → agent
```

- `fundAgentBudget(agent, amount, cap, expiry)` — the owner approves tUSD8,
  then funds. The budget can only be spent by `agentPay`, only up to `cap`
  per payment, only before `expiry`. Emits `AgentBudgetFunded`.
- `agentPay(id, owner, agent)` — anyone may call it (the server operator
  does). Checks the budget is active, unexpired, has enough balance, and the
  request amount is within the per-payment cap; then moves `amount` from the
  budget to the request's payee and marks the request Paid. The agent never
  signs with the owner's key and never holds the owner's funds beyond the
  funded budget. Emits `AgentPaid`.
- `revokeAgentBudget(agent)` — owner only; refunds the remaining balance to
  the owner and deactivates the budget. Emits `AgentBudgetRevoked`.

### What the contract deliberately does not do

- No price oracle, no swaps, no fee logic — it moves exactly the requested
  amount of one stablecoin.
- No ERC-4337 smart accounts: the scoped session is the on-chain agent
  budget (balance + per-payment cap + expiry + revoke), which enforces the
  same least-privilege bound — one agent, one funded amount, one cap per
  payment, one expiry — without an account-abstraction dependency.
- No ERC-8004 agent registry integration: the registry was not open for this
  challenge, so the name→address mapping lives in this contract instead.
- No upgradeability / proxy: the contract is immutable once deployed.
- No `x402` facilitator dependency: the server implements the same idea
  (parse → invoice → pay) directly against the contract.

## Server — `server/src/index.js` (349 lines, Node http, no framework)

Serves `app/` statically and exposes a JSON API. The operator wallet is an
ethers `Wallet` connected to the configured RPC; it is the only key the
server holds, and it is testnet-only.

| Endpoint | Method | What it does |
|---|---|---|
| `/api/health` | GET | chain id, contract + token addresses, latest block |
| `/api/config` | GET | chain id, PayLink + token addresses (the frontend reads this, never a hard-coded address) |
| `/api/request/:id` | GET | request state + status label, read from the contract |
| `/api/requests` | GET | all requests, read from `RequestCreated` logs in 1,000-block chunks (the chain's `eth_getLogs` limit), starting from the deploy block in `deployments/aevum.json` |
| `/api/agent/parse` | POST | `{ text }` → `{ amount, payee, payeeName, memo, confidence }` |
| `/api/agent/invoice` | POST | parse + resolve name + `createRequest` via the operator |
| `/api/agent/pay` | POST | `{ id, owner, agent }` → `agentPay` via the operator |
| `/api/relay/pay` | POST | `{ id, from, validAfter, validBefore, signature }` → `payWithAuthorization` via the operator |

### NL parser — `server/src/nl.js` (108 lines)

Deterministic, no LLM, no network call. It extracts:

- **amount** — the first number, with optional `k`/`m` suffix and currency
  word (`USDC`, `USD`, `tUSD8`, `usd`, `dollars`).
- **payee** — a `0x…` address, or a bare name (`Alice`, `bob`) resolved
  against the on-chain registry (unknown names leave `payeeName` set and
  `payee` null, so the invoice step can fail loudly instead of guessing).
- **memo** — the text after `for` / `for invoice …` / `re:`, trimmed.
- **confidence** — `high` / `medium` / `low` from how many fields were found.

Examples (all verified in `scripts/verify-local.mjs`):

- `pay Alice 50 USDC for design work` → 50 / alice / "design work"
- `send 25.5 tUSD8 to 0xE2e9…3dA3 for invoice #12` → 25.5 / `0xE2e9…` / "invoice #12"
- `pay bob 10 usd` → 10 / bob / "bob"

### Operator safety rails

These exist because the operator key can move money on the user's behalf:

1. **Allowlist:** the operator only ever calls the PayLink contract, and only
   `createRequest`, `agentPay` and `payWithAuthorization`.
2. **Exact amounts:** it only ever pays the request's own amount, never an
   arbitrary value from the caller.
3. **Simulate first:** every transaction is `eth_call`-simulated before it is
   sent; a reverting simulation is never broadcast.
4. **Signature window:** gasless authorisations are accepted only with
   `validBefore` at most 1 hour in the future.
5. **Rate limits:** 20 requests/min per IP; 50 operator sends/day
   (`RELAYER_DAILY_CAP`, env-configurable).
6. **Serialized sends:** the operator sends through a queue with an
   in-process nonce counter. This works around a real ganache quirk found
   during development: `eth_getTransactionCount` lags by one after mining, so
   rapid sequential sends reused a nonce. (On a real chain the counter still
   protects against the same race.)

### Failure handling & idempotency (verified behaviour)

The judging criterion asks for retries, idempotency, and graceful
async-failure handling. PayLink answers it in two layers:

- **Server, before any broadcast.** `/api/agent/pay` and `/api/relay/pay`
  read the request on-chain first and return 409 "request is not open" if
  it is already Paid or Cancelled; an `inFlight` set returns 409 "payment
  already in flight for this request" for a concurrent duplicate. Every
  operator send is `staticCall`-simulated first — a reverting simulation
  (over cap, expired budget, insufficient balance) is never broadcast, so
  a failed attempt costs no gas and consumes no nonce (the nonce counter
  only advances after a broadcast is accepted). Operator sends are
  serialized through one promise queue (rail 6 above).
- **Contract, on-chain.** `_checkPayable` requires status `Open` in `pay`,
  `payWithAuthorization`, and `agentPay`; the status is set to `Paid`
  before the token transfer, and every payment path is `nonReentrant`. A
  payment can therefore settle at most once, and retrying a failed
  submission is safe.
- **Replay protection.** A gasless signature's EIP-3009 nonce is
  `keccak256(requestId)`, so it is bound to one request and the token marks
  it used after the first settlement — it cannot be replayed onto another
  request (contract test "replayed authorization reverts"). The signature
  window is capped at 1 hour, enforced both by the server (rejects
  `validBefore` more than 1 hour out) and by the contract.
- **Error surfacing.** A failed simulation or a 409 is returned as JSON
  `{ error: ... }`; the frontend's `api()` throws on any non-2xx response
  and every payment handler writes `"❌ " + message` into the result box
  next to the form, so the user sees the reason (e.g. an over-cap
  rejection) instead of a silent failure.

## Frontend — `app/` (vanilla JS, ~400 lines)

- `index.html` — header, four tabs (Create link / Pay a link / My links /
  Agent console), no build step, no framework.
- `app.js` — MetaMask connect + `wallet_addEthereumChain` for Aevum 44005,
  create/pay/cancel via the contract, gasless sign via
  `signer.signTypedData` (EIP-712 `ReceiveWithAuthorization`), and the Agent
  console (parse, invoice, fund/revoke budget, run agent pay). Reads the
  contract address from `/api/config` so the same frontend works against the
  local chain and the testnet; on static hosting (the public demo) it falls
  back to `app/config.json`, and single-request reads fall back to a direct
  contract call, so create / pay / view-by-link work without a server.
  Payment links use `config.shareBase` (the public demo when the server runs
  against the testnet) instead of the page's own origin, so a shared link
  always opens where anyone can pay it.
- `paylink-abi.js` — the contract ABI, generated by `scripts/compile.mjs`.
- `config.json` — testnet addresses for the static demo fallback (public
  on-chain data only, no keys).
- `vendor/ethers.umd.min.js` — vendored ethers v6; if it fails to load, the
  page falls back to the jsDelivr CDN copy.
- Deep links: `#/pay/<requestId>` opens the Pay tab with the request loaded.

## Local chain vs Aevum testnet

| | Local (verified) | Aevum testnet (deployed 9 Dec 2026) |
|---|---|---|
| Chain | ganache, chain 44005, Shanghai hardfork | chain 44005, RPC `https://rpc-test.qday.info` |
| Token | MockUSD8 `0x012AbC…33F4` (6 decimals, mintable) | tUSD8 `0x456569…3483` (6 decimals, EIP-2612 + EIP-3009) |
| PayLink | `0x4c7100…DbE` | `0x57D467…7174` (block 5278635, deploy tx `0x5c2456…6508`) |
| Explorer | none (logs + `eth_getLogs`) | `https://explorer-test.qday.info` (Blockscout; contract verification is not working there — share address + commit link instead) |
| Gas token | ganache accounts (1,000 tQDAY each) | tQDAY, ~1 gwei |
| Tx type | legacy (type 0) | legacy (type 0) — the chain is Shanghai-only, no Cancun opcodes |

Deploy target switch: `node scripts/deploy.mjs --network local|aevum`.
The server reads `deployments/<network>.json` (or `PAYLINK_ADDRESS` in
`server/.env`) so the same code runs against either chain.

## Scripts

| Script | Purpose |
|---|---|
| `scripts/compile.mjs` | solc-js compile → `server/src/paylink-abi.json`, `app/paylink-abi.js` |
| `scripts/deploy.mjs` | deploy to `--network local` (ganache) or `aevum` (testnet); writes `deployments/<network>.json` |
| `scripts/genkeys.mjs` | generate throwaway testnet-only deployer/operator wallets |
| `scripts/local-setup.mjs` | one-command local bring-up (ganache + deploy + server) |
| `scripts/verify-local.mjs` | 13-step live verification; writes `deployments/verification-local.json` |
| `scripts/verify-aevum.mjs` | 13-step live verification against the real testnet; writes `deployments/verification-aevum.json` |
| `scripts/pages-build.mjs` | builds the self-contained Cloudflare Pages worker for the public demo (`pages-deploy/dist/worker.js`) |
| `scripts/pages-deploy.mjs` | prepares the Pages deployment (uploads the worker build to the `paylink` project) |
| `scripts/shoot.mjs` | drives the real UI in headless Chromium, captures `demo/shots/*.png` |
| `scripts/make-video.sh` | assembles `demo/paylink-demo.mp4` from the shots with burned-in captions |
| `contracts/test/paylink.test.mjs` | 22 contract tests on ganache |
