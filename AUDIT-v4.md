# Riser / Covenant Floor — Exhaustive Feature Audit for v4

Audit only, 2026-12-18. No code changed. Sources read in full:
`Riser-original/` (RISE clone: `src/data/tables.ts`, `src/lib/play.ts`,
`src/components/boards.tsx`, `src/lib/seat.ts`, `src/lib/floor-store.ts`,
`src/routes/{index,chapel,wallet,house}.tsx`, `contracts/CovenantHouse.sol`),
current `app/` (same-named files + `src/lib/{chain,floor-store,fairness}.ts`,
`src/pages/{Floor,Chapel,Wallet,House}.tsx`), `contract/contracts/CovenantHouse.tolk`
(v3 hash-chain, 1156 lines), `keeper/` (README + src), root `README.md`.

Path shorthand below: `O:` = `Riser-original/`, `A:` = `app/`,
`T:` = `contract/contracts/CovenantHouse.tolk`, `K:` = `keeper/`.
All multipliers are **gross return** (stake included) unless stated "to 1" (profit).
"Preview" = settles on-device, no RISER moves. "Theater" = UI/copy promises a
mechanism that no code implements.

---

## 0. Verdict in one page

1. **Original was almost entirely theater.** All 12 tables settled in the browser
   with `crypto.getRandomValues` (`O:src/lib/play.ts:36-45`); `boards.tsx` never
   debited/credited the vault — there is no call from any board to floor-store.
   The only original on-chain money paths were vault deposit/withdraw, bank
   funding, `setToken`/`setDeadWallet`, and a `playDice` in the .sol that the
   frontend never called and whose math contradicts the UI (see §2.13).
   Locks, pilgrimage, faith, lottery entry were `localStorage`
   (`O:src/lib/seat.ts:25,34-45`, key `covenant-seat-v1`) — no funds ever moved;
   "Claim: Principal returned" just deleted a local row (`seat.ts:104-111`).
   Chapel tithe/pay-desk/competition were copy-only panels
   (`O:src/routes/chapel.tsx:56-71`). The WebRTC P2P library
   (`O:src/lib/multiplayer/p2p.ts`, 570 lines) is imported by nothing.
2. **Current v3 is real for exactly 7 tables** (dice, roulette, slots, plinko,
   keno, baccarat, hilo — `T:93-99`, `A:src/lib/chain.ts:66-88`) *when* house +
   token + wallet + vault + chain conditions all hold; otherwise the same tables
   silently fall back to preview rounds (labelled, `A:src/components/boards.tsx`
   live/preview logic). Blackjack, mines, Casino Hold'em, heads-up, two-seat are
   device-only, labelled "settles on this device". Chapel/Wallet locks/faith are
   byte-identical localStorage code to the original (`A:src/lib/seat.ts` diff = ∅).
   No on-chain lottery, tithe, pay desk, competition, staking distribution, or
   buyback execution exists in v3.
3. **Three paytables are player-edge / bank-draining as written and v3 faithfully
   ported them. Do not launch mainnet value on them unchanged:**
   - **Keno 1-pick: RTP 2000%.** Full-card-only 80× for any pick count 1–10
     (`O:play.ts:127-144`, `T:507-522`). P(full|1 pick)=10/40=25% → EV 20× stake.
     2-pick RTP 461%. Only 3-pick is sane (97.2%). A player betting 125 RISER
     1-pick repeatedly expects 2,500/cycle vs the 10,000 payout cap; the cap
     does not save the bank, it just sizes the drain.
   - **Baccarat banker bet: RTP ≈101.2%.** Player *and* banker pay 2× gross, no
     commission (`O:play.ts:151-177`, `T:524-561`). Single-deck P(banker)≈45.88%,
     P(player)≈44.69%, P(tie)≈9.42% (MC 400k, §3) → banker EV 2×.4588+.0942=1.012.
     Standard baccarat pays banker 1.95× gross precisely to fix this.
   - **Mines: RTP 100% (zero edge) and max 2,300×.** `mineMult` is the exact fair
     odds product (`O:play.ts:220-224`); clearing all 22 safe tiles pays 2,300×.
     At the stated 500,000 max stake that is a 1.15 **billion** RISER liability.
     Even with an edge added, v4 must cap stake by `bank/2300` or cap the mult.
4. **Lock weight is amount-blind (critical bug, original + current):**
   `weight = {7:1, 30:1.5, 90:2}` regardless of principal (`O:seat.ts:28,63`).
   1 RISER for 90d weighs the same as 1,000,000 RISER for 90d. Any staker-pot
   distribution built on this is instantly Sybil-farmed (split into many
   1-RISER locks). v4 weight **must** be `principal × factor`.
5. **Faith evaporates on claim (bug):** faith balance = Σ faith of *currently
   open* pilgrimage locks − spent (`O:seat.ts:125-133`). Claiming a matured
   pilgrimage deletes the row, so unspent faith disappears and balance can go
   negative if already spent. Faith is also credited **at lock start**
   (`seat.ts:84-102`) and spendable immediately while principal is still locked.
6. **Interactive games cannot be ported by "one beta per round".** If a single
   hash-chain reveal derives the whole shoe/minefield, the player computes all
   future cards/mines the moment it is revealed — before deciding. v4 needs
   **one chain link per information reveal** (per card stage / per tile), or
   delayed-settlement designs detailed in §5. This is the main v4 architecture
   decision; everything else is bookkeeping.
7. **Heads-up Hold'em as specified (PvP, blinds, stacks) is not implementable
   trustlessly with a hash chain alone** — hole cards must be private during
   betting, but any on-chain derivation is public once seeds/reveal are known.
   Minimal options in §4.11: keeper-as-trusted-dealer, or house-banked showdown
   (what the code actually does). Owner must choose; do not promise PvP.

---

## 1. Cross-cutting mechanics (apply to every feature)

### 1.1 Randomness / fairness
| | Original | Current v3 | v4 must |
|---|---|---|---|
| Source | Browser CSPRNG, player-side, unverifiable, result invented locally (`O:play.ts:36`) | Keeper hash chain: commitment pre-committed, FIFO reveal, `beta=hash(reveal,playerSeed,player,nonce,game,choice)` (`T:betaFor`), draw stream `rand(beta,counter,n)=(hash(beta,counter)>>192)%n` | Keep. Add per-stage links for interactive games (§5); beta must also bind `stage`/`action` so a reveal can't be replayed across stages |
| Keeper power | n/a | Cannot bias (player seed unknown at commit); **can withhold** → 600s timeout pays max (`T:84,945-998`); keeper *knows* outcome once Play lands (seed is public) — collusion/leak risk inherent | Same; document. Consider shorter timeout for interactive stages + player-action deadlines so neither side can stall (§5.3) |
| Chain supply | n/a | 10,000 links/chain, rotate <100, next-chain pre-commit, force-rotate owner-only when idle (`T:722-751`, `K:README:35-41,150-154`) | Interactive rounds consume 2–25 links; chain length/rotation thresholds must scale (mines worst case 22 links/round) |
| Verification | None | `lastOf` proof (beta/reveal/seed), app verify panel, `showFromBeta` reproduces 7 games (`A:play.ts:482-515`) | Extend proof to full stage transcript; store per-round stage reveals or emit them in a getter/event-equivalent |

### 1.2 Money accounting / loss split
- Original copy: dead wallet gets "15% of a net loss" (`O:routes/house.tsx:110`),
  stakers get "The 10% staker share divided by weight. No APY"
  (`O:routes/wallet.tsx:88`). The 70/15/10/5 split is **never stated in original
  UI copy**; 70 bank / 5 buyback are v3 inventions (reasonable ones).
