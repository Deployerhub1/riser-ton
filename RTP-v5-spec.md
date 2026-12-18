# Riser / Covenant Floor — RTP v5 Specification

Math only, 2026-12-18. No contract or frontend code was changed.
Sources read: `AUDIT-v4.md`, `contract/contracts/CovenantHouse.tolk`
(game-math sections), `app/src/lib/play.ts`, `app/src/data/tables.ts`.
All numbers below are computed by the companion script
`contract/scripts/rtp-v5.mjs` (`node contract/scripts/rtp-v5.mjs`,
~28 s, seeded, asserts every v5 RTP; exit non-zero on failure).
The script exports the v5 paytables as `V5` for reuse by tests.

## Definitions and method

- **RTP = E[gross return] / E[total wagered].** Gross return includes
  the stake back; every multiplier is gross unless stated. Total
  wagered includes extra wagers: blackjack double/split, Casino
  Hold'em call, both two-seat seats. For single-wager games RTP is
  simply E[multiplier]. Session games also state profit per initial
  stake/ante, because the two views differ (especially Casino
  Hold'em, see §4.10).
- **Target: 94.5–95.5% RTP per bet/table**, adopting the supplied JUI
  numbers where they land in band, adjusting where they do not.
- **Exact** (enumeration / closed form): dice, roulette, slots,
  plinko, keno (hypergeometric, pick 1–10, draw 10 of 40), baccarat
  (pip-count enumeration, single deck), mines, hi-lo.
- **Seeded Monte Carlo** (mulberry32, deterministic): blackjack
  (400,000 single-deck hands per payout set, strategy from an
  infinite-deck optimal-play DP for the exact contract rules;
  infinite-deck DP RTP also reported), heads-up (600,000 hands),
  Casino Hold'em (20,000 hole+flop states × 1,000 sampled
  completions, split-sample decide/evaluate to avoid winner's-curse
  bias; ratio standard error ≈0.25 pt).
