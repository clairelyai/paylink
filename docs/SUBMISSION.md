# Aevum Builder Challenge #1 — submission notes

Entrant: **Claire Yao** (solo, Malaysia, UTC+8)
Hackathon page: https://dorahacks.io/hackathon/qday/detail
Prize: $1,500 USDT (1st $800 / 2nd $500 / 3rd $200)

## Key dates

| Milestone | When |
|---|---|
| Build window | 16 Nov – 11 Dec 2026 |
| Submissions close | **11 Dec 2026, 16:00 HKT (08:00 UTC)** |
| Judging | 12–14 Dec 2026 |
| Demo Day (top 5 finalists, 3–5 min video call) | 15 Dec 2026, 14:00 HKT |

## What the submission must contain

| Requirement (from the hackathon page) | Where it is | Status |
|---|---|---|
| Public GitHub repo | This repo (push it — nothing here is private) | Ready to push |
| Aevum integration evidence | PayLink on chain 44005; local deployment + verification log below; testnet deployment pending (see blockers) | Partial — local verified, testnet pending |
| Live deployment / demo / Docker | Local server + chain verified end-to-end; no public URL yet | Pending testnet deploy |
| Video pitch & demo | [demo/paylink-demo.mp4](../demo/paylink-demo.mp4) (25 s, captions) | Done — recorded on the local chain, labelled as such |
| Documentation | [README.md](../README.md), [ARCHITECTURE.md](ARCHITECTURE.md), this file | Done |

## Judging criteria (8) — where each is addressed

1. **UX / presentation** — four-tab app, no accounts, shareable `#/pay/<id>`
   links; demo video walks the whole flow in 25 s.
2. **Demo clarity** — the video shows one continuous story (parse → invoice →
   agent pay → Paid), each step captioned; every step is a real transaction.
3. **Documentation** — README (run/test/deploy), ARCHITECTURE (contract,
   server rails, parser), this file (status + blockers, no spin).
4. **Innovation** — payment links + AI-agent budgets + gasless EIP-3009 in one
   contract; deterministic NL→invoice with no LLM; agents never hold keys.
5. **Technical quality / platform integration** — original dependency-free
   Solidity for chain 44005 (Shanghai-only, legacy txs); 22 contract tests;
   13-step live verification; tUSD8 EIP-2612/EIP-3009 used for gasless pay.
6. **Real-world utility** — freelancers / small sellers get paid by link;
   agents settle invoices inside a cap the owner controls.
7. **Safety / trust / controls** — per-payment caps, expiries, revoke+refund,
   designated payer, 1-hour signature window, operator allowlist, simulate
   before send, rate limits, daily cap (see ARCHITECTURE.md).
8. **Ecosystem contribution (open source)** — MIT licence, full repo, no
   proprietary pieces.

## Verified results — and which chain they came from

**Local Aevum-equivalent chain (ganache, chain 44005, Shanghai) — verified
25 Nov 2026.** Nothing below is presented as a testnet result.

- Contract tests: **22/22 pass** (`node contracts/test/paylink.test.mjs`).
- Live flow: **13/13 pass** (`node scripts/verify-local.mjs`,
  [deployments/verification-local.json](../deployments/verification-local.json)).
  Agent budget 100 / cap 30 funded (tx `0xf42669…37d95`); invoice 25 → Alice
  created (tx `0x48ddec…`) and paid from the budget (tx `0xaf087c…`, status
  Paid); direct pay Bob +50 (tx `0xea9a54…`, Paid); gasless EIP-3009 relay
  (tx `0x336a09…`, Paid); 11 requests listed.
- Local deployment: PayLink `0x4c7100f7Aa1d5c49389611355367B7e67F51cDbE`
  (deploy tx `0x4cef148608c4c329260e9655be0d7d6e0ff9c63905773ce6ab46522e58aba9d8`),
  MockUSD8 `0x012AbC31D47c73196B62FBF779eC557DA31833F4`.
- Demo video: recorded against this local chain with the real UI and real
  transactions; the title card says so.

**Real Aevum testnet — not deployed yet.** The contract, server and frontend
already target it (chain 44005, RPC `https://rpc-test.qday.info`, tUSD8
`0x456569838f1d43009A91ebA4263147Afd7233483`); only the deployment step is
outstanding.

## Blockers — exactly what is needed, in order

### 1. Fund the deployer wallet (needs Claire)

Throwaway testnet-only deployer (keys in `deployments/deployer.key`,
git-ignored, never to be shared or put in chat):

- **Address: `0x7a281C75E7902c855F4786A4999d20B54439A7e8`**
- Current balance: **0 tQDAY / 0 tUSD8** — it cannot pay gas or demo payments.
- How to fund it — pick one:
  - **Discord faucet (easiest, no mainnet funds needed):** join the QDay
    Discord, react ✅ in `#verify`, run `/faucet` with the address above.
    Gives **1 tQDAY + 5 tUSD8**, once per Discord account + address.
  - **Web faucet:** https://faucet.qday.info — 5 tQDAY per claim per 24 h,
    but the recipient must already hold ~0.0001 ETH or 1 USDT/USDC on
    Ethereum mainnet.
- The operator wallet (`0x92b8DB792EBb49b6337383094531c4775fA0262f`) also needs
  a little tQDAY for gas once the app runs on testnet; the same faucet claim
  (or a small transfer from the deployer) covers it.

### 2. Approve the testnet RPC call for the deploy (needs Claire)

`node scripts/deploy.mjs --network aevum` is ready — it deploys PayLink to
`https://rpc-test.qday.info` and writes `deployments/aevum.json`. Its first
attempt stopped at a user-confirmation step for the network call, which
timed out unanswered. Re-running it needs that approval given while it runs.
No Foundry is required (the project uses solc-js + ganache instead).

### 3. After deployment (5 minutes, no approval needed)

```bash
# point the server at the testnet deployment and restart it
# (server reads deployments/aevum.json automatically; or set PAYLINK_ADDRESS in server/.env)
node server/src/index.js
node scripts/verify-local.mjs        # re-run the 13-step flow against testnet
bash scripts/make-video.sh           # re-record the demo against the live testnet
```

Then update the README status line and the video title card to say the demo
is on the real testnet, and submit.

## What Claire must do herself (Muse cannot do these)

1. **Register on DoraHacks** and submit the project before 11 Dec 2026,
   16:00 HKT — entry and prize payout require her own identity/KYC.
2. **Claim the faucet** for the deployer address (step 1 above).
3. **Approve the deploy's network call** when it runs (step 2 above).
4. If selected as a top-5 finalist: present on Demo Day, 15 Dec, 14:00 HKT
   (3–5 min video call).

## Honest limitations

- The demo video is currently recorded on a local chain, not the real
  testnet. It is labelled as such on screen; do not describe it to judges
  as a testnet recording until step 3 above is done and it has been
  re-recorded.
- No mainnet value is involved anywhere; all tokens are test tokens.
- The NL parser is deterministic pattern-matching, not an LLM — it handles
  the common phrasings ("pay X N USDC for Y") and reports low confidence
  rather than guessing when it cannot parse.
- The Aevum explorer's contract verification is not working, so testnet
  proof will be the contract address + explorer transaction links + this
  repo's commit, not a verified-source badge.
