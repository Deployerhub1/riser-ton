# Riser on TON — Covenant Floor

Copy of Deployerhub1/Riser (Covenant Floor, RISE) rebuilt on TON.
Randomness: provably-fair hash chain (v3, Dec 18 2026 — Fortuna VRF was
removed at the owner's direction: ~0.16-0.20 GRAM/round in oracle fees was
loss-making; hash-chain randomness costs ~0, player attaches 0.005 GRAM
network fee with the unused part refunded, net ~0.002-0.0035/round).
Game token: RISER Jetton (TEP-74, 9 decimals), set on the house by the
owner (token correctable until the house jetton wallet is set, then locked;
launchpad RISER later for mainnet, test RISER on testnet).

How fairness works, plainly: the keeper prepares a chain of 10,000 hashes and the owner commits it
on-chain before any round. Each round the player's wallet mixes in a fresh
seed; the keeper reveals the next link; the contract checks the reveal
hashes to the commitment and derives the outcome from reveal + player seed.
The house cannot change or grind an outcome after seeing a bet (the player
seed does not exist when the chain is committed), and if the keeper does
not reveal by the round's deadline (10 minutes plus queue grace) anyone
can settle the round at max payout. Every round can be verified by anyone
from the reveal, seed, and commitment shown in the app. The keeper does
know future links and must be trusted not to bet or collude — see
RANDOMNESS-SECURITY.md for the full audit and residual trust.

- `app/` — Vite React frontend, TON Connect wallet, verify panel, chain
  status. Build: `cd app && npm install && npm run build`. Env:
  VITE_TON_NETWORK, VITE_HOUSE_ADDRESS, VITE_OWNER_ADDRESS.
- `contract/` — Tolk CovenantHouse v5 (code hash
  `D93CA680D9B06A6692013C7F036A10DE4BAF60E85EF846B7D92B417018467437`),
  sandbox tests 83/83, print-only deploy script. Predicted testnet house
  (owner=keeper 0QCV3K0pACeXF2KtrPRxVJ21ZHG2-zrCHWr51WpFdOZI7jK3):
  `0QDFW_irbcG3ECTEPpYVn_6MmYoraeYKYfzfqCItNloCCSub` (not yet deployed;
  Dec 19 security fixes incl. pause, owner-only chain commit, bounce
  recredit — see RANDOMNESS-SECURITY.md + AUDIT-solvency.md).
  The app embeds this exact code (`app/scripts/embed-house.mjs`), and
  its predicted-address derivation was checked against that address.
  Compile: `cd contract && npm install && npm run compile && npm test`.
- `keeper/` — Node keeper bot: generates/commits hash chains (encrypted at
  rest), reveals per round, rotation, health endpoint. See keeper/README.md
  (Railway deploy, volume required, bot wallet env-only, ~1 GRAM float).
- `Riser-original/` — untouched clone of the RISE original for reference.

Live on-chain when house+token+bank+chain are set: ALL 12 tables.
Single-shot (dice, roulette, slots, plinko, keno, baccarat, hilo) settle
from one reveal; interactive (mines, blackjack, Casino Hold'em, heads-up,
two-seat, hi-lo streak) are on-chain sessions — every hit/pick/street is a signed action
settled by the next chain link, so future cards/tiles are never derivable
from an earlier reveal. Locks 7/30/90 (weight = amount x 1/1.5/2),
pilgrimage + faith, staker-pot claims, tithe scrolls and the holy lottery
are on-chain too (see AUDIT-v4.md; competition/pay desk remain honestly
labelled off-chain). Loss split 70 bank / 15 dead (batched burn) / 10
staker pot (distributed by weighted locks) / 5 buyback.