- Original .sol: on dice loss only `stakerPot += 10%` is accounted; the other
  90% of the stake simply vanishes from accounting (stake was removed from
  vault, never added to bank), `burned`/`buybackBalance` never change, dead
  wallet never paid (`O:contracts/CovenantHouse.sol:85-101`). Insolvent-by-design
  accounting; do not port.
- v3 (correct): stake escrowed into bank at Play, `reserved` = Σ max payouts,
  invariant `bank ≥ reserved`; on net loss split 70/15/10/5 with floor rounding,
  remainder to bank; dead 15% accrues in `deadPending`, flushed ≥10,000 RISER
  or owner `FlushDead`; win/push = no split (`T:839-943`). Payouts credit vault,
  not wallet. Identity: jetton wallet = Σvault + bank + stakerPot +
  buybackBalance + deadPending.
- **v4 must extend the identity** with every new escrow: locks principal,
  pilgrimage principal, lottery pot + carryover, tithe escrow, pay-desk escrow,
  competition prize, PvP pots/rake, interactive extra wagers (double/split/call).
  Every feature below states its bucket. `stakerPot` and `buybackBalance`
  currently only accumulate — **no distribution/execution path exists** (§6.4, §7).

### 1.3 Stake limits & rounding
- Tables state min 1 / max 500,000 RISER except keno max 10,000 (and 10,000
  payout cap), Casino Hold'em ante max 5,000, heads-up buy-in 20–50,000
  (`O:tables.ts:19-195`, identical in `A:tables.ts`). v3 enforces 1–500,000
  (keno ≤10,000) in raw 9-decimal units (`T:73-76,779-781`).
- Original money rounding: payout rounded to 2dp (`O:play.ts:68-72`); v3:
  integer `stake × multX100 / 100` floor. v4: keep integer raw units everywhere;
  define every multiplier as an exact rational (numerator/denominator), not
  x100 floats — mines/hold'em/faith need more precision.
- **Max-payout reservation is the binding constraint**, not stake max: a table
  is only offerable if `bank ≥ reserved + maxPayout`. v4 must surface
  "bank can't cover this bet" per table (v3 reverts `E_BANK_TOO_LOW`).

### 1.4 Deck / shoe composition (all card games)
Original: **fresh single 52-card deck per round**, Fisher–Yates shuffled,
drawn by `pop()` (`O:play.ts:47-66`). No shoe, no penetration, no burn card,
no reshuffle point. Baccarat/hilo in v3: distinct-card rejection draws from
beta, equivalent distribution. v4 interactive: same single-deck-per-round,
cards drawn without replacement, used-mask on-chain (§5). State this in rules;
card-counting across rounds is impossible by construction.

---

## 2. The 12 tables — audit table

RTP = expected gross return per unit staked (optimal/naive as noted). "Current"
assumes house live; else preview. Detail + v4 rules per game in §4.

| # | Table (min–max) | Original behavior + exact math (refs) | RTP | Current state | Gap → fully on-chain | v4 must implement (summary) |
|---|---|---|---|---|---|---|
| 1 | Roulette 1–500k | 0–36 uniform; straight 36×, red/black/even/odd 2×, dozen 3×, zero kills outside (`O:play.ts:94-107`, `tables.ts:19-34`). One bet per spin only | 97.30% all bets (36/37) | **On-chain** game 1, choice 0–43 (`T:470-481`) | None functional. No multi-bet / split / corner / column / 1–18,19–36 bets exist anywhere | Keep as-is. Optional: multi-bet in one Play (choice list) — invented feature, owner decision |
| 2 | Dice 1–500k | 2d6; under/over 7 → 2.30×, exact 7 → 5.76×, exact sum s → 34.56/ways(s)× (`O:play.ts:79-92`, `tables.ts:200-206`) | 95.83% / 96.00% / 96.00% | **On-chain** game 0, choice 0–13 (`T:458-468`) | None | Keep. Note exact-sum mults: 2/12→34.56×, 3/11→17.28×, 4/10→11.52×, 5/9→8.64×, 6/8→6.912× (v3 x100 truncates 691.2→691) |
| 3 | Slots 1–500k | 3 reels × 6 symbols uniform indep. [7,BAR,GEM,BELL,CHY,STAR]; triples 25/10/5/5/2/2×, any pair 1.5× (`O:play.ts:28,109-117`) | **85.19%** (harshest table) | **On-chain** game 2 (`T:483-496`) | None | Keep or soften paytable (owner call — 14.8% edge vs ~3–5% elsewhere is an outlier players will feel) |
| 4 | Plinko 1–500k | 8 fair L/R steps, bucket=rights 0–8; low [5.6,2.1,1.1,1,.5,1,1.1,2.1,5.6], med [13,3,1.3,.7,.4,.7,1.3,3,13], high [29,4,1.5,.3,.2,.3,1.5,4,29] (`O:play.ts:30-34,119-125`) | 98.98% / 98.91% / 99.06% | **On-chain** game 3 (`T:498-505`) | None. Note sub-1× buckets are partial losses — loss split applies to net loss in v3, correct | Keep. Edge ~1% is thin vs 0.005 GRAM/round attach economics on small stakes |
| 5 | Keno 1–10k, payout cap 10k | Pick 1–10 of 40, draw 10; **only full card pays, flat 80×** regardless of picks; payout capped 10,000 (`O:play.ts:127-144`) | **2000% (1 pick), 462% (2), 97.2% (3), 18.4% (4), →0% (10)** | **On-chain** game 4, same math (`T:507-522`) — **live drain** | Paytable itself is broken, not the port | **Fix paytable before value** (§4.5): per-pick-count full-card mults at ~96% RTP, or standard partial-hit paytable. Keep cap |
| 6 | Baccarat 1–500k | Single deck, P/B/P/B + standard third-card tableau; Player 2×, Banker 2× (no commission), Tie 9×, P/B bet pushes on tie (`O:play.ts:146-188`) | Player 98.8%, **Banker 101.2%**, Tie 84.8% | **On-chain** game 5, same math (`T:524-561`) — **banker drain** | Paytable broken | **Banker pays 1.95× gross** (5% commission) → RTP 98.9%; or "no-commission, banker-6 pays half" variant. Owner picks (§4.6) |
| 7 | Hi-Lo 1–500k | **Single step only** in code: 2 distinct cards, call higher/lower, hit 1.9×, rank match push 1×, miss 0. Ace low…King high. Copy claims "multiplies by 1.9, capped at 20×, cash out or lose" — chain/cash-out **not implemented** (`O:play.ts:190-214`, `tables.ts:104-118`) | 95.29% single-step (hit 47.06%, push 5.88%) — but note: first card is *not shown before the call* in code; player calls blind | **On-chain** game 6, single-step, blind call (`T:563-572`) | Stated game (streak + cash out, 20× cap) ≠ implemented game (one blind call) | Decide: (a) keep single-step, fix copy, show first card before call (changes RTP by rank — needs rank-dependent mults), or (b) build streak version as stateful round (§4.7). Recommend (b) with per-step link + cash-out |
| 8 | Mines 1–500k | 5×5=25 tiles, 3 mines, reveal safe tiles, cash out ≥1 safe; mult(safe)=Π(25−i)/(22−i) rounded 2dp; mine = lose all (`O:play.ts:216-224`, `boards.tsx:141-172`) | **100%** (fair odds, rounding aside); max 2,300× @22 safe | **Preview/device only**; mines visible in client state (cheatable) | Whole game: hidden placement, sequential reveals, reserve | Stateful round, per-tile link reveal w/ conditional mine prob 3/(25−k), add edge (e.g. ×0.97), cap mult and/or stake-by-bank (§4.8) |
| 9 | Blackjack 1–500k | Single deck fresh/hand; dealer stands all 17s; natural 3:2 (2.5× gross); double only hard 9/10/11, first decision, unsplit; split equal-rank pair once, no double-after-split, split aces 1 card + stand, split 21 ≠ natural; **no insurance, no surrender**; dealer hole drawn upfront in code despite stated rule it is drawn after player acts (`O:play.ts:226-281`, `boards.tsx:96-249`) | ~99.4–99.6% basic strategy (est.; restricted double/split vs S17/3:2/single-deck — sim required before quoting) | **Preview/device only** | Whole game: hidden hole, decision points, extra escrow, reserve 4× stake | Stateful round §4.9: deal reveal (player 2 + upcard), hit/double/split stages, dealer stage; escrow extra stake on double/split; action deadlines |
| 10 | Casino Hold'em ante 1–5k | Ante → hole 2 + flop 3 → call exactly 2× ante or fold; turn+river; dealer qualifies pair of 4s+; non-qualify: ante 1:1, call returned (4× ante gross); qualify+win: ante 1:1 + call 1:1 (6× ante gross on 3× wagered); push 3×; **royal ante bonus 100:1** (105× ante gross). **No other ante paytable** (straight flush etc. pay as plain win) (`O:play.ts:294-383`, `boards.tsx:251-262`) | Well below standard Casino Hold'em (~97.8% optimal *with* full ante paytable); without ante bonuses edge is several points worse — sim required | **Preview/device only** | Whole game + missing ante paytable decision | Stateful 2-stage round §4.10; reserve 105× ante (or add standard ante paytable + reserve accordingly); call escrow |
| 11 | Heads-up Hold'em 20–50k | Copy: PvP matched stacks, host = small blind, blinds 1/20 & 1/10 buy-in, 2% rake. Code: **no opponent, no blinds, no betting** — device deals host vs "seat", full board, showdown; host win pays 1.96× stake (2× pot −2%), tie 1×, loss 0 (`O:play.ts:385-398`, `tables.ts:168-181`) | ~98% of pot to winner; host EV ≈ −2%×P(win) vs random seat (before tie splits) | **Preview/device only** | Everything: opponent model, escrow, betting rounds, rake destination | Owner must choose model (§4.11): (A) house-banked showdown (port code as-is, fix copy), (B) PvP keeper-dealt with betting rounds + deadlines. (A) is 1-stage; (B) is the largest build in v4 |
| 12 | Two-seat Blackjack 1–500k | Copy: two seats, same wager, "seat can leave only while other chair empty". Code: **one player funds both seats, both auto-play hit-until-17, no decisions**, vs dealer (also hit<17); naturals 2.5×/seat; payout = sum (`O:play.ts:400-424`, `boards.tsx:110`) | Auto-strategy (dealer mimic) ≈ 94–96% per seat (est.) — much worse than basic strategy; total wager is 2× stated stake | **Preview/device only** | Opponent/seat model, decisions, leave rule — all theater | Choose (§4.12): (A) one player, two decision hands vs dealer; (B) two PvP seats vs house dealer, join/leave/turn order. Recommend (B) if "seat" language kept, else rename (A) |

