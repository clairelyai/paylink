# PayLink — Aevum Builder Challenge #1 submission

Entrant: **Claire Yao** (solo)
Hackathon page: https://dorahacks.io/hackathon/qday/detail

PayLink lets anyone create a stablecoin payment request on the Aevum
testnet, share it as a link, and get paid in **tUSD8** — no account, no app
install. An AI agent can do the same from one plain-language sentence, and
can settle invoices from a capped budget the owner funds, revokes, and
refunds. Agents never hold the owner's keys. Payers who hold no gas token
can pay gasless via EIP-3009.

## Deployment (Aevum testnet, chain 44005)

- PayLink: `0x57D4678286D3F666481a5579A4Cd646728759174` (block 5278635,
  deploy tx `0x5c24560635c7130b78e9bae6f71ba73a6d394098f415ada21e3efc5104646508`)
- Explorer: https://explorer-test.qday.info/address/0x57D4678286D3F666481a5579A4Cd646728759174
- tUSD8: `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals,
  EIP-2612 + EIP-3009)
- RPC: `https://rpc-test.qday.info`
- Demo video: [demo/paylink-demo.mp4](../demo/paylink-demo.mp4) (25 s,
  captions) — local-chain recording, labelled as such on screen.

## Judging criteria (8) — where each is addressed

1. **UX / presentation** — four-tab app, no accounts, shareable `#/pay/<id>`
   links; demo video walks the whole flow in 25 s.
2. **Demo clarity** — the video shows one continuous story (parse → invoice →
   agent pay → Paid), each step captioned; every step is a real transaction.
3. **Documentation** — README (run/test/deploy), ARCHITECTURE (contract,
   server rails, parser), this file.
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

**Real Aevum testnet — deployed 9 Dec 2026, verified the same evening.**
PayLink `0x57D4678286D3F666481a5579A4Cd646728759174` (block 5278635, deploy tx
`0x5c24560635c7130b78e9bae6f71ba73a6d394098f415ada21e3efc5104646508`).
The 13-step live flow (`node scripts/verify-aevum.mjs`, amounts scaled to the
5 tUSD8 faucet drip: budget 2 / cap 1, invoices 0.5) passed **12 of 13**:
names, NL parse ×3, agent budget, agent invoice + agentPay, direct pay,
gasless EIP-3009 relay, all three requests Paid on-chain
([deployments/verification-aevum.json](../deployments/verification-aevum.json)).
The one failure is the dashboard list: `/api/requests` scanned the full chain
history from block 0 and did not finish within 240 s on testnet; the three
requests are confirmed Paid by direct on-chain query instead. Fixed the same
evening: the scan now starts from the deploy block (5278635, read from
`deployments/aevum.json`) and returns the 3 requests in ~2.5 s.

## Honest limitations

- The demo video is currently recorded on a local chain, not the real
  testnet. It is labelled as such on screen; it will be re-recorded
  against the testnet before submission.
- No mainnet value is involved anywhere; all tokens are test tokens.
- The NL parser is deterministic pattern-matching, not an LLM — it handles
  the common phrasings ("pay X N USDC for Y") and reports low confidence
  rather than guessing when it cannot parse.
- The Aevum explorer's contract verification is not working, so testnet
  proof is the contract address + explorer transaction links + this repo,
  not a verified-source badge.