v5 is the RTP retune (`RTP-v5-spec.md`): every bet/table prices at
94.5–95.5% RTP (gross return per total wagered). Headlines vs v4:
blackjack solo was player-edge (~100.2%) and now wins 1.88x per unit
wagered (two-seat 1.93x, natural stays 2.50x); slots move to 20-stop
weighted reels (94.93%, 60x jackpot); keno pays partial-hit tiers
capped at 10,000x; roulette gains column bets (choice 44/45/46,
2.93x); mines takes a variable mine count (3/5/10/15/20/24 via the
StartSession trailing arg, 0/absent = 3) at a 0.95 exact-rational
edge capped/reserved at 1,000x (23.75x reserve at 24 mines, whose
only safe tile pays 23.75x); hi-lo gains the streak session
(StartSession game 6 — Play game 6 stays the single blind call;
Higher=10, Lower=11, Cashout=6; edge taken once, match
push-continue, 20x cap/reserve). `sessionOf` appends
`mineCount:uint8, hiloMultScaled:uint128 (M x1e18), hiloHits:uint8`
after `lastReveal`; the frontend prices a live streak from those
chain values. Full old-v4 vs JUI vs v5 table below.

Deploy order (owner wallet signs; keeper is a low-balance bot wallet):
1. Deploy house v5 (owner = keeper initially in init data).
2. SetKeeper to the keeper bot wallet; start keeper; it prepares chain
   #1 and the OWNER commits it (CommitChain is owner-only).
3. SetToken (RISER Jetton) -> read get_wallet_address(house) ->
   SetHouseJettonWallet -> SetDeadWallet (burn address, never the
   owner wallet) -> fund bank.
4. Set `VITE_HOUSE_ADDRESS=0QDFW_irbcG3ECTEPpYVn_6MmYoraeYKYfzfqCItNloCCSub`
   (the predicted v5 testnet house above; use the actual deployed
   address if the owner differs), deploy app (Vercel).
5. Audit before mainnet value (RANDOMNESS-SECURITY.md). Keeper downtime
   past an entry's deadline pays players max payout — monitor keeper /health.

Testnet: owner 0QCV3K0pACeXF2KtrPRxVJ21ZHG2-zrCHWr51WpFdOZI7jK3;
current-code house predicted 0QDFW_irbcG3ECTEPpYVn_6MmYoraeYKYfzfqCItNloCCSub
(not yet deployed; previous-code live house 0QAQJAMFGdyNHjrHrvwrw5uRae9IrOR3gdnYn8duTeHFiKhQ; v4 predicted
0QCWoF5pHxSAxqIK0ciqD7IK1YJU1ZFicMq853RIJt_OgbIc and v3
0QBaB49fcw_zwxRPfww9LqptT5HAH4yEYBicpFifOLHzPOwy were superseded
before deploy). Old houses abandoned: v1
0QAGsPhBOciTuMhnejMXPmOF1LMwZpt6JtjE4bkJE84lncUA (token mistakenly set to
owner wallet), v2 0QDEPXQOWVXQcpMKCN8IDArpMDYoCkpTpWsXXRgiT6n2yUVk
(Fortuna design, bank funded with test RISER — owner-withdraw before
abandoning). Mainnet owner UQA6edzzStY7scTPMoDLhFM9DiZKkeIviXmUtaZbMwuykCIk;
recompute mainnet house for v5 code before mainnet.


House testnet current code (predicted, not yet deployed): 0QDFW_irbcG3ECTEPpYVn_6MmYoraeYKYfzfqCItNloCCSub — live previous-code house: 0QAQJAMFGdyNHjrHrvwrw5uRae9IrOR3gdnYn8duTeHFiKhQ

## RTP: v4 vs JUI vs v5

From `RTP-v5-spec.md` (master table; RTP = gross return per total
wagered, MC rows as noted there). Every v5 row is inside 94.5–95.5%.

