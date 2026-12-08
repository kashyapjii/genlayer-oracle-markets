# GenLayer Oracle Markets

**News-resolved yes/no prediction markets on GenLayer.** Anyone opens a market on any public question, names the
1–3 web pages that will settle it, and people stake test GEN on YES or NO. After the deadline *anyone* calls
`resolve()`: every GenLayer validator fetches those pages itself, an LLM answers the question from them alone, and
the answer only stands if the validators **agree**. Winners split the pot pro-rata; if the sources can't settle it the
market is **INVALID** and everyone is refunded.

* **Live app:** https://kashyapjii.github.io/genlayer-oracle-markets/
* **Contract (studionet):** [`0x18bA704782721794c1AAC06cEb44B3B1789ABD99`](https://explorer-studio.genlayer.com/address/0x18bA704782721794c1AAC06cEb44B3B1789ABD99)
* Contract source: [`contracts/oracle_markets.py`](contracts/oracle_markets.py) · Web app: [`app/`](app/)

No price feed, no admin key, no human oracle: the resolution source is the open web and the oracle is GenLayer
consensus. Test GEN on studionet only.

## How it works

| Step | Call | Who |
|---|---|---|
| 1. Create | `create_market(question, criteria, sources[1-3], deadline)` | anyone |
| 2. Stake | `stake(market_id, "YES" \| "NO")` (payable, before the deadline) | anyone, either or both sides |
| 3. Resolve | `resolve(market_id)` (after the deadline) | anyone |
| 4. Claim | `claim(market_id)` | stakers |

`resolve()` runs a non-deterministic block under `gl.vm.run_nondet_unsafe`:

* **Leader:** renders every source with `gl.nondet.web.render`, drops unreachable / empty pages, wraps each page in
  `<<<SOURCE Sn … >>>` markers (marker tokens inside page text are neutralised, so a page can't close its own block and
  inject instructions) and asks the LLM for one of **YES / NO / INVALID / TOO_EARLY** plus a short rationale citing S1–S3.
* **Validators:** shape-check the leader's result (known outcome, one reachability flag per source, "nothing was
  reachable" can never carry a decided outcome), re-fetch and re-judge independently, and accept only if **their
  outcome equals the leader's**. Rationales may differ; the money decision may not.

### Outcomes

| Answer | Effect |
|---|---|
| `YES` / `NO` | Resolved. Each winner gets `stake × pot ÷ winning_pool` (integer division). If nobody backed the winning side, everyone is refunded. |
| `INVALID` | Ambiguous question, irrelevant or contradictory sources → resolved, **every stake refunded**. |
| `TOO_EARLY` | The sources don't report the result yet → market stays open; `resolve()` can be retried after a 1 h cooldown. The 3rd TOO_EARLY (or any after deadline + 30 days) becomes INVALID, so funds can never be stuck. |
| no source reachable | No LLM call; counts as a TOO_EARLY attempt (a site can be down for an hour). |

Other rules: questions 10–280 chars, criteria ≤ 1000 chars, sources must be `https://` (duplicates collapsed), deadline
2 minutes – 1 year ahead, staking closes at the deadline, a position can be claimed once (marked before the transfer).

## Live studionet run (2026-12-07)

A market whose answer is already public was created with a 3-minute deadline, staked on both sides, resolved, and
claimed — all on studionet, every transaction `MAJORITY_AGREE` / `FINISHED_WITH_RETURN`:

* Market #0: *"Was Python 3.13.0 officially released before November 1, 2024?"*, sources
  `python.org/downloads/release/python-3130/` and `peps.python.org/pep-0719/`.
* Stakes: 0.3 GEN YES (wallet A), 0.1 GEN NO (wallet B).
* `resolve()` (triggered by wallet B, the eventual loser) → **YES**, both sources read. Validators' rationale:
  *"Source S1 states the release date for Python 3.13.0 is October 7, 2024, and Source S2 confirms the '3.13.0 final'
  release occurred on Monday, 2024-10-07, which is before November 1, 2024."*
* `claim()` by wallet A paid **0.4 GEN** (0.3 × 0.4 ÷ 0.3); wallet B's payout is 0.

| Step | Tx |
|---|---|
| deploy | [`0x5a0734f3…`](https://explorer-studio.genlayer.com/tx/0x5a0734f3622ec6956de58dc4bcee6daf3bd6597eae483959db836ea7878e9760) |
| create_market | [`0x16960826…`](https://explorer-studio.genlayer.com/tx/0x16960826b4f760c781a539317249bd31a6ba8a8027de7314f42001d44ed83952) |
| stake YES | [`0x0d516c07…`](https://explorer-studio.genlayer.com/tx/0x0d516c078c32b656dc59b26134bfb0a63192345af471365851ce3c91fc060c7f) |
| stake NO | [`0x9978cb22…`](https://explorer-studio.genlayer.com/tx/0x9978cb22bcdda5b2474d11a820807e3e9ba64ff2560a07f24f8a8bca286f463a) |
| resolve → YES | [`0x41cf682b…`](https://explorer-studio.genlayer.com/tx/0x41cf682b3392471f128032555f275af11fbea82a63c114ce297a6ee5a1973151) |
| claim 0.4 GEN | [`0x1e01e261…`](https://explorer-studio.genlayer.com/tx/0x1e01e261b469c6825154436f96eb8a518b5c8025e21824c16b3e6e609e8873fa) |

Full record: [`deploy/e2e-result.json`](deploy/e2e-result.json). Market #1 (Python 3.15.0 before 2026-12-20) is left open
for trading in the app.

## Web app (`app/`)

Vite + TypeScript + [genlayer-js](https://github.com/genlayerlabs/genlayer-js). Reads every market straight from the
studionet RPC (no wallet needed); connect MetaMask or a one-click **demo wallet** (throwaway key in localStorage,
auto-funded with test GEN) to create markets, stake YES/NO, trigger resolution and claim. Shows pools and implied
odds, payout multiples, sources with ✓ read / ✗ unreachable after resolution, the validators' rationale, the
TOO_EARLY retry cooldown, and your own position and claimable payout.

```bash
cd app && npm ci && npm run dev      # local
npm run build                        # static build in app/dist (deployed by .github/workflows/pages.yml)
```

## Timeout refund path

If resolution keeps failing (malformed model output, persistent validator disagreement, unreachable sources),
anyone can call `refund_after_timeout(market_id)` once `deadline + 30 days` has passed. It never fetches a page or
calls the LLM: the market becomes INVALID and every staker reclaims their own stake once (`claimed` flag).
`resolve()` checks the same grace period *before* calling the oracle, so a timed-out market always settles as INVALID.

## Tests & lint

```bash
pip install -r requirements.txt
pytest -q                                      # 25 passed (gltest direct mode, web + LLM mocked)
genvm-lint check contracts/oracle_markets.py   # ✓ Lint passed, ✓ Validation passed
```

Covers creation/stake validation, pools and hedged positions, deadline gating, pro-rata YES and NO payouts, INVALID
refunds, empty-winning-side refunds, double-claim and loser-claim reverts, the TOO_EARLY → retry → INVALID path and its
cooldown, unreachable sources (no LLM call), partial reachability, malformed model output (reverts, nothing locked),
prompt-injection marker neutralisation, and the validator rule (same outcome with different wording agrees; different
outcome, leader error and tampered results are rejected).

## How it differs from the stock football example

GenLayer's example prediction market resolves a single hard-coded football match. Oracle Markets is a **multi-market
factory** for **any yes/no question**, with creator-chosen sources and criteria, real **staking pools with pro-rata
payouts and claims**, an explicit **INVALID refund path**, and a **TOO_EARLY retry** state for results that aren't
published yet.

## Notes

* Rounding dust from integer division stays in the contract.
* Studionet is a test network; no real funds are involved. Never use this with mainnet assets as-is.

MIT licensed.