- "Max payout multiple" is per initial stake (per seat-stake for
  two-seat, per ante for Casino Hold'em). It is both the reserve
  multiple and, under the current keeper-timeout rule, the timeout
  liability multiple.

## Headline findings on current v4

1. **Blackjack solo is player-edge: RTP ≈100.20%** (single-deck MC,
   optimal strategy; profit +0.22% per initial stake). Causes: single
   deck, 3:2 naturals **including split-hand two-card 21**, player
   21-in-3+-cards **pushing** a dealer natural, late dealer hole.
   JUI solo numbers (win 2.00 / BJ 2.50) are exactly the v4 payouts,
   so they do not fix this. JUI live (1.85 / 2.25) overshoots to
   92.92%.
2. **Slots 85.19%** and **baccarat Tie 84.25%** are the harsh outliers;
   **plinko ≈98.9–99.1%**, **roulette 97.30%**, **baccarat
   Player/Banker 98.71/98.99%**, **heads-up 98.08%**,
   **Casino Hold'em 95.87%**, **two-seat 98.02%** are above band.
3. **Keno v4 RTP is fine (91.91–95.00%) but reserve is absurd**:
   full-card-only multipliers reach 796,800,000× at 10 picks, so a
   1-RISER 10-pick needs a ~797M RISER bank to be offerable at all.
4. **JUI keno numbers as supplied cannot be adopted raw**: read as
   partial-hit tables with the top entry = full card (e.g. 9-pick
   5/25/150/1000/5000 = hits 5/6/7/8/9), their RTP is **17.26–70.00%**
   at draw 10/40. v5 keeps the JUI *shape* per pick count, scaled
   ×1.36–×5.51, capped at 10,000×. If the JUI transcription meant
   something else (different draw, profit-not-gross, missing lower
   tiers), the keno section must be redone — no reading we tried
   (gross vs profit, shifted hit tiers, draw 20/40 or 20/80) puts
   the supplied numbers near 95%.
5. Dice exact-sum 6/8: frontend states 6.912×, contract pays 6.91×
   (x100 integer truncation). RTP 95.97% paid vs 96.00% stated.

## Master table

Paytables are gross multipliers; bracketed integers are exact x100
values for contract implementation.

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

Every v5 row is inside 94.5–95.5% on its stated method. MC rows
carry the standard errors noted above; the script asserts the exact
rows in band and the MC rows in band (Casino Hold'em in 94–96% to
allow for two-level MC error).

## Per-game notes

### 4.1 Roulette
JUI straight 35× lands in band and is adopted. JUI even-money 1.9×
(92.43%) and dozen/column 2.8× (90.81%) are below band; v5 uses
1.95× / 2.93×. Column is a new bet type (not in v4); it is the same
12 pockets as a dozen, so identical math. Zero loses all outside
bets, as in v4.

### 4.2 Dice
JUI under/over 2.28× and seven 5.7× are exactly 95.00% and adopted.
JUI exact-sum scale 34/ways is 94.44% (below band); v5 scale is
34.2/ways, exactly 95.00% for every sum, and 3420/ways is an integer
x100 value for all ways 1–6, so no truncation like v4's 6.91.

### 4.3 Slots
v4 (uniform 6 symbols, triples 25/10/5/5/2/2, pair 1.5) is 85.19%.
JUI gives pair 1.5 and triples 4/6/8/10 + jackpot with unknown
weights. v5 design: one 20-stop strip on each reel —
STAR×5, CHY×4, BELL×4, GEM×3, BAR×2, 7×2 — triples
4/6/8/10/15/60 (three 7s = 60× jackpot), any exact pair 1.5×.
Exact RTP = 7594/8000 = 94.93%. Pair probability 44.40%, any-triple
3.70%, total hit frequency 48.10%. Implementation change: draw
`rand(20)` per reel and map stops to symbols instead of `rand(6)`.
Max payout drops from a theoretical weighted design with a bigger
jackpot to 60×; a 100×+ jackpot forces either harsher pair/triple
pays or rarer common symbols (pair frequency is what funds RTP).

### 4.4 Plinko
Scale factors to exactly 95% before x100 rounding: low ×0.9597,
JUI table ×0.9887, high ×0.9590. Rounded tables land at
95.13 / 95.22 / 95.11%. The JUI shape replaces the v4 medium board
(v4 medium 98.91%; scaled v4 medium would be
[12.49,2.88,1.25,0.67,0.38,0.67,1.25,2.88,12.49] at 94.80% if the
owner prefers keeping all three v4 shapes). Sub-1× buckets remain
partial losses; loss-split on net loss, as in v4.

### 4.5 Keno
Exact hypergeometric: P(h hits | pick n) = C(n,h)·C(40−n,10−h)/C(40,10).
v4 full-card-only RTPs are 95.00 / 92.31 / 94.74 / 91.91 / 93.98 /
93.99 / 93.97 / 93.97 / 93.99 / 94.00% for picks 1–10, but max
multiples up to 796,800,000× make large picks unofferable.
JUI partial-hit tables (top entry = full card) give 70.00 / 34.62 /
44.03 / 36.31 / 19.61 / 22.05 / 17.26 / 19.16 / 23.80 / 18.80%.
v5 keeps each JUI shape, scales it to ~95% (factors in master
table), rounds to x100, adds a 1-hit 0.30× consolation at pick 2
(JUI has no partial tier there), and caps every tier at 10,000×.
The cap is nearly free in RTP: P(9 hits | pick 10) ≈ 3.5×10⁻⁷ and
P(10 hits) ≈ 1.2×10⁻⁹, so capping 9/10-hit tiers costs <0.01 pt;
RTP is funded by the 5–7-hit tiers. Reserve/stake-cap math in §5.

### 4.6 Baccarat
Exact single-deck probabilities by pip-count enumeration:
Player 44.6760%, Banker 45.9624%, Tie 9.3615%.
v4: Player 98.71%, Banker 98.99%, Tie 84.25%.
JUI P1.90/B1.85/Tie8: 94.25 / 94.39 / 74.89% — all below band.
v5 P1.91 / B1.86 / Tie10.10: 94.69 / 94.85 / 94.55%, P/B push on
tie as in v4. Note the Tie bet needs a double-digit multiplier to
reach band at all; 10.10× is the x100 value that lands it.

### 4.7 Hi-Lo
Single blind call (v4) is already 95.29% (hit 1.9×, match push;
P(hit)=16/34, P(push)=2/34) and can stay as-is.
Streak design (the game the v4 copy describes): first card shown,
call higher/lower each step from a depleting 52-card deck, match =
push-and-continue (card consumed, multiplier unchanged), miss loses
the stake, cash out after ≥1 hit, auto-cashout at 20× cap.
Cumulative multiplier:

```
M_0 = 0.95
M_t = M_{t-1} * (remaining - matchCards) / winningCards
```

with remaining/match/winning counted from the current rank and the
remaining deck. Because a match just repeats the step, the
probability of an eventual hit before a miss is
winning/(remaining−match), so each step is fair and the 5% edge is
taken exactly once: **RTP is 95.00% at every cash-out point at or
below the cap**, for any streak length and any calling strategy.
(The common alternative, multiplying by 0.95/p_hit every step, gives
RTP 0.95^t — 95% only if the player cashes after exactly one hit,
90.25% after two, and so on. Not recommended.)
First-step cumulative multipliers (call higher from a fresh deck;
call lower is symmetric): A 0.9500, 2 1.0364, 3 1.1400, 4 1.2667,
5 1.4250, 6 1.6286, 7 1.9000, 8 2.2800, 9 2.8500, 10 3.8000,
J 5.7000, Q 11.4000, K impossible. Easy first calls return <1× if
cashed immediately — that is mathematically necessary for a flat
95% at every cash-out point; the player continues instead.
Pay `floor(stake * M_t)` in raw units with M_t kept as an exact
rational (product of step fractions × 95/100), not x100-rounded per
step, or rounding will drift RTP. Reserve 20× stake. Cashing out
*at* the cap when M_t would exceed 20× returns slightly less than
95% for that deep line; a rational player cashes before the crossing
step, so effective RTP stays 95%.

### 4.8 Mines
v4: 3 mines, mult(k) = round_x100(0.97·C(25,k)/C(22,k)), RTP
96.80–97.15% depending on cash-out point k, max 2,231×.
JUI variable counts with first-step ~96% imply edge factor 0.96.
v5: counts 3/5/10/15/20/24, edge factor **0.95** for all counts:

```
mult(k, m) = 0.95 * C(25, k) / C(25 - m, k)
payout     = floor(stake * 95 * C(25, k) / (100 * C(25 - m, k)))   [raw units]
```

RTP is exactly 95.00% at every cash-out point and every mine count
(survival probability is C(25−m,k)/C(25,k), the exact inverse).
First-step multipliers: 3→1.0795×, 5→1.1875×, 10→1.5833×,
15→2.3750×, 20→4.7500×, 24→23.7500×.
Uncapped maxima are unusable as reserves (10/15 mines:
3,105,322×), so v5 caps the cash-out multiplier at **1,000×**
(auto-cashout when the next safe tile would cross it; reserve
1,000× stake). As with hi-lo, lines that run into the cap return
<95% if played through it, but cashing at/below the cap is exactly
95%, so rational play keeps RTP at 95%. If the owner wants no cap,
stake must instead be capped by bank/maxMult per count (§5) — at
10 mines that is stake ≤ bank/3,105,322, i.e. the table is
effectively closed. The 1,000× cap is the recommended trade-off;
raising it to e.g. 2,185× would make 3-mine uncapped (full clear)
while still bounding the rest.

### 4.9 Blackjack solo
Rules priced exactly as in the contract: fresh single deck per
hand, dealer stands on all 17s, natural 2.50× **including split-hand
two-card 21**, double only hard 9/10/11 (ace counts 1, so A+8 and
A+9 may double) on the first decision unsplit, split equal-rank pair
once, no double after split, split aces one card and stand, dealer
hole drawn only after the player acts (no peek), player 21 in 3+
cards or doubled **pushes** a dealer natural, no insurance or
surrender.
Optimal strategy from infinite-deck DP; single-deck MC with that
strategy (400,000 hands):
- v4 / JUI solo win 2.00, BJ 2.50: **100.20%** (inf-deck 99.71%),
  profit +0.22% per initial stake, wagered 1.0796× initial.
  **Player-edge — do not run for value.**
- JUI live win 1.85, BJ 2.25: 92.92% (inf-deck 92.55%) — below band.
- v5 win **1.88×** per unit wagered, BJ **2.50×** kept:
  **95.29%** (inf-deck 94.90%), profit −5.03% per initial stake,
  wagered 1.0678× initial (players double/split less at the lower
  win price; the DP strategy already accounts for this — e.g. hard
  9 vs 3/4 and 10 vs 9 stop doubling, 6-6/2-2/3-3 split less).
Win multiplier applies per unit wagered, so a doubled win returns
3.76× initial stake; push returns the full wager (2× if doubled);
split naturals remain the max payout at 5.00× initial stake, so the
v4 reserve of 5× stake is unchanged. Keeping BJ at 2.50 and moving
only the win price preserves the headline 3:2 natural.
Alternative if the owner prefers moving both: win 1.90 / BJ 2.40
gives 95.26% infinite-deck DP (not MC-verified in the script).

### 4.10 Casino Hold'em
Ante 1, hole + flop shown, fold (lose ante) or call 2× ante;
dealer qualifies with pair of 4s+; no-qualify: ante pays, call
returned; qualify+win: ante + call pay; push returns 3× ante;
royal ante bonus 100:1. Optimal call iff E[gross return | hole,
flop] > 2× ante. Sampled-optimal MC (20,000 states):
- v4 (no-qualify 4×, qualify+win 6×, push 3×, royal 105×):
  call 81.4%, **RTP 95.87%**, profit −10.84% per ante.
- v5: ante win pays **1.96×** gross instead of 2× (call win still
  2× gross on the call wager, call returned on no-qualify/push,
  royal still 105× total): no-qualify **3.96×**, qualify+win
  **5.96×**, push 3×, royal 105×. Call 80.7%, **RTP 95.12%**,
  profit −12.75% per ante, wagered ≈2.61× ante.
**Definition warning:** because the call wager is 2× the ante, RTP
per total wagered (95.12%) and edge per ante (12.75%) look very
different. If the owner instead wants ~95% return *per ante*
(profit −5% per ante, RTP per wagered ≈98.1%), payouts must go
*up* from v4 (ante win ≈2.13× gross equivalent), not down. This
spec tunes per total wagered, consistent with every other table;
the choice is flagged for the owner in §6.
Reserve remains 105× ante (royal). Ante cap 5,000 needs
525,000 bank cover at max ante, as in v4.

### 4.11 Heads-up Hold'em
House-banked showdown as implemented (not PvP): stake, hole cards,
flop/turn/river streets with fold offered, no extra wager to
continue. Continuing is therefore free and **never folding is
optimal** — the fold option has zero value and the game is a pure
showdown. By symmetry P(win) = P(lose) = (1−P(tie))/2, so
RTP = w·(1−P(tie))/2 + P(tie). MC (600,000 hands): P(tie) = 4.076%.
- v4 win 1.96× (2% rake): 98.08%.
- v5 win **1.90×** (5% rake on the 2× pot), tie 1×: **95.20%**.
Reserve 1.90× stake. If streets ever gain a real bet/call wager,
this pricing must be redone (folding then has value).

### 4.12 Two-seat blackjack
One player funds both seats, hit/stand only (no double/split),
settled independently vs the one dealer, same natural/push rules
as solo. Per-seat pricing (DP strategy, 400,000 MC hands):
- v4 win 2.00 / BJ 2.50: 98.02% (inf-deck 97.94%).
- JUI live 1.85 / 2.25: 91.01% — below band.
- v5 win **1.93×**, BJ **2.50×**: **95.30%** (inf-deck 95.23%),
  profit −4.70% per seat stake.
Two-seat needs a higher win price than solo (1.93 vs 1.88) because
there is no double/split option value to charge for. Max payout
5.00× seat-stake (both naturals) = 2.50× total wagered; v4 reserve
unchanged. Note the two seats share one dealer hand, so outcomes
are correlated (variance), but RTP per seat is unaffected; the DP
strategy treats seats independently apart from card removal, which
is within MC error of joint-optimal.

## 5. Reserve and stake-cap math

The contract admits a round only if
`bank + stake ≥ reserved + stake × maxMult`, i.e.

```
stake ≤ (bank − reserved) / (maxMult − 1)        [available = bank − reserved]
```

Max multiples (v5): dice 34.20, roulette 35, slots 60, plinko
27.81, keno 10,000, baccarat 10.10, hi-lo streak 20 (single 1.90),
mines 1,000 (cap), blackjack solo 5.00, two-seat 5.00/seat-stake,
Casino Hold'em 105/ante, heads-up 1.90.
The same multiple is the keeper-timeout liability under the current
"timeout pays reserved max" rule — the mines 1,000× and hi-lo 20×
caps bound that exposure; keno's 10,000× is the largest remaining
timeout liability per unit stake.

Keno effective max stake at 1,000,000 RISER available bank
(table stake cap 10,000 also applies):

| Pick | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| Max mult | 3.8 | 14.5 | 54 | 157 | 388 | 862 | 2,750 | 4,958 | 10,000 | 10,000 |
| Max stake | 10,000 | 10,000 | 10,000 | 6,410 | 2,583 | 1,161 | 363 | 201 | 100 | 100 |

So a 10,000× keno tier needs ~10,000× the stake in available bank:
a 100-RISER 9/10-pick needs ~1M bank cover, a 10,000-RISER one
needs ~100M. There is **no absolute payout cap** in this design
(the old 10,000-token payout cap would silently destroy RTP for
any stake whose max payout exceeds it); the bank-cover check is
the protection, and the UI should show the per-pick max stake from
the formula above instead of refusing at play time. Same formula
for mines at the 1,000× cap: stake ≤ available/999 (≈1,001 at 1M
available), regardless of mine count.

## 6. Decisions / ambiguities for the owner

1. **JUI keno transcription** — supplied numbers price at
   17–70% RTP under every reading tried (§4.5). v5 adopts the shape
   scaled. Confirm the JUI source game (draw size, gross vs profit,
   tier offsets) before implementing.
2. **Casino Hold'em RTP basis** — tuned to 95.12% per total
   wagered = −12.75% per ante. Per-ante 95% would require raising
   payouts above v4 (§4.10).
3. **Mines cap 1,000×** and **hi-lo cap 20×** — needed to bound
   reserve/timeout liability; uncapped formulas are exact but
   unofferable at high mine counts (§4.8, §4.7).
4. **Slots strip change** — weighted 20-stop reels replace uniform
   6-symbol reels; jackpot 60× (§4.3).
5. **Plinko medium** — JUI shape replaces v4 medium board; scaled
   v4 medium given as alternative (§4.4).
6. **Roulette column** — new bet type added at dozen pricing.
7. **Blackjack win price** — solo 1.88× / two-seat 1.93× with BJ
   kept at 2.50×. These are gross per unit wagered; player-facing
   copy must say a win returns 1.88× the wager (not "pays 1.88 to
   1"). JUI live 1.85/2.25 is below band on our rules and was not
   adopted.

## 7. Implementation notes (for the v5 build; nothing changed here)

- x100 integer tables suffice everywhere except mines and hi-lo
  streak, which must pay exact rationals in raw units
  (`floor(stake × 95 × C(25,k) / (100 × C(25−m,k)))`; hi-lo product
  of step fractions × 95/100) to hold RTP at exactly 95%.
- Dice exact-sum: `3420 / ways` x100 (integer for all ways).
- Slots: `rand(20)` per reel, stop→symbol map
  [STAR×5, CHY×4, BELL×4, GEM×3, BAR×2, 7×2], triples
  [4,6,8,10,15,60]×100, pair 150.
- Keno: partial-hit tiers per pick count (master table), max
  multiple per pick for reserve; remove full-card-only logic.
- Baccarat: Player 191 / Banker 186 / Tie 1010 x100.
- Blackjack: win 188 (solo) / 193 (two-seat) x100 per unit wagered,
  natural 250, push 100; reserve 5× unchanged.
- Casino Hold'em: no-qualify 396 / qualify+win 596 / push 300 /
  royal 10500 x100 per ante; reserve 105× unchanged.
- Heads-up: win 190 / tie 100 x100.
- Mines: mine-count choice in session start, edge 95/100 exact
  rational, auto-cashout at 1,000×, reserve 1,000× stake.
- Hi-lo streak: new session game (per-step reveal, rank/deck state,
  cash-out action, 20× cap, reserve 20×); single-call table can
  remain alongside at 190 x100.
- Re-run `node contract/scripts/rtp-v5.mjs` after any paytable
  change; it asserts every v5 RTP in band.