### 2.13 Original .sol dice (contradiction, do not port)
`playDice` + VRF fulfill: win if `rand%100<48`, pays 2×, stake 1–500,000
(18-dec), no choice of bet type (`O:contracts/CovenantHouse.sol:66-101`).
RTP 96% but a *different game* from UI dice (2.30× under/over etc.).
Frontend ABI doesn't even include `playDice` (`O:src/lib/chain.ts:21-119`).
v3 correctly followed the UI math. Recorded here so nobody "restores" it.

---

## 3. Critical math (verified by enumeration / MC this audit)

| Game/bet | Exact EV derivation | RTP |
|---|---|---|
| Roulette any | 36/37, 2·18/37, 3·12/37 | 97.297% |
| Dice under/over | 2.30 × 15/36 | 95.833% |
| Dice seven / exact sum | 5.76 × 6/36; (34.56/ways)×(ways/36) | 96.000% |
| Slots | Σ over 216 reel combos (triples 25+10+5+5+2+2, 90 pair combos ×1.5) /216 = 184/216 | 85.185% |
| Plinko L/M/H | Σ C(8,k)/256 · table[k] | 98.984% / 98.906% / 99.063% |
| Keno full-card p, picks n | C(40−n,10−n)/C(40,10): n=1: .25, 2: .05769, 3: .012146, 4: .002298, 5: .000383, 6: 5.47e-5, 7: 6.44e-6, 8: 5.9e-7, 9: 4.2e-8, 10: 1.18e-9 | 80p: **2000%, 461.5%, 97.17%, 18.38%, 3.06%, 0.44%, 0.052%, …** |
| Baccarat (1 deck, MC 400k) | P(P)=.4469, P(B)=.4588, P(T)=.0942 | Player 98.81%, **Banker 101.19%**, Tie 84.81% |
| Hi-Lo single blind call | P(hit)=16/34=.4706, P(push)=2/34=.0588 (distinct cards, rank symmetry) → 1.9·.4706+.0588 | 95.294% |
| Mines | mult(k)=C(25,k)/C(22,k) exactly inverse of survival prob C(22,k)/C(25,k) | 100.000% ∀k (2dp rounding ±) |
| Mines mult ladder | k=1..22: 1.14, 1.30, 1.49, 1.73, 2.02, 2.37, 2.82, 3.38, 4.11, 5.05, 6.32, 8.04, 10.45, 13.94, 19.17, 27.38, 41.07, 65.71, 115, 230, 575, **2300** | — |
| Blackjack natural prob | 2·(4/52)(16/51) | 4.827% |
| Hold'em max | Royal: ante 101× gross + call 4× gross (2× call returned + 2× profit… precisely code: `stake*101 + stake*4`) | 105× ante; wagered 3× ante |
| Heads-up rake | Winner gross 1.96× buy-in from 2× pot → rake 0.04× buy-in = 2% of pot; tie: no rake taken in code | — |
| Pilgrimage faith face value | 1 faith = 1 scroll = 0.01 RISER pot entry → per 1M locked: 7d 20 faith = 0.20 RISER face, 30d 0.60, 90d 1.50 — **0.00015% of principal at best**. Faith is near-worthless as priced unless pot is subsidised | — |
| Tithe endpoints | 5 paid → 6 scrolls (+20% bonus), 500 → 1,100 (+120%). Curve between undefined | — |
| Timeout liability | Keeper stall pays **max** payout: e.g. roulette straight 36×, slots 25×, keno min(80×,10k cap), plinko high 29×. With keno-1-pick this compounds the drain | — |

Reserve (max gross payout) per unit stake — v4 bank sizing:
roulette 36×, dice 34.56×, slots 25×, plinko 29×, keno 80× (cap 10k abs.),
baccarat 9×, hilo 1.9× (single) / 20× (streak cap), mines 2,300× (!),
blackjack 4×, hold'em 105× ante, heads-up 1.96× buy-in (from escrows, not bank,
if PvP), two-seat 5× (auto) / 8× (decisions + doubles).

---

## 4. Per-table detail: decisions, undefined rules, exact v4 rules