| Table / bet | v4 RTP | JUI | v5 final paytable | v5 RTP | Max payout × | Notes |
|---|---|---|---|---|---|---|
| Dice under/over 7 | 95.83% (2.30×) | 2.28× → 95.00% | **2.28×** [228] | **95.00%** | 2.28 | JUI adopted |
| Dice exact 7 | 96.00% (5.76×) | 5.7× → 95.00% | **5.70×** [570] | **95.00%** | 5.70 | JUI adopted |
| Dice exact 2/12 (ways 1) | 96.00% (34.56×) | 34× → 94.44% | **34.20×** [3420] | **95.00%** | 34.20 | exact = 34.2/ways |
| Dice exact 3/11 (ways 2) | 96.00% (17.28×) | 17× → 94.44% | **17.10×** [1710] | **95.00%** | 17.10 | 3420/ways x100 is always integer |
| Dice exact 4/10 (ways 3) | 96.00% (11.52×) | 11.33× → 94.44% | **11.40×** [1140] | **95.00%** | 11.40 | |
| Dice exact 5/9 (ways 4) | 96.00% (8.64×) | 8.5× → 94.44% | **8.55×** [855] | **95.00%** | 8.55 | |
| Dice exact 6/8 (ways 5) | 95.97% (6.91× paid) | 6.8× → 94.44% | **6.84×** [684] | **95.00%** | 6.84 | JUI scaled-34 is below band; 34.2 fixes it |
| Roulette straight | 97.30% (36×) | 35× → 94.59% | **35×** [3500] | **94.59%** | 35 | JUI adopted |
| Roulette red/black/even/odd | 97.30% (2×) | 1.9× → 92.43% | **1.95×** [195] | **94.86%** | 1.95 | JUI below band |
| Roulette dozen | 97.30% (3×) | 2.8× → 90.81% | **2.93×** [293] | **95.03%** | 2.93 | JUI below band |
| Roulette column (new bet) | n/a | 2.8× → 90.81% | **2.93×** [293] | **95.03%** | 2.93 | same 12 pockets as dozen |
| Slots (single bet) | 85.19% | pair 1.5, triples 4/6/8/10+jackpot, weights unknown | 20-stop strip weights STAR5 CHY4 BELL4 GEM3 BAR2 7:2; triples **4/6/8/10/15/60**; any pair **1.5×** | **94.93%** | 60 | §4.3; hit freq 48.1% |
| Plinko low (8 rows) | 98.98% | — | [5.37, 2.02, 1.06, 0.96, 0.48, 0.96, 1.06, 2.02, 5.37] | **95.13%** | 5.37 | v4 shape ×0.9597, x100-rounded |
| Plinko medium | 98.91% | [20.4,3.4,1.7,.34,.25,.34,1.7,3.4,20.4] → 96.09% | [20.17, 3.36, 1.68, 0.34, 0.25, 0.34, 1.68, 3.36, 20.17] | **95.22%** | 20.17 | JUI shape ×0.9887 replaces v4 medium |
| Plinko high | 99.06% | — | [27.81, 3.84, 1.44, 0.29, 0.19, 0.29, 1.44, 3.84, 27.81] | **95.11%** | 27.81 | v4 shape ×0.9590 |
| Keno pick 1 | 95.00% (full 3.8×) | 1 hit 2.8× → 70.00% | 1 hit **3.80×** [380] | **95.00%** | 3.8 | JUI ×1.36 |
| Keno pick 2 | 92.31% (full 16×) | 2 hits 6× → 34.62% | 1 hit **0.30×**, 2 hits **14.50×** | **95.19%** | 14.5 | partial tier added |
| Keno pick 3 | 94.74% (full 78×) | 2:1, 3:25 → 44.03% | 2:**2.15×**, 3:**54×** | **94.96%** | 54 | JUI shape ×2.16 |
| Keno pick 4 | 91.91% (full 400×) | 2:.5, 3:3, 4:60 → 36.31% | 2:**1.30×**, 3:**7.85×**, 4:**157×** | **94.84%** | 157 | ×2.62 |
| Keno pick 5 | 93.98% (full 2,454×) | 3:1, 4:9, 5:80 → 19.61% | 3:**4.85×**, 4:**43.50×**, 5:**388×** | **94.98%** | 388 | ×4.84 |
| Keno pick 6 | 93.99% (full 17,180×) | 3:.5, 4:2, 5:50, 6:200 → 22.05% | 3:**2.15×**, 4:**8.60×**, 5:**215×**, 6:**862×** | **94.82%** | 862 | ×4.31 |
| Keno pick 7 | 93.97% (full 146,000×) | 3:.3, 4:1, 5:8, 6:70, 7:500 → 17.26% | 3:**1.65×**, 4:**5.50×**, 5:**44×**, 6:**385×**, 7:**2,750×** | **94.91%** | 2,750 | ×5.51 |
| Keno pick 8 | 93.97% (full 1,606,000×) | 4:1, 5:5, 6:30, 7:300, 8:1000 → 19.16% | 4:**4.95×**, 5:**24.80×**, 6:**149×**, 7:**1,487×**, 8:**4,958×** | **94.99%** | 4,958 | ×4.96 |
| Keno pick 9 | 93.99% (full 25,700,000×) | 5:5, 6:25, 7:150, 8:1000, 9:5000 → 23.80% | 5:**20×**, 6:**100×**, 7:**599×**, 8:**3,992×**, 9:**10,000×** | **95.14%** | 10,000 | ×3.99, top capped |
| Keno pick 10 | 94.00% (full 796,800,000×) | 5:2, 6:10, 7:50, 8:250, 9:2500, 10:10000 → 18.80% | 5:**10.10×**, 6:**50.50×**, 7:**253×**, 8:**1,263×**, 9:**10,000×**, 10:**10,000×** | **94.89%** | 10,000 | ×5.05, 9/10-hit capped |
| Baccarat Player | 98.71% (2×) | 1.90× → 94.25% | **1.91×** [191], push on tie | **94.69%** | 1.91 | exact P(P)=44.676% |
| Baccarat Banker | 98.99% (1.95×) | 1.85× → 94.39% | **1.86×** [186], push on tie | **94.85%** | 1.86 | exact P(B)=45.962% |
| Baccarat Tie | 84.25% (9×) | 8× → 74.89% | **10.10×** [1010] | **94.55%** | 10.10 | exact P(T)=9.362% |
| Hi-Lo single blind call | 95.29% (hit 1.9×, match push) | — | keep **1.90×** [190], match push | **95.29%** | 1.90 | already in band |
| Hi-Lo streak (new) | n/a (copy promised, not built) | — | M₀=0.95; step ×(remaining−match)/winning; match push-continue; cap **20×** | **95.00%** any cash-out ≤ cap | 20 | §4.7 |
| Mines 3 (25 tiles) | 96.80–97.15% by cash-out (edge 0.97, x100) | first-step ~96% (×1.0909) | edge factor **0.95**, exact rational, cap 1,000×; first step 1.0795× | **95.00%** any cash-out | 1,000 (uncapped 2,185) | §4.8 |
| Mines 5 | n/a | first-step ~96% (×1.20) | 0.95 formula; first step 1.1875× | **95.00%** | 1,000 (uncapped 50,473.5) | |
| Mines 10 | n/a | first-step ~96% (×1.60) | 0.95 formula; first step 1.5833× | **95.00%** | 1,000 (uncapped 3,105,322) | |
| Mines 15 | n/a | first-step ~96% (×2.40) | 0.95 formula; first step 2.3750× | **95.00%** | 1,000 (uncapped 3,105,322) | |
| Mines 20 | n/a | first-step ~96% (×4.80) | 0.95 formula; first step 4.7500× | **95.00%** | 1,000 (uncapped 50,473.5) | |
| Mines 24 | n/a | first-step ~96% (×24.00) | 0.95 formula; only step 23.7500× | **95.00%** | 23.75 | 1 safe tile |
| Blackjack solo | **100.20%** MC (99.71% inf-deck DP) | solo win2.00/BJ2.50 = v4; live 1.85/2.25 → 92.92% MC | win **1.88×** per unit wagered [188], natural **2.50×**, push returns wager | **95.29%** MC (94.90% inf-deck); profit −5.03%/initial | 5.00 (split naturals) | §4.9 |
| Two-seat blackjack | 98.02% MC (97.94% inf-deck) | live 1.85/2.25 → 91.01% MC | win **1.93×** per seat wager [193], natural **2.50×** | **95.30%** MC (95.23% inf-deck); profit −4.70%/seat | 5.00 per seat-stake | §4.12 |
| Casino Hold'em | 95.87% MC, call 81.4%, profit −10.84%/ante | — | ante win **1.96×**; no-qualify gross **3.96×**/ante, qualify+win **5.96×**, push 3×, royal 105× | **95.12%** MC, call 80.7%, profit −12.75%/ante | 105 | §4.10 |
| Heads-up Hold'em | 98.08% MC (win 1.96×, 2% rake) | — | win **1.90×** [190] (5% rake), tie 1× | **95.20%** MC | 1.90 | never-fold optimal, §4.11 |