Conventions for all v4 stateful games (§5 gives the shared machine):
escrow at start, reserve max payout at start, extra wagers escrowed at the
decision that creates them (revert decision if vault/bank can't cover),
loss split applies once at final settlement on total net loss
(total wagered − gross payout, if positive), timeout/deadline rules §5.3.

### 4.1 Roulette — done
Original/v3 identical. Undefined: none material. v4: no change except optional
multi-bet. If multi-bet added: each spot is a sub-bet, reserve = max over
pockets of Σ payouts for that pocket (not Σ maxes), split on net.

### 4.2 Dice — done
v4: keep. Use exact rational 3456/ways x1000 to avoid 6.91 vs 6.912 truncation.

### 4.3 Slots — done, paytable outlier
85.19% RTP vs 95–99% elsewhere. Undefined: none. v4 owner decision: keep
(harsh, high margin) or raise pair to 2× (RTP → 106% — too far) / add
"any 7" consolation. Minimal sane softening: pair 1.5×→1.5× keep, triples
CHY/STAR 2×→3×, GEM/BELL 5×→6× ⇒ RTP ≈ 88.4%. Still harsh; flag to owner.

### 4.4 Plinko — done
Undefined: none. v4 keep. Note partial-return buckets (<1×) trigger loss
split on the net loss in v3 — keep that semantics explicitly.

### 4.5 Keno — PAYTABLE MUST CHANGE
Original rule "full card 80×" only makes sense for 3 picks. Minimal invented
fix preserving the headline ("full card pays big", cap 10,000, pick 1–10/40,
draw 10): full-card multiplier by pick count at ≈96% RTP,
`mult(n) = floor(0.96 / p_full(n))` capped at 80×… that gives n=1: 3.84×,
2: 16.64×, 3: 79.04× (≈80, keep 80), 4: 417×, 5: 2,506×, 6: 17,544× —
then the 10,000 payout cap binds for n≥5 unless stake tiny, and reserve
explodes. **Recommended minimal:** restrict picks to 3–10 *and* scale:
n=3: 80×, 4: 400×, 5: 2,400×, 6+: keep formula but stake max per n such that
`stake×mult ≤ 10,000` cap is reachable-not-binding… Simpler and more keno-like:
standard partial-hit paytable (invented, owner-approved) — but that is a new
game feel. **Decision required from owner; do not ship current math.**
Interim safety if v3 must run: disable 1- and 2-pick in contract
(`choice>=3`) — one-line guard, RTP then ≤97.2%.

### 4.6 Baccarat — PAYTABLE MUST CHANGE
Tableau in code is standard and correct (`O:play.ts:179-188`, `T:bankerTakes`):
natural 8/9 stands both; player draws ≤5; banker vs player-third-pip:
≤2 always, 3 unless third=8, 4 on 2–7, 5 on 4–7, 6 on 6/7, 7 stands;
player stands 6/7 → banker draws ≤5. v4: banker win pays **1.95× gross**
(commission 5% of profit), player 2×, tie 9×, P/B push on tie.
RTPs → Player 98.8%, Banker 98.9%, Tie 84.8%. Tie bet is a sucker bet;
optionally raise tie to 10× (RTP 94.2%). Owner decision, banker fix is not optional.

### 4.7 Hi-Lo — stated ≠ implemented; build the stated game
Implemented: one blind call (first card not shown pre-call in either version —
boards show cards only after settle). Stated: "Call the next rank higher or
lower. A match stays. A hit multiplies by 1.9, capped at 20×. Cash out, or
lose the wager on a miss" (`tables.ts:110-116`) — i.e. a streak ladder.
Undefined in stated version: starting card shown? deck reshuffled per step or
depleting? match = push-and-continue or push-and-end? cash-out minimum steps?
1.9× flat regardless of rank (calling higher on a King = impossible, on Ace =
near-certain — flat 1.9× is exploitable if first card shown: higher vs Ace
wins 48/51≈94% ×1.9). **Minimal invented v4 rules (recommended):**
- Stateful round; stage 0 reveal shows first card (distinct-card stream,
  depleting 52-deck, used-mask on-chain).
- Each step: player calls Higher/Lower (action msg), keeper reveals next card
  (1 link/step). Rank match: card consumed, multiplier unchanged, round
  continues ("a match stays"). Hit: mult ×= stepMult(rank, call) where
  stepMult = 0.97 / P(hit | current rank, remaining deck) — rank-fair pricing,
  computed on-chain from remaining rank counts (needs rank-count state, or
  approximate from current rank only: P(higher)= (13−r)/13 adjusted… exact
  remaining-count is doable: store used-mask, derive counts).
  Flat 1.9× only if call is blind — reject that, it's a worse game.
- Cash out any time after ≥1 hit (action msg, settles at current mult);
  miss = lose stake; mult capped 20× (auto-cash-out at cap); deck exhaustion
  (51 steps) auto-cash-out. Reserve 20× stake at start.
- Simpler fallback if owner wants minimal build: keep v3 single blind call,
  fix copy to match. RTP 95.29% is fine.

### 4.8 Mines — stateful, add edge, cap liability
Original exact: 25 tiles, 3 mines uniformly placed, reveal order free,
cash-out after ≥1 safe at fair mult (ladder §3), mine loses all, no partial
cash-out, no auto-cash at 22 (player must click; grid then fully known).
Undefined: mine count choice (fixed 3), stake-scaled cap — none.
**v4 rules:**
- Start: escrow stake, reserve `min(2300×stake×edgeFactor, cap)` — therefore
  enforce `stake ≤ bankAvailable / maxMult` at start; realistically also cap
  cash-out mult at e.g. **100×** (auto-cash-out when reached, ~14 safe) and/or
  cut max stake for mines to e.g. 5,000. Owner decision; 500k×2300 is absurd.
- Edge: mult(k) = 0.97 × Π(25−i)/(22−i) (97% RTP at any cash-out point).
- Reveal: player picks tile (action), keeper reveals 1 link; mine iff
  `rand(beta,0,25−k) < 3` where k = tiles already safely opened (conditional
  hypergeometric — distributionally identical to pre-placed mines for the
  safe/mine sequence; unopened mine positions never need to exist).
  Picked-tile mask on-chain prevents re-pick. Safe → k++, continue;
  mine → settle 0. Cash-out action settles at mult(k), k≥1.
- Timeout: if keeper doesn't reveal a pick in time, settle at mult(k)
  (current cash-out value), **not** max — max here is 2,300× and would be
  farmed by inducing stalls. If player doesn't act, §5.3 auto-cash-out at mult(k)
  (k=0 → refund stake minus… propose full refund, round never started).

### 4.9 Blackjack — stateful; exact decision tree
Original exact rules (code, `O:play.ts:226-281`, `boards.tsx:116-249`):
- Fresh 52-deck/hand. Deal: player 2, dealer 2 (hole hidden in UI; stated
  rule "hole drawn only when player stands, doubles, or busts" `tables.ts:161`
  contradicts code — **implement the stated rule in v4**, it's also the only
  fair on-chain option).
- If either initial hand = 21: immediate settle, no decisions, no insurance
  offered. Player natural vs dealer natural = push; natural pays 2.5× gross.
- Decisions (active hand): Hit (unbounded; hitting to 21 does **not**
  auto-stand in code — player may hit again and bust; v4: auto-stand on 21,
  flag as deliberate fix), Stand, Double (only first decision, hard 9/10/11
  only — soft hands use ace=1 hard total in `canDouble`, so A+8 "hard 9" *can*
  double in code; exactly one card then stand; extra stake escrowed),
  Split (only initial pair of **equal rank** — K+Q cannot split; once only,
  no re-split; each hand gets one card immediately; split aces: one card each
  then forced stand, 21 after split is not natural; no double after split —
  double button hidden when hands=2). Split escrows second stake.
- Dealer: hits until total ≥17, **stands on soft 17** (`handTotal<17` loop).
  Dealer plays even if player bust (code) — v4 skip if all hands bust/natural-settled.
- Payout per hand vs dealer: bust 0; natural 2.5× stake; win 2× wager
  (wager=2×stake if doubled); push 1× wager; loss 0. Split hands settled
  independently, summed. `Show.stake` under-reports total wagered on
  double/split (display bug; on-chain accounting must use total wagered).
- **Absent: insurance, surrender, even-money, re-split, DAS, multi-hand.**
  Undefined: dealer peek (moot — naturals settle immediately, which is
  equivalent to peek+no-insurance), push on dealer natural vs player 21-in-3+
  (code: dealer natural beats non-natural 21 — standard).
**v4 rules:** stages — (0) deal reveal: player 2 cards + dealer upcard
(3 distinct draws); natural check needs hole… problem: immediate-natural
settle requires knowing hole before decisions. Options: (i) draw hole at deal
stage but keep it hidden — impossible, reveal beta is public, player derives
hole. (ii) No-peek: player plays hand out; dealer natural revealed at dealer
stage and beats everything except player natural (push). This changes EV
slightly (player can double/split into a dealer natural and lose extra —
European no-hole-card rules; compensate: if dealer natural, player loses
**original stake only**, double/split extras returned — ENHC convention).
Recommend (ii)+ENHC protection, stated in rules. Player natural: pays 2.5×
immediately at deal stage unless upcard is A/10-value, in which case wait for
dealer stage to check push (escrow/reserve held; no decisions offered).
- Hit/double/split-card = 1 link reveal each (sequential distinct draws,
  used-mask). Dealer stage = 1 link, draws hole + hits until ≥17 from that
  beta's stream. Reserve 4× stake at start (double-win or split-double-win);
  extra escrows at double/split. Action deadline: auto-stand (§5.3).
  Keeper timeout at any stage: settle at **max for current state**? Farming
  risk vs fairness: propose payout = 2× total wagered (win, not natural/max)
  if keeper stalls mid-hand; at deal stage (no cards seen) refund + … owner
  decision, document. Simpler uniform rule §5.3.

### 4.10 Casino Hold'em — stateful 2-stage; ante paytable missing
Original exact (`O:play.ts:294-383`): ante A (1–5,000); hole 2 + flop 3 shown;
decision: Fold (lose A) or Call 2A; turn+river+dealer hole 2 revealed;
best-5-of-7 both sides (`eval5/bestHand`, categories 0–8, wheel straight,
group-kicker tiebreaks — verified correct incl. royal detection);
dealer qualifies with pair ≥4s (or any two-pair+; `qualifies:334-340` — note
pair of 2s/3s + board pair = two pair qualifies, correct per standard rules);
settlement table §2 #10. **No ante bonus paytable** except royal 100:1 —
standard Casino Hold'em pays ante: royal 100:1, SF 20:1, quads 10:1,
full house 3:1, flush 2:1, straight 1:1, else ante pushes (only call pays).
Original instead pays ante 1:1 on any qualify+win and 0 bonus otherwise —
a materially worse, non-standard game. Undefined: fold after call (no),
side bets (none). **v4:** stage 0 reveal hole+flop (5 draws), decision
fold/call (escrow 2A), stage 1 reveal turn/river/dealer-hole (4 draws),
settle. Reserve: 105A as-coded, or if standard ante paytable adopted
(recommended — it's the game players expect; sim RTP ~97.8% optimal call
strategy), reserve still 105A (royal). Bank must cover 105×5,000=525,000 at
max ante — enforce stake-by-bank. Keeper timeout: stage 0 → refund ante;
stage 1 (after call) → pay as qualify+win non-royal (6A) [proposed §5.3].

### 4.11 Heads-up Hold'em — opponent model is THE decision
Stated: 2 players, matched stacks 20–50,000, host small blind, blinds
buy-in/20 & buy-in/10 (i.e. 10 big blinds deep — a shove-fest structure),
winner pays 2% rake. Undefined: betting rounds/limits (NL/PL/fixed?), number
of hands per match (one hand for stacks? cash game until leave?), rake cap,
rake destination, disconnect/timeout, who is host in hand 2 (button alternates?),
all-in/side-pot (heads-up: none needed), showdown/muck rules.
Code: single showdown, no decisions (§2 #11). P2P lib unused.
**v4 options:**
- **(A) House-banked showdown (minimal, recommended first):** port code math
  exactly as a 1-stage game vs house "seat": escrow buy-in B, reserve 1.96B,
  reveal both holes + board (9 draws), settle 1.96B / B / 0; rake 0.04B on
  host win goes to loss-split buckets (define: treat as net loss of 0.04B?
  cleaner: rake → stakerPot/buyback/dead split 50/… owner picks; simplest:
  rake enters bank, disclosed). Rename copy: not PvP, no blinds. RTP ≈98%×…
  precisely EV = 1.96·P(win)+1·P(tie); P(win)≈P(loss) by symmetry.
- **(B) True PvP (large build):** lobby escrow (host posts B, guest matches B,
  expiry/refund if unmatched), keeper-as-dealer: deck derived from chain
  reveal + both players' seed commitments; keeper privately sends each player
  their hole cards off-chain (trusted for confidentiality — must be disclosed;
  keeper collusion can leak), betting rounds preflop/flop/turn/river as
  on-chain actions with pot/stack state, blinds B/20+B/10, no-limit,
  action deadlines (timeout = fold, or check if no bet), board stages revealed
  by keeper links, showdown reveals seeds+deck for verification, rake 2% of
  pot (cap: propose min(2% pot, B/10)? original uncapped — keep uncapped,
  destination: split like loss split or to stakerPot), match = single hand
  for stacks (proposed minimal; multi-hand cash game is another state machine).
  Fold = other player wins pot minus rake (rake on fold: original silent —
  propose no rake if fold preflop, 2% thereafter… or always; owner picks).
  **Trustless PvP poker needs mental-poker/ZK — out of scope, say so in copy.**

### 4.12 Two-seat Blackjack — seat model decision
Stated: both seats same wager, blackjack rules, "a seat can leave only while
the other chair is empty" (i.e. once both seated, neither can leave mid-match?
undefined: leave between hands? match length?). Code: one wallet, two auto
hands, no decisions, no second player, leave rule meaningless.
**v4 options:**
- **(A) Solo two-hand:** one player, two hands, decisions per hand sequentially
  (like split but independent initial hands, each may double/split? — cap:
  propose no split in two-seat to bound reserve; double allowed hard 9–11).
  Reserve 8× stake (two doubled wins) / 5× if no double. Rename table.
- **(B) PvP seats vs house dealer (recommended if name kept):** seat A opens
  table posting wager W (expiry if B never joins → refund), seat B joins
  posting same W, deal stage (A2+B2+upcard), decisions A then B (hit/stand/
  double; split: propose disallow to bound state, or allow once/seat),
  dealer stage, each seat settled vs dealer independently (house-banked,
  not player-vs-player pot). Leave: only before deal / while other seat
  empty (implements stated rule); disconnect mid-hand = auto-stand on deadline.
  Reserve 4W per seat (8W total) from bank. Naturals/ENHC as §4.9.

---

## 5. v4 stateful-round machine (shared by mines/BJ/hold'em/hilo/two-seat/PvP)

### 5.1 Why per-stage links
Hash-chain reveal is public the instant it lands. Any future randomness
derived from an already-revealed beta is computable by the player. Therefore
each *information event* (card dealt, tile resolved, board street) must be
derived from a **fresh, not-yet-revealed link**, mixed with player seed +
round id + stage index. Sequential draws within one stage (dealer hits,
turn+river) may share that stage's beta stream — no decision intervenes.

### 5.2 State per round (on-chain)
`roundId, game, player(s), stake, extraWagered, reservedMax, stage, deadline,
usedCardMask(52b) / pickedTileMask(25b), hands/board/tiles, currentMult,
playerSeed, linkIndexBase`. Actions: `StartGame` (escrow+reserve+reserve
links), `Act(roundId, action)` (hit/stand/double/split/call/fold/pick/
cash-out/higher/lower/bet…), keeper `RevealStage(roundId, reveal)` FIFO as v3,
`TimeoutStage(roundId)` anyone, `ClaimStalled(roundId)` for player-stall.
Link reservation: `revealsLeft > pendingStages` invariant generalises v3's
`revealsLeft > pendingCount`; worst-case links per round must be reservable
(mines 22, BJ ~12, hilo 51) or chain must rotate mid-round via next-chain
activation without pending rounds — v3 only activates next chain when
`pendingCount==0`, so **v4 must allow chain handover with rounds in flight**
(each round binds to chain id + link index; reveals accepted from either
chain in FIFO order per chain) or enforce huge chains. Flag: real design work.

### 5.3 Deadlines & timeouts (invented — original silent)
- Keeper reveal deadline per stage: 600s as v3 (consider 300s interactive).
  Keeper stall settlement must not pay theoretical max where max is farmable
  (mines 2,300×, hold'em royal 105×): proposed per-game stall payouts in §4
  (current cash-out value / ordinary win / refund pre-decision). Uniform
  alternative: pay `max(stakeBack, currentValue)` + penalty from a keeper
  bond — bond is new mechanism, owner decision.
- Player action deadline: propose 600s from stage reveal; on expiry anyone
  can force the default action: BJ/two-seat auto-stand, hold'em auto-fold,
  hilo/mines auto-cash-out at current mult (mines k=0: refund), PvP poker
  check-or-fold. Prevents reserved-bank hostage rounds.
- Double/split/call actions revert if vault < extra or bank reserve exceeded.

### 5.4 Gas/attach economics
v3 Play attaches 0.005 GRAM, 0.002 kept, excess refunded. Stateful rounds:
attach per action + per keeper reveal (keeper pays own msg ~0.05 GRAM value,
net gas ~0.002–0.0035/round per README). A 15-action mines/BJ round costs
~15× single-shot in messages — still small, but UI must batch expectations
("each hit is a wallet confirmation" unless session keys/relayer — flag UX:
TON Connect confirmation per action will feel slow; consider signed-action
relayer where player pre-signs… out of audit scope, owner/product decision).

---

## 6. Chapel + Wallet + House — audit table

| Feature | Original behavior + math (refs) | Current state | Gap | v4 exact rules (invented where flagged †) |
|---|---|---|---|---|
| Vault deposit | On-chain ERC20 `transferFrom`, vault credit (`O:Sol:46-52`); UI approve+deposit (`O:floor-store.ts:298-340`) | **On-chain** jetton transfer + `RISD` tag → vault (`T:639-657`); untagged/non-owner-fund transfers also credit vault (funds never vanish) | None | Keep. †Define dust/zero, wrong-token sends unrecoverable (disclose) |
| Vault withdraw | On-chain, vault debit + transfer (`O:Sol:54-59`); no amount>0 check in .sol (0 allowed) | **On-chain** (`T:753-766`), amount>0, jetton msg 0.02 GRAM attached; bounce **not** auto-recredited (`T:onBouncedMessage`) | Bounce reconciliation manual | Keep + †bounce handler recredit or explicit owner-reconcile runbook; keep house GRAM float ≥ reserve |
| Bank fund | Owner only, `transferFrom` (`O:Sol:61-66`) | Owner jetton + `RISF` tag → bank; non-owner fund-tag → own vault (`T:649-653`) | None | Keep |
| Locks (stake) | localStorage only; terms 7/30/90d, weight 1/1.5/2 **amount-blind**, any amount>0, unlimited locks, "one wallet may hold all three" (copy) vs code unlimited; no funds move; claim after term deletes row; early claim error string (`O:seat.ts:28,55-73,104-111`, `wallet.tsx:85-109`) | **localStorage, identical code**; weight displayed, stakerPot accrues on-chain but **never distributed** | Everything: custody, weight, distribution, claim | §6.1 |
| Pilgrimage | localStorage; min 1,000,000, terms 7/30/90, faith = amount/1M × 20/60/150 **credited at start, fractional allowed** (1,000,001 @7d = 20.00002 faith), spendable immediately, principal "locked" (theater), claim deletes row **and its unspent faith** (`O:seat.ts:29,42-44,84-102,125-133`) | **localStorage, identical** | Everything | §6.2 |
| Faith balance/spend | Earned−spent from local rows; spend appends local record, "enters lottery, pot does not rise" (`O:seat.ts:113-133`, `chapel.tsx:39-50`) | localStorage identical | No on-chain faith, no lottery to enter | §6.2–6.3 |
| Holy lottery | Copy only + faith-spend button: scroll = 0.01 RISER; **paying** fills pot, **burning** destroys 0.01 and still counts; draw pays 90% to one scroll, 10% carries; pot shown "Empty", no draw ever runs, no round timing, no ticket registry (`O:chapel.tsx:28-53`) | Copy + local faith spend; pot hard-coded "Empty" (`A:Chapel.tsx:66-91`) | Entire mechanism | §6.3 |
| Tithe | Copy only: prepay scrolls, 5→6 scaling to 500→1,100, allocate some to open round + queue rest, closing refunds unused (`O:chapel.tsx:57-60`) | Copy card only (`A:Chapel.tsx:8-15`) | Curve, allocation, queue, closing, refund price — all undefined | §6.3 |
| Pay desk | Copy only: lock vault RISER on written brief, first other wallet to submit work can be paid, poster 48h, silence pays worker (`O:chapel.tsx:65-68`) | Copy card only | Brief storage, submission, accept/reject, dispute, expiry, fees — undefined | §6.5 |
| Competition | Copy only: prize locked before first counted bet, most-RISER-ahead wallet wins, tie → more winning rounds (`O:chapel.tsx:69-71`) | Copy card only | Window, counted games, net definition, entry, prize source, settlement — undefined | §6.6 |
| Staker pot (10% loss share) | Accrues in .sol/v3; copy promises division by lock weight, no APY | Accrues on-chain (`T:stakerPot`), **no claim path** | Distribution mechanism | §6.1 accumulator |
| Buyback (5%) | Counter only, never funded in .sol; v3 accrues | Accrues, **no execution** (no DEX, no burn of bought RISER defined) | What buyback even means on TON | §6.4 |
| Dead/burn (15%) | Dead wallet settable (repeatably in .sol despite "set once" copy `house.tsx:110` vs `Sol:43`); never paid in .sol | Accrues `deadPending`, batch-flush ≥10k or owner flush to dead wallet (`T:1000-1013`); `burned` counter = transferred out (not verifiably burned — depends dead wallet being truly dead) | True burn vs dead-wallet transfer | §6.4 |
| House owner ops | setToken once, setDeadWallet (repeatable), fundBank; no bank withdraw, no pause, owner = deployer, Ownable transfer presumably (`O:Sol`, `house.tsx`) | SetToken (correctable pre-wallet), SetHouseJettonWallet once, SetDeadWallet (repeatable, only ≠house), SetKeeper, CommitChain/force, FlushDead, OwnerWithdrawBank (≤bank−reserved), OwnerWithdrawTon (≥0.1 reserve), deploy + test-jetton panels in app, owner-only House page (non-owner redirected, site stays public) | No pause/emergency stop, no ownership transfer, no staker/buyback/lottery admin (features absent) | §7 |

### 6.1 Locks + staker distribution — v4 rules
†Invented where original silent; fix amount-blind weight.
- `Lock(amount, term)`: debit vault (propose vault-funded, not wallet jetton
  transfer — original copy "locks sit on this seat" vs chapel "scrolls/faith
  come out of the wallet, not the vault" implies locks/pilgrimage are
  wallet-funded; **owner decision**: vault-funded is simpler + one signature.
  If wallet-funded: jetton transfer with `RISL`/`RISP` forward tag + term in payload).
- Principal escrow bucket `lockedPrincipal`; weight = `amount × factor`,
  factor 7d=1.0, 30d=1.5, 90d=2.0 (store ×2 integer: 2/3/4 half-units).
  Min lock: original none (>0) — †propose min 1 RISER (dust/Sybil), unlimited
  concurrent locks (drop "all three" copy or enforce max 1 per term — code
  allowed unlimited; keep unlimited, weight is linear so no farm).
- Term: `unlockAt = now + days×86400`. **No early exit** (original: early
  claim reverts; no penalty-exit defined). †Optional early exit with e.g.
  10% principal penalty to stakerPot + forfeit unclaimed rewards — owner
  decision, default: none, keep promise simple.
- Rewards: stakerPot 10% loss share distributed by **reward-per-weight
  accumulator**: on each loss-split credit, `acc += stakerPart × SCALE / totalWeight`
  (if totalWeight=0, pot carries until first lock — †or divert to bank; propose carry).
  Each lock snapshots `acc` at start; claimable = weight×(acc−snapshot)/SCALE.
  This pays only for time actually locked (original silent — snapshot method
  is the minimal fair rule). Rewards claimable any time (†propose yes,
  to vault) without unlocking principal; principal claimable at/after unlockAt,
  separately. Rounding dust stays in pot.
- Claim promises audit: original promises only "10% divided by weight, no APY"
  — accumulator satisfies it. No principal yield promised. Faith: stake locks
  earn **no** faith (weight only) — keep distinct from pilgrimage.

### 6.2 Pilgrimage + faith — v4 rules
- `BeginPilgrimage(amount, term)`: amount ≥1,000,000 RISER, terms 7/30/90,
  principal escrowed (vault or wallet per §6.1 decision), **faith credited at
  start** (original explicit, keep): faith = `floor(amount / 1,000,000) × rate`
  †floor to whole millions (original fractional faith is unspendable dust in a
  scroll system; alternative pro-rata milli-faith — floor is minimal, disclose
  "per full million"). Rates 20/60/150 per million.
- Faith is an on-chain balance `faith[addr]` (integer scrolls), **survives
  principal claim** (fix evaporation bug), non-transferable †(original silent;
  transferable faith = secondary market + farm — propose soulbound).
- Double-dip awareness: faith spendable immediately + principal returned later
  = faith is free lottery entry for locking (opportunity cost only). Priced at
  0.01 RISER/scroll face, 90d/1M yields 1.50 RISER face — negligible; either
  faith rates rise, scroll price rises, or lottery pot is subsidised from
  buyback/bank. **Economics decision for owner** — as written pilgrimage is
  decorative. Also repeat-farming: claim + re-lock same 1M every 7d = 20 faith
  per week forever; intended? Cap faith per wallet per period †if not.
- Early exit: none (original). Principal claim at term end to vault/wallet.

### 6.3 Holy lottery + tithe — v4 rules
Original defined: scroll 0.01 RISER; pay → pot, burn → destroyed, both count
as entries; winner 90% of pot, 10% carryover; faith entries do **not** fill pot.
Undefined: round length/trigger, entry weighting (1 scroll = 1 ticket? faith =
1 ticket each?), max entries, draw randomness, winner claim vs auto-pay,
empty/single-entry rounds, tithe curve/allocation/queue/closing/refund.
†Minimal invented v4:
- Rounds: fixed window (propose 7 days, owner-settable start; or threshold:
  draw when pot ≥ X and ≥24h since first entry). Entries close at round end;
  keeper reveals 1 chain link (+ round id) to draw winning ticket index
  uniformly over total tickets (weighted by tickets). If keeper stalls 600s:
  round refunds all paid entries (faith/tithe scrolls restored) — do **not**
  pay max (no max exists). Winner paid 90% of pot to vault automatically;
  10% carries to next pot. Single entrant: still draw (they win 90%, 10%
  carries — disclose) or refund; propose draw proceeds.
- Entry types, all 1 ticket each: (a) paid scroll: 0.01 RISER vault→pot;
  (b) burned scroll: 0.01 RISER vault→deadPending (true burn bucket);
  (c) faith scroll: faith balance −1, pot unchanged; (d) tithe scroll (§below).
  Ticket registry: per-round list of (addr, count) ranges for weighted draw;
  storage-bounded by aggregating per address.
- Tithe: prepay N scrolls, receive M ≥ N bonus scrolls as a tithe balance,
  allocate to open round / queue auto-allocates to next rounds †(define:
  queued scrolls auto-enter each new round up to a per-round allocation the
  user sets, default all). Curve †invented interpolation honouring endpoints
  5→6 and 500→1,100: propose piecewise-linear bonus rate… endpoints imply
  bonus 20% at 5, 120% at 500 — extremely generous (tithe buyer gets >2×
  tickets per RISER at 500, diluting faith/paid entrants; pot funded only by
  paid amount). **Flag economics**: at 500 paid (5 RISER to pot) buyer holds
  1,100 tickets; a faith entrant needs 1,100 faith = ~7.3M locked 90d to match.
  Owner must confirm curve intent. Closing: †owner closes tithe programme →
  unused tithe scrolls refunded at paid price per *paid* scroll
  (refund = unused × (paidTotal/receivedTotal) × 0.01), bonus portion not
  refundable in cash. Expiry of tithe scrolls: none stated — propose none.
- Accounting buckets: `lotteryPot`, `lotteryCarry` (or pot includes carry),
  `titheEscrow` (prepaid RISER held until allocated→pot / refunded).

### 6.4 Buyback + dead/burn — v4 rules
- Dead 15%: keep v3 batching. Define dead wallet must be a verifiably
  unspendable address (e.g. zero-address jetton wallet equivalent) or use
  jetton burn message to master if RISER supports burn — "sent to dead wallet"
  ≠ burned unless address is provably dead. †Recommend burn-to-master if
  supported, else publish dead address + rationale.
- Buyback 5%: original/v3 define nothing. †Minimal: `buybackBalance` is
  owner-withdrawable **only** to a published buyback wallet with on-chain
  label, or auto-routed: 5% → deadPending (i.e. total burn 20%) until a DEX
  route exists. Do not let it silently become owner revenue while copy implies
  buyback. Owner decision + copy must match mechanism.

### 6.5 Pay desk — v4 rules (†mostly invented)
Original: poster locks vault RISER on written brief; first other wallet to
submit work *can be paid*; poster 48h; silence pays worker.
Undefined: brief/submission storage (on-chain text expensive — store hash +
off-chain URI), who judges, reject path, multiple submissions, expiry with no
submission, fees, dispute.
†Minimal: `PostBrief(amount, briefHash, uri)`: vault→escrow, expiry †7d no
submission → refund poster. `Submit(briefId, workHash, uri)`: first submitter
locks the slot (original "first … can be paid"), starts 48h poster clock.
Poster `Accept` → pay worker (vault credit), `Reject` → †escrow returns to
poster and brief reopens once? (reject-without-consequence invites stealing
work; propose reject requires 10% poster penalty to worker, brief closes).
Silence 48h → auto-pay worker (anyone triggers). Self-submission forbidden
(other wallet). Fee: none stated — propose 0, or 2% to stakerPot; owner picks.
Content moderation / illegal briefs: off-chain problem, disclose.

### 6.6 Competition — v4 rules (†mostly invented)
Original: prize locked before first counted bet; most-ahead-by-RISER wins;
tie → more winning rounds.
Undefined: prize source/amount, window, entry, counted tables, net definition
(gross payout − stake? incl. partial returns/pushes?), min bets, sybil
(one wallet = one entry; self-play wash), settlement trigger.
†Minimal: owner `CreateCompetition(prize, start, end)` escrows prize from bank
(bucket `competitionPrize`) before start; counted = all settled house-banked
rounds in window (stateful rounds count at settlement); score = Σ(payout −
totalWagered) per wallet, wins = rounds with payout>wagered; contract tracks
per-competition score map updated at each settlement (storage cost per player
per competition — bound by one active competition at a time †); after end,
anyone triggers settle: highest score (must be >0? †if all negative, prize
rolls to next competition or returns to bank — propose roll), tie-break wins,
then †earliest to reach score. Prize to winner vault. Wash-trading note:
net-score competitions are farmable via keno-style variance; min counted
rounds †propose ≥20.

---

## 7. House owner ops — v4 checklist

Keep v3: SetToken (correctable only pre-wallet/pre-money), SetHouseJettonWallet
once, SetDeadWallet, SetKeeper, CommitChain (+force when idle), FlushDead,
OwnerWithdrawBank ≤ bank−reserved, OwnerWithdrawTon ≥0.1 GRAM reserve,
keeper rotation/health (K:README). Guardrails (token/wallet ≠ owner/keeper/
house/token) keep.
Add/decide for v4:
- **Pause**: no pause exists. †Add owner pause for new Play/StartGame/entries
  (settlements/claims/withdrawals always allowed) — incident response.
- **Ownership transfer**: none. †Two-step transfer or explicitly none.
- **Parameter admin**: lottery round length, competition create, tithe
  open/close, pay-desk fee, mines cap, stall payouts — each owner-settable
  within hard bounds, changes apply to future rounds only, never retroactive
  to escrowed rounds/locks.
- **Reserved accounting** must include: pending max payouts + stateful round
  maxes + lottery pot/carry + tithe escrow + pay-desk escrows + competition
  prize + locked/pilgrimage principal + stakerPot + buyback + deadPending.
  OwnerWithdrawBank only from truly free bank.
- **Keeper bond / stall penalty**: optional (§5.3). Keeper key compromise:
  can withhold (timeout payouts) + leak outcomes; cannot steal bank. Rotation
  playbook exists (K:README:173-180). Chain-file loss = force-rotate after
  pending timeouts.
- **Bounce handling**: jetton withdraw/burn bounce not recredited — fix or runbook.
- **Getters/indexing**: per-user locks/faith/tickets/scores, round transcript,
  competition leaderboard — app currently polls getters; v4 state size needs
  pagination getters from day one.

## 8. Decision list for owner (blocking v4 spec)

1. Keno paytable fix (§4.5) — and interim disable 1–2 picks on v3?
2. Baccarat banker 1.95× (and tie 9× vs 10×) (§4.6).
3. Mines edge + mult/stake cap (§4.8). Slots softening (§4.3)?
4. Hi-Lo: streak game (rank-fair) vs single blind call + copy fix (§4.7).
5. Blackjack ENHC/no-peek + auto-stand-21, insurance/surrender stay absent? (§4.9)
6. Hold'em standard ante paytable adopt? (§4.10)
7. Heads-up: house-banked showdown (A) vs PvP keeper-dealt (B) (§4.11).
8. Two-seat: solo two-hand (A) vs PvP seats vs dealer (B); split allowed? (§4.12)
9. Locks/pilgrimage funding source vault vs wallet; early exit yes/no (§6.1–6.2).
10. Faith economics: rates/scroll price/pot subsidy; repeat-farm cap (§6.2).
11. Lottery round cadence; tithe curve confirm (§6.3).
12. Buyback meaning; dead = true burn? (§6.4). Pay-desk reject penalty/fee (§6.5).
13. Competition parameters (§6.6). Pause + ownership transfer (§7).
14. Per-action wallet confirmations UX vs relayer/session signing (§5.4).

## 9. What is already correct — do not rebuild
Hash-chain commit/reveal FIFO + player seed + timeout-max for single-shot
games; reserved-bank invariant; loss-split accounting + dead batching;
token-correction window + config guardrails; vault deposit/withdraw;
7 single-shot game settlements (math port faithful — paytable fixes above are
policy changes, not port bugs); keeper rotation/health/encrypted chain store;
preview labelling in app; owner-only House page with public site.

---

## 10. v5 addendum (2026-12-18) — RTP retune + frontend alignment

v5 = v4 (sessions, locks, pilgrimage + faith, staker-pot
distribution, tithe, holy lottery, hash chain, vault/bank, loss
split) with the RTP retune in `RTP-v5-spec.md`: every bet/table
prices at 94.5–95.5% RTP (gross return per total wagered), asserted
by `contract/scripts/rtp-v5.mjs` and `contract/tests/rtp-v5.test.mjs`.
Contract: code hash
`A83A1BE8CC3B264B076D7C67F2DCB8ECF5D451EE7BD5EF977D1D0564F7E2A142`,
sandbox tests 61/61. Predicted testnet house (owner=keeper
0QCV3K0pACeXF2KtrPRxVJ21ZHG2-zrCHWr51WpFdOZI7jK3):
`0QAQJAMFGdyNHjrHrvwrw5uRae9IrOR3gdnYn8duTeHFiKhQ` — not yet
deployed. Env change for the app deploy:
`VITE_HOUSE_ADDRESS=0QAQJAMFGdyNHjrHrvwrw5uRae9IrOR3gdnYn8duTeHFiKhQ`.
The v5 code BOC/hash is embedded in `app/src/lib/deploy-house.ts`
via `node app/scripts/embed-house.mjs`, and the frontend's
predicted-address derivation was checked to equal the address above
for that owner. v4 predicted house
0QCWoF5pHxSAxqIK0ciqD7IK1YJU1ZFicMq853RIJt_OgbIc is superseded
before deploy, like v3 before it.

Interface truth (contract + `contract/wrappers/opcodes.ts`), and the
frontend alignment to it:

- Hi-lo streak is StartSession **game 6** (not 12); Play game 6 is
  the single blind call. Actions Higher=10, Lower=11, Cashout=6.
  On-chain `cardsA` holds only the current card.
- `sessionOf` appends `mineCount:uint8` (stack 21),
  `hiloMultScaled:uint128` (22, M x1e18), `hiloHits:uint8` (23)
  after `lastReveal` (20). The frontend parses all three and prices
  a live streak (hits, cash-out, next-call multiplier, remaining-card
  odds from `dealtMask`) from the chain values, not a rebuilt card
  history.
- StartSession optional trailing `arg:uint16` is the mines count
  (3/5/10/15/20/24; 0/absent = 3); a nonzero arg on any other game
  reverts (error 109). The frontend always sends the trailing arg —
  the chosen count for mines, 0 for every other game.
- Roulette columns are choice 44/45/46 (pocket % 3 == 1/2/0, zero
  loses, 2.93x); slots are 20-stop weighted reels (STARx5 CHYx4
  BELLx4 GEMx3 BARx2 7x2, triples 4/6/8/10/15/60x, pair 1.5x); keno
  pays the partial-hit tiers capped at 10,000x. Frontend tables and
  encodings verified against the contract; no change needed.
- Mines pick: `draw = rand(beta, 0, 25 - safeCount)`, mine iff
  `draw < mineCount`; cash-out is the exact rational
  `floor(stake * 95 * C(25,safe) / (100 * C(25-m,safe)))`, capped
  1,000x, auto-cash on the last safe tile or at the cap. Reserve is
  1,000x except 24 mines at **23.75x** (its only step); the frontend
  reserve pre-check and bank-cover copy now use 23.75x for 24 mines.
- Abandoned close (`CloseAbandoned`, after the 3600s player
  deadline): mines pays its accrued cash-out; a hi-lo streak pays
  its cash-out only with >=1 hit (0 hits forfeits); other games
  forfeit the wager (loss split). Frontend copy/labels match.
- Impossible hi-lo call (higher than a king, lower than an ace, or
  every winning card already seen): the contract does not revert —
  the draw can only match (push-continue) or miss (stake lost). The
  frontend disables a call with no winning cards left, in preview
  and live.
- Keeper interface unchanged: one FIFO pending queue, kinds
  0 single / 1 session / 2 lottery, `Reveal {queryId, reveal}` for
  the oldest entry, one link each. Hi-lo streak and mines steps are
  kind 1 like every other session step; `pendingOf` layout is
  unchanged. No keeper edits were needed (its comments still say
  "v4 / games 7-11"; behaviour is kind-agnostic).

### RTP: v4 vs JUI vs v5

From `RTP-v5-spec.md` (master table). Every v5 row is inside
94.5–95.5% on its stated method.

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
