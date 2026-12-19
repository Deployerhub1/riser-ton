# CovenantHouse on TON (Riser / Covenant Floor) — v5

Tolk port of the RISE `CovenantHouse.sol` house: players hold a vault balance
of the game token, stake from the vault against the house bank, and every
game is settled by verifiable randomness. On TON the game token is a Jetton
(TEP-74, placeholder until the real RISER jetton launches, like the EVM
version). **Randomness is a keeper hash chain** (Fortuna was removed in v3):
the keeper pre-commits a chain of secret links, each player mixes in their
own seed, and if the keeper fails to reveal in time the player is paid the
round's **max payout** automatically by anyone calling `TimeoutSettle`.

```
contracts/CovenantHouse.tolk   the contract (Tolk, compiled with @ton/tolk-js 1.5.0)
wrappers/opcodes.ts            shared opcode/encoding constants (frontend MUST match)
wrappers/chain.mjs             hash-chain + beta reference helpers (keeper/frontend)
wrappers/init.mjs              initial storage cell builder
scripts/compile.mjs            npm run compile -> build/CovenantHouse.compiled.json + code hash
scripts/deploy.mjs             print-only deploy helper (never sends, never touches keys)
tests/covenant-house.test.mjs  npm test — @ton/sandbox suite, mock keeper + mock jetton wallet
tests/covenant-house-v4.test.mjs  sessions, locks, faith, claims, lottery
tests/rtp-v5.test.mjs          v5 paytables vs spec export + exact RTP band
scripts/rtp-v5.mjs             RTP math/assertions; exports V5 paytables
```

**v5** is v4 (sessions, locks, pilgrimage + faith, staker-pot
distribution, tithe, holy lottery, hash chain, vault/bank, loss split)
with the **RTP retune** in `../RTP-v5-spec.md`: every bet/table prices
at **94.5–95.5% RTP** (gross return per total wagered), computed and
asserted by `scripts/rtp-v5.mjs` (`V5` export; `tests/rtp-v5.test.mjs`
checks the contract + wrapper tables against it). Headlines: v4
blackjack solo was player-edge (~100.2%) and now wins 1.88× per unit
wagered; slots move to 20-stop weighted reels (94.93%, 60× jackpot);
keno pays partial-hit tiers capped at 10,000× (reserve no longer
absurd); roulette gains column bets; mines takes a variable mine
count at a 0.95 exact-rational edge capped/reserved at 1,000×; hi-lo
gains the streak session (edge taken once, match push-continue, 20×
cap) alongside the single blind call. `wrappers/opcodes.ts` carries
the full interface spec (ops, actions, beta layouts, getter stack
orders, paytable constants) — frontend and keeper MUST match it.

## Hash-chain randomness

```
H(x) = hash(cell(x:uint256))                 TON cell representation hash
links link1..linkN satisfy H(link(i+1)) == link(i)
commitment = H(link1)                        committed before any round uses it
beta = hash(cell(reveal:uint256, playerSeed:uint256, player:address,
                 nonce:uint64, game:uint8, choice:uint16))
       — one cell, fields in exactly that order, no refs
```

The keeper generates a chain off-chain (`wrappers/chain.mjs` `buildChain`),
keeps the unrevealed links secret, and commits `{commitment, reveals: N}`.
Each `Play` carries a fresh random `playerSeed:uint256` from the player and
reserves one link. The keeper then reveals links **strictly in order, one
per entry, oldest pending entry first (FIFO across single rounds,
session steps and lottery draws)**: `Reveal {queryId, reveal}`
is keeper-only, `queryId` must be the oldest pending nonce, and the
contract checks `H(reveal) == commitment` before settling, then sets
`commitment = reveal`, `revealsLeft -= 1`. Neither side controls the
outcome alone: the keeper committed to the link before seeing the seed,
and the player cannot predict the link. `lastOf(player)` returns
`(beta, reveal, playerSeed, …)` so anyone can recompute beta (layout above)
and the multiplier (beta stream below). Replayed reveals fail because the
commitment has already advanced past them.

### Chain rules (exact)

- `CommitChain` is **owner-only** (the keeper prepares chains and exposes the prepared commitment; a stolen hot keeper key must not be able to author a chain it knows); `commitment != 0` and `reveals > 0`
  required (error 122 otherwise).
- If there is **no active chain with links left** (never committed, or
  exhausted) **and no round is pending**, the new chain becomes **active
  immediately**.
- Otherwise (active chain still has links) it is stored as the **next**
  chain — pre-commit rotation while play continues. If a next chain is
  already stored, the commit is rejected (error 123), never silently
  overwritten.
- The next chain **activates automatically** inside the `Reveal` that
  exhausts the current chain with no rounds left pending.
- Optional trailing `force:bool` bit on `CommitChain`: **owner-only, only
  when no round is pending**; replaces the active chain immediately
  (lost-secret recovery; a stored next chain is **dropped**, so a leaked/garbage next chain can never activate later). Without it, an
  active chain can never be swapped under pending rounds.
- `Play`, session starts/actions that need randomness, and
  `CloseLottery` require an active chain with
  **`revealsLeft > pendingCount`** — every pending entry owns a reserved
  link, so reveals can never run out mid-round (error 120 otherwise). Pre-commit the next chain well before
  `revealsLeft` approaches the pending count.
- Keeper starts as the **owner at deploy**; `SetKeeper` (owner-only)
  rotates it. The old keeper loses reveal rights immediately.

### Timeout = max payout

`Play` sets `deadline = now + 600 + 15 * pendingCount` seconds (queue grace:
entries behind a flood cannot timeout-claim while an honest keeper drains
the head; queue capped at 512, error 142). If the keeper has not revealed
by then, **anyone** can call `TimeoutSettle {queryId}` (the old v2
`Reclaim` opcode `0x52495306` is kept as an identical alias; the frontend
should use `TimeoutSettle` `0x5249530B`). The player is paid the round's
**max payout** to their vault from the reserved bank, **no loss split** is
applied (house fault), the attach excess is refunded, and the **chain link
is not consumed** — the next pending round reveals against the same
commitment. Deadlines increase with nonce, so a later round can only time
out after every earlier round's deadline has passed; settling a non-head
round is allowed and simply unlinks it, FIFO reveal order is preserved for
the rest. A late `Reveal` of the head round still works if nobody has
timed it out yet.

### TON attach and refunds

`Play` attaches **≥ 0.005 TON** (attach exactly 0.005). At settlement —
reveal or timeout — the house refunds **`attached − 0.002 TON`** (the
0.002 is a gas/storage allowance; minimum attach refunds 0.003) to the
player, capped so the house TON balance never drops below a **0.05 TON
reserve** (also accounting for a dead-burn message leaving in the same
transaction). The refund can shrink to zero if the house float is low; it
never blocks or reverts settlement. The keeper should attach ≥0.02 TON to
`Reveal` (poker showdowns need ~0.013 TON of gas; whoever calls
`TimeoutSettle` likewise ~0.01) to cover gas; any
excess stays in the house float. Outbound jetton messages attach 0.02 TON
(withdraw / owner bank / buyback) or 0.01 TON (dead burn), funded by the
caller's attach (Withdraw/OwnerWithdrawBank/OwnerWithdrawBuyback require
≥0.02 attached, FlushDead ≥0.01). State ops that create dict entries
(Lock/Pilgrimage/Unlock/Claim/Distribute/Tithe/LotteryEnter/
CloseAbandoned/TimeoutSettle/CleanupLottery) require ≥0.01 TON attached
(error 110) as a storage-rent buffer; compute gas is attach-funded either
way (too little attach out-of-gases before any state change).
`OwnerWithdrawTon` keeps ≥ 0.1 TON **plus `refundOwed()`** (attach
refunds owed to pending players) in the house. Outbound jetton transfers
use **rich bounce**: if the house jetton wallet rejects one, the bounce
carries the original amount/destination/kind and `onBouncedMessage`
recredits vault/bank/deadPending/buyback exactly. Jetton excesses
(0xd53276db) are accepted silently.

## Messages

| Opcode | Message | Who | Body |
|---|---|---|---|
| `0x52495301` | SetToken | owner; correctable until wallet set | `{token:address}` jetton master — rejects owner/keeper/house (118); correctable while `houseJettonWallet` unset and bank/nonce/reserved are 0; locked forever once the wallet is set |
| `0x52495302` | SetHouseJettonWallet | owner, once, after SetToken | `{wallet:address}` house's jetton wallet (read `get_wallet_address(house)` from the master off-chain first) — rejects owner/keeper/house/token (118); setting it locks the token |
| `0x52495303` | SetDeadWallet | owner | `{dead:address}` burn destination; rejects owner/keeper/house/token/house jetton wallet (118); destination locks once dead amount accrues/burns (first set always allowed) |
| `0x7362d09c` | JettonTransferNotification | house jetton wallet only | TEP-74 `{queryId, amount, sender, forwardPayload}` — see tags below |
| `0x52495304` | Withdraw | player, ≥0.02 TON | `{amount:coins}` vault → jettons to sender; bounce recredits vault |
| `0x52495305` | Play | player, ≥0.005 TON attached | `{game:uint8, choice:uint16, stake:coins, picks:uint64, playerSeed:uint256}` |
| `0x52495306` | Reclaim | anyone, after deadline | **deprecated alias of TimeoutSettle** `{queryId:uint64}` |
| `0x52495307` | OwnerWithdrawBank | owner, ≥0.02 TON | `{amount:coins}` bank jettons → owner; amount ≤ bank − reserved; bounce recredits bank |
| `0x52495308` | OwnerWithdrawTon | owner | `{amount:coins}` house TON → owner; ≥0.1 TON + refundOwed stays |
| `0x52495309` | CommitChain | owner only | `{commitment:uint256, reveals:uint32, force?:bool}` — see chain rules |
| `0x5249530A` | Reveal | keeper only | `{queryId:uint64, reveal:uint256}` oldest pending only (FIFO) |
| `0x5249530B` | TimeoutSettle | anyone, after deadline, ≥0.01 TON | `{queryId:uint64}` pays max payout, link not consumed |
| `0x5249530C` | SetKeeper | owner | `{keeper:address}` rejects house/token/house jetton wallet |
| `0x5249530D` | FlushDead | owner, ≥0.01 TON | `{}` send accrued `deadPending` to the dead wallet now; bounce restores deadPending |
| `0x5249530E` | StartSession | player, ≥0.005 TON | `{game:uint8, stake:coins, playerSeed:uint256, arg?:uint16}` games 6 (hi-lo streak), 7..11; `arg` = mines mine count 3/5/10/15/20/24 (absent/0 = 3), must be 0/absent otherwise; one active session per player, 512 active sessions max (145) |
| `0x5249530F` | SessionAction | player, ≥0.005 TON | `{action:uint8, arg:uint16, playerSeed:uint256}` fresh seed every action; reveal-needing actions respect the 512 queue cap (142) |
| `0x52495310` | CloseAbandoned | anyone, after 3600s player deadline, ≥0.01 TON | `{player:address}` mines / hi-lo streak (≥1 hit) pay accrued cash-out, others forfeit — zero-payout forfeit refused while paused/chainless/link-starved |
| `0x52495311` | Lock | player, ≥0.01 TON | `{amount:coins, days:uint16}` from vault, ≥1 RISER, days 7/30/90, ≤64 locks/owner (146) |
| `0x52495312` | Pilgrimage | player, ≥0.01 TON | `{amount:coins, days:uint16}` from vault, ≥1,000,000 RISER |
| `0x52495313` | Unlock | lock owner, after maturity, ≥0.01 TON | `{lockId:uint64}` principal → vault; early unlock always reverts |
| `0x52495314` | ClaimStakerRewards | staker, ≥0.01 TON | `{}` claimable → vault |
| `0x52495315` | DistributeStakerPot | anyone, ≥0.01 TON | `{}` fold undistributed staker share into the accumulator |
| `0x52495316` | Tithe | player, ≥0.01 TON | `{paidScrolls:uint64}` ≥5, from vault at 0.01 RISER/scroll |
| `0x52495317` | LotteryEnter | player, ≥0.01 TON | `{scrolls:uint64, mode:uint8}` 0 pay, 1 burn, 2 faith, 3 tithe scrolls; each enter is its own entry (cap 1000 entries/round) |
| `0x52495318` | CloseLottery | owner only, ≥0.005 TON | `{}` queues the draw reveal (keeper knows the draw link, so it must not choose the close moment) |
| `0x52495319` | SetPaused | owner | `{paused:bool}` blocks new entries; reveals/timeouts drain |
| `0x5249531A` | OwnerWithdrawBuyback | owner, ≥0.02 TON | `{amount:coins}` buyback pot → owner jettons, amount ≤ buybackBalance; bounce recredits pot |
| `0x5249531B` | CleanupLottery | anyone, ≥0.01 TON | `{fromId:uint64, count:uint16≤128}` delete old-round lottery entries (storage rent) |
| `0xd53276db` | JettonExcesses | house jetton wallet | leftover TON return; accepted silently |
| `0x0f8a7ea5` | JettonTransfer (outbound) | house → house jetton wallet | withdraw payout / dead-wallet burn |

Deposit / fund-bank is a normal jetton transfer to the house address whose
forward payload starts with a 32-bit tag (accepted as raw remaining bits,
TEP-74 Either-inline, or Either-ref):

- `0x52495344` ("RISD") — deposit: `vault[sender] += amount`
- `0x52495346` ("RISF") — fund bank: `bank += amount`, **owner sender only**;
  a non-owner using this tag is credited to their vault instead
- `0x52495354` ("RIST") — tithe deposit: whole scrolls (0.01 RISER each)
  fund the lottery pot and credit tithe scrolls (bulk bonus at ≥5 paid);
  any sub-scroll remainder is credited to the sender's vault
- missing/unknown tag — treated as a deposit, so funds never vanish

Withdraw deducts the vault and sends a TEP-74 transfer from the house jetton
wallet (`responseDestination` = house, forward amount 1 nanoton to trigger
the recipient notification, 0.02 TON attached from the house balance).

## Games (single-shot, Play)

Stake range 1..500,000 tokens (raw units, 9 decimals assumed; keno max
10,000). Paytables are the v5 spec tables (94.5–95.5% RTP each);
`payout = stake * multX100 / 100` (floor), credited to the vault.
Max multiplier = reserve multiple = keeper-timeout liability.

| game | name | choice encoding | pays (gross) | max |
|---|---|---|---|---|
| 0 | dice | 0 under 7, 1 over 7, 2 exact 7, exact sum s (2..12) ⇒ `1+s` (3..13) | 2.28× / 2.28× / 5.70× / `34.2/ways` (3420/ways x100, integer) | 34.20× |
| 1 | roulette | straight n ⇒ n (0..36), 37 red, 38 black, 39 even, 40 odd, 41/42/43 dozens, **44/45/46 columns** (44: 1,4,…,34; 45: 2,5,…,35; 46: 3,6,…,36) | 35× / 1.95× / 2.93× dozen+column (zero loses outside) | 35× |
| 2 | slots | 0 | 20-stop weighted strip/reel, symbols `[STAR,CHY,BELL,GEM,BAR,SEVEN]` weights `[5,4,4,3,2,2]`, triples 4/6/8/10/15/60×, any exact pair 1.5× | 60× |
| 3 | plinko | 0 low, 1 medium, 2 high (8 steps) | low `[5.37,2.02,1.06,.96,.48,.96,1.06,2.02,5.37]`, med `[20.17,3.36,1.68,.34,.25,.34,1.68,3.36,20.17]`, high `[27.81,3.84,1.44,.29,.19,.29,1.44,3.84,27.81]` | 27.81× |
| 4 | keno | choice = pick count 1..10, `picks` mask bit n for n in 1..40 | **partial-hit tiers** (table below), top capped 10,000×; no absolute payout cap, bank-cover check protects the house | 10,000× |
| 5 | baccarat | 0 Player, 1 Banker, 2 Tie | 1.91× / 1.86× / 10.10×; tie returns Player/Banker stake | 10.10× |
| 6 | hilo (Play) | 0 Higher, 1 Lower | **one blind call**: hit 1.9×, rank match 1× push. Streak game = StartSession game 6 (below) | 1.90× |

Keno partial-hit tiers (gross ×; below the lowest tier pays 0;
reserve = top tier; RTP 94.82–95.19% per pick):

| picks | tiers (hits: ×) | max |
|---|---|---|
| 1 | 1: 3.80 | 3.8× |
| 2 | 1: 0.30, 2: 14.50 | 14.5× |
| 3 | 2: 2.15, 3: 54 | 54× |
| 4 | 2: 1.30, 3: 7.85, 4: 157 | 157× |
| 5 | 3: 4.85, 4: 43.50, 5: 388 | 388× |
| 6 | 3: 2.15, 4: 8.60, 5: 215, 6: 862 | 862× |
| 7 | 3: 1.65, 4: 5.50, 5: 44, 6: 385, 7: 2,750 | 2,750× |
| 8 | 4: 4.95, 5: 24.80, 6: 149, 7: 1,487, 8: 4,958 | 4,958× |
| 9 | 5: 20, 6: 100, 7: 599, 8: 3,992, 9: 10,000 | 10,000× |
| 10 | 5: 10.10, 6: 50.50, 7: 253, 8: 1,263, 9: 10,000, 10: 10,000 | 10,000× |

Effective keno max stake =
`min(10,000, (bank − reserved) / (maxMult − 1))` tokens — e.g. at
1,000,000 available bank a 9/10-pick caps at 100 tokens. The UI should
show that per-pick max instead of refusing at play time.

At `Play` the stake moves vault → bank (escrow) and the bank must cover the
sum of max payouts of **all** pending games (`reserved`), so concurrent
games can never promise more than the bank holds; otherwise the play is
rejected. `queryId = ++nonce`, deadline `now + 600 + 15 * pendingCount`,
and the pending record
stores player, stake, game/choice/picks, `playerSeed`, attached TON,
maxPayout, deadline and the reserved link's index in the active chain
(informational — a timeout ahead shifts later rounds onto earlier links;
FIFO order is what binds).

### Beta stream (reproduce any settlement off-chain)

```
rand(counter, n) = (hash(cell(beta:uint256, counter:uint32)) >> 192) % n
```
`hash` is the TON cell representation hash; counter starts at 0 and
increments on **every** draw attempt, including rejection retries.
Draw order: dice 2×n=6 (+1 each); roulette 1×n=37; slots 3×n=20
(stop → symbol: 0–4 STAR, 5–8 CHY, 9–12 BELL, 13–15 GEM, 16–17 BAR,
18–19 SEVEN); plinko 8×n=2 (1 = right, bucket = rights); keno
rejection n=40 until 10 unique numbers (`value+1`); baccarat rejection
n=52, deal P,B,P,B then third cards per standard rules; hilo single
2 distinct n=52. Card index: `rank = card % 13` (0=A..12=K),
`suit = card / 13`. `lastOf(player)` returns beta, reveal and playerSeed
so anyone can recompute beta and the multiplier.

## Economics (v5 RTP retune)

Target 94.5–95.5% RTP per bet/table, RTP = E[gross return] /
E[total wagered] (extra wagers count: blackjack double/split, Casino
Hold'em call, both two-seat seats). Full math, methods (exact
enumeration where feasible, seeded Monte Carlo for blackjack /
heads-up / Casino Hold'em) and per-game notes are in
`../RTP-v5-spec.md`; `node scripts/rtp-v5.mjs` recomputes and asserts
every row (~28 s), and `tests/rtp-v5.test.mjs` asserts the contract +
wrapper paytables equal the spec `V5` export and every exact RTP is in
band. Reserve multiple = max payout multiple = keeper-timeout
liability, so caps (keno 10,000×, mines 1,000×, hi-lo streak 20×,
slots 60×) bound timeout exposure. Notable v4 → v5 fixes: blackjack
solo was player-edge (~100.20%) at win 2×/natural 2.5× — now win
**1.88× per unit wagered** (doubled win 3.76× initial stake), natural
kept at 2.5×, reserve still 5× (split naturals); two-seat win
**1.93×**/seat; Casino Hold'em ante win **1.96×** (no-qualify 3.96×,
qualify+win 5.96×, push 3×, royal 105× per ante; tuned per total
wagered, ≈ −12.75% per ante); heads-up win **1.90×** (5% rake), tie 1×.

## Interactive sessions (games 6–11)

`StartSession {game, stake, playerSeed, arg?}` (attach ≥0.005 TON)
escrows the stake vault → bank and reserves the session's **max
payout** in `reserved` (bank must cover `reserved` across single
rounds + sessions). **One active session per player (global)** — a
second start reverts (error 125). Each reveal-needing step queues
**one entry in the same FIFO pending queue** as `Play` rounds (kind 1)
and carries a **fresh `playerSeed`** from the player, so the keeper
reveals session steps exactly like single rounds (FIFO, no keeper
change needed for hi-lo/mines):

```
session beta = hash(cell(reveal:uint256, playerSeed:uint256,
                         player:address, sessionId:uint64, step:uint32,
                         game:uint8, action:uint8, arg:uint16))
```

Only that step's cards/tiles derive from that beta — future cards are
never derivable from an earlier reveal, and dealer/opponent hole cards
are not dealt until a step after which no player decision remains.
Cards are drawn **without replacement** from the session `dealtMask`:
`k = rand(beta, counter, 52 − dealtCount)`, take the k-th undealt card,
counter increments per card. Attach excess (attach − 0.002) is refunded
when each step resolves. Keeper: attach ≥0.02 TON to `Reveal` (poker
showdown evaluation needs ~0.013 TON of gas; excess stays in the float).

Actions (`SessionAction {action, arg, playerSeed}`): 1 hit, 2 stand,
3 double, 4 split, 5 mines pick (`arg` = tile 0..24), 6 cashout
(mines ≥1 safe / hi-lo streak ≥1 hit), 7 fold, 8 call, 9 check
(heads-up continue, same as call), **10 hi-lo higher, 11 hi-lo lower**
(`arg` ignored, send 0).

| game | name | stake | escrow / reserve | rules (v5 economics) |
|---|---|---|---|---|
| 6 | hi-lo streak | 1..500,000 | stake / 20× | Deal shows first card (`cardsA`). Higher/lower draws one card without replacement: hit multiplies M by `(remaining−matchCards)/winningCards` (counted before the draw), rank match consumes the card with M/hits unchanged (push-continue), miss loses stake. M₀ = 0.95 (edge once, 95.00% RTP at any cash-out ≤ cap); cashout after ≥1 hit; reaching/crossing 20× auto-cashes at exactly 20×. `sessionOf` appends `hiloMultScaled` (M×1e18, uint128) + `hiloHits` |
| 7 | mines | 1..500,000 | stake / 1,000× (23.75× at 24 mines) | 25 tiles, **mine count from StartSession trailing `arg`: 3/5/10/15/20/24** (absent/0 = 3; other games must send 0/absent, error 109). Pick is a mine with probability m/(25−safe). Cash-out = `floor(stake·95·C(25,safe)/(100·C(25−m,safe)))` raw units (0.95 edge, 95.00% any cash-out), capped 1,000×; last safe tile or reaching the cap auto-cashes. Starts awaiting player (no deal reveal). `sessionOf` appends `mineCount` |
| 8 | blackjack | 1..500,000 | stake / 5× | Deal P,P,dealer-up. Natural 2.5× (incl. split two-card 21), **win 1.88× per unit wagered** (doubled win 3.76× initial stake), push returns wager, dealer stands all 17s, double hard 9/10/11 only (escrows 2nd stake), split a pair (escrows 2nd stake; split aces one card each then dealer) |
| 9 | Casino Hold'em | ante 1..5,000 | ante / 105× ante | Hole + flop, fold loses ante, call escrows 2× ante then turn/river/dealer hole. Dealer qualifies with pair of 4s+ (or two-pair+): no-qualify pays **3.96×** ante total, win **5.96×**, royal 105×, push 3×, lose 0 |
| 10 | heads-up Hold'em | 20..50,000 | stake / 1.90× | Player is host vs house seat. Hole, then call/check reveals flop, turn, river+seat hole. Fold loses stake; showdown win **1.90×** (5% rake), push 1× |
| 11 | two-seat blackjack | 1..500,000 per seat | 2× stake / 5× per seat-stake | Both seats are the player's, hit/stand per seat A then B (no double/split), **win 1.93× per seat wager**, naturals 2.5×, each seat settled vs dealer |

Timeouts, both sides:

- **Keeper no-reveal (deadline):** anyone `TimeoutSettle`s the queued step;
  the player is paid the session's **reserved max payout** (hi-lo 20×,
  mines 1,000×/23.75×, blackjack/two-seat 5×, hold'em 105× ante,
  heads-up 1.90×), no loss split, attach refunded, chain link **not
  consumed** (same house-fault rule as single rounds).
- **Player abandonment (3600s action deadline):** anyone may
  `CloseAbandoned {player}`; **mines and hi-lo streak (≥1 hit) pay
  their accrued cash-out value**, every other game **forfeits the
  wagered amount** (loss split applies). The player may still act
  after the deadline until someone closes.

Session state is readable via `sessionOf(player)` (packed hands: count
in bits 0..3, card i in 6 bits at `4+6i`; rank `card%13`, suit
`card/13`; flags bit0 doubled, bit1 split, bit2 active hand B, bit3
hold'em called; **v5 appends `mineCount`, `hiloMultScaled`,
`hiloHits`** after `lastReveal`). Note the one deliberate difference
from the preview: the dealer hole card is drawn only when the player
stands/doubles/busts (the stated table rule), so a dealer natural is
not known — and does not stop play — before then.

## Locks, pilgrimage, faith, staker claims

`Lock {amount, days}` / `Pilgrimage {amount, days}` move principal
vault → locked (`lockedTotal`); `Unlock {lockId}` returns it to the
vault **at/after maturity only** (early unlock always reverts, error
131). Terms 7/30/90 days; stake locks weigh **1 / 1.5 / 2**
(`weightX100` 100/150/200). Multiple locks per player form a linked
list: `locksOf(player)` → `(count, headId, tailId, totalLocked)`, walk
`lockOf(id).next`.

Pilgrimage requires **≥1,000,000 RISER locked** (principal returned at
maturity — the original locks, it does not burn) and credits **faith at
start**: `floor(amount × rate / 1,000,000 RISER)`, rate **20/60/150**
for 7/30/90 days. Faith is a spendable on-chain balance (`faithOf`),
spent into the holy lottery (1 faith = 1 scroll, pot unchanged); it is
not clawed back when the pilgrimage principal is claimed. There is no
separate faith payout — faith's use is lottery entry, as in the original.

Staker distribution: the 10% loss share feeds a `rewardPerWeight`
accumulator (scale 1e18) over `totalWeighted` (Σ amount×weight of
active stake locks) when locks are active; share accrued with no
stakers sits in `stakerUndistributed` until anyone calls
`DistributeStakerPot`. `claimableOf(player)` is exact;
`ClaimStakerRewards` moves it to the vault and zeroes it (double-claim
reverts, error 134). Locking/unlocking settles accrued rewards first,
so weight changes never steal or lose past share.

## Chapel: tithe + holy lottery

One **scroll = 0.01 RISER**. `Tithe {paidScrolls ≥ 5}` pays from the
vault into the lottery pot and credits tithe scrolls with the original
bulk bonus: `received = floor(paid×1.2) + floor(paid×(min(paid,500)−5)/495)`
(5→6, scaling to 500→1100, ratio capped at 2.2×). Scroll balance
(`scrollsOf`) persists across rounds until entered; tithe scrolls are
not refundable (the pot is funded immediately — a deliberate solvency
deviation from the original "closing refunds unused scrolls" line).
A jetton transfer with the **"RIST"** tag tithes directly from wallet.

`LotteryEnter {scrolls, mode}`: mode 0 pay vault → pot, 1 burn
vault → `deadPending` (destroyed on flush, still counts), 2 spend
faith, 3 spend tithe scrolls. Each enter is its own entry carrying a
prefix total (`cumScrolls`); entries do **not** merge (cap 1000 entries
per round; `lotteryEntryOf` still reports the player's round total).
`CloseLottery` (owner only, attach
≥0.005) queues a draw reveal in the FIFO queue; entries then revert
(error 137). Draw:

```
beta = hash(cell(reveal:uint256, round:uint64, totalScrolls:uint64))
winning scroll = rand(beta, 0, totalScrolls), binary-searched over
entry prefix totals (linear scan measured 711k gas at 1000 entries)
prize = 90% of pot → winner vault; 10% carries into the next round
```

If the keeper misses the draw deadline, `TimeoutSettle` **reopens**
the round (entries and pot intact, link not consumed) instead of
inventing a prize. `lotteryData()` / `lotteryEntry(id)` /
`lotteryEntryOf(player)` expose round state (stack orders in
`wrappers/opcodes.ts`).

## Accounting

All amounts are raw jetton units. Identity over jettons actually sitting in
the house jetton wallet:

```
walletBalance == sum(vault[*]) + bank + stakerPot + buybackBalance
                 + deadPending + lockedTotal + lotteryPot
```

Pending stakes and session wagers are escrowed inside `bank`; `reserved`
(≤ bank) is the sum of pending single-round max payouts **plus** every
active session's reserved max payout. On reveal settlement `payout` moves bank → vault.
On a net loss (`payout < stake`, including partial payouts like plinko
0.5×) the net loss splits: **70% stays in bank, 15% dead cut, 10%
`stakerPot`, 5% `buybackBalance`** — floor rounding, remainder stays in
bank. The dead cut **accrues in `deadPending`** and is transferred to the
dead wallet (counted in `burned` only then) in batches once it reaches
**10,000 RISER** (`10_000_000_000_000` raw units), or immediately on owner
`FlushDead`; if no dead wallet is set the 15% stays in bank. Wins, pushes
and timeouts have no split. Timeout pays maxPayout bank → vault.

## Getters

`owner`, `keeper`, `chainCommitment`, `revealsLeft`, `nextChainSet`,
`chainData` → `(active, commitment, revealsLeft, totalReveals, nextSet,
nextCommitment, nextReveals, pendingCount, headNonce)`,
`token`/`houseJettonWallet`/`deadWallet` (each `(bool, address?)`, null
until set), `bank`, `burned`, `deadPending`, `nonce`, `stakerPot`,
`buybackBalance`, `reserved`, `pendingCount`, `vaultOf(addr)`,
`pendingOf(queryId)` → `(found, player?, stake, game, choice, deadline,
playerSeed, attached, maxPayout, linkIndex, kind, sessionId, action, arg)`
(v4 appends kind/sessionId/action/arg; kind 0 single, 1 session step,
2 lottery draw),
`lastOf(addr)` → `(found, queryId, beta, reveal, playerSeed, game, choice,
stake, payout, multX100, timedOut)` (beta/reveal are 0 and `timedOut` true
after a timeout; `multX100` is then the effective `maxPayout*100/stake`),
and combined `houseData` with this exact stack order:

```
 0 owner:address            12 buybackBalance:coins
 1 keeper:address           13 reserved:coins
 2 tokenSet:bool            14 deadPending:coins
 3 token:address?           15 chainActive:bool
 4 walletSet:bool           16 chainCommitment:uint256
 5 houseJettonWallet:addr?  17 revealsLeft:uint32
 6 deadSet:bool             18 nextChainSet:bool
 7 deadWallet:address?      19 nextCommitment:uint256 (0 if unset)
 8 bank:coins               20 nextReveals:uint32
 9 burned:coins             21 pendingCount:uint32
10 nonce:uint64             22 headNonce:uint64 (0 if none pending)
11 stakerPot:coins
v4 appended fields (0..22 unchanged):
23 sessionCount:uint32       27 lotteryPot:coins
24 lockedTotal:coins         28 lotteryRound:uint64
25 totalWeighted:coins       29 lotteryState:uint8 (0 open, 1 draw queued)
26 stakerUndistributed:coins 30 lotteryTotalScrolls:uint64
```

Session/lock/chapel getters: `sessionOf(addr)` (v5 appends
`mineCount`, `hiloMultScaled`, `hiloHits`), `activeSessionCount()`, `locksOf(addr)`,
`lockOf(id)`, `faithOf(addr)`, `scrollsOf(addr)`, `claimableOf(addr)`,
`stakeOf(addr)`, `lockedTotal()`, `totalWeighted()`, `rewardPerWeight()`,
`stakerUndistributed()`, `lotteryData()`, `lotteryEntry(id)`,
`lotteryEntryOf(addr)` — exact stack orders in `wrappers/opcodes.ts`.
`lastOf` also records session settlements (game 6 hi-lo streak /
7..11, choice = final action, stake = total wagered, queryId 0 for
fold/cashout/abandon).

## Deploy (owner wallet required; nothing here sends transactions)

```bash
npm install
npm run compile
OWNER_ADDRESS=UQ... NETWORK=testnet node scripts/deploy.mjs   # prints address + StateInit
# optional: KEEPER_ADDRESS=UQ... (default keeper = owner)
```

1. From the owner wallet, send ≥ 0.5 TON to the printed house address with
   the StateInit attached (Blueprint/Tonkeeper flow). Empty body is fine.
2. Verify `owner()` and `keeper()` getters.
3. `SetToken` with the RISER jetton master. A mistake can still be
   corrected until step 4; after that the token is locked forever.
4. Read `get_wallet_address(house)` from the master, `SetHouseJettonWallet`
   with it (once).
5. `SetDeadWallet`, fund the bank (jetton transfer with "RISF" tag), keep a
   TON float in the house for outbound messages and refunds.
6. Keeper prepares the first chain; owner commits it (`CommitChain`, see
   `wrappers/chain.mjs`); play stays rejected (error 120) until a chain is
   active. Pre-commit the next chain before the active one runs low, and
   reveal every entry promptly (attach ≥0.02 TON) — a missed deadline
   pays max payout (sessions included).

current code hash (v5 RTP retune + Dec 19, 2026 randomness-security
patches: queue-grace deadlines, queue cap, keeper cannot play/enter,
owner-only lottery close + chain commit, chain-length cap, owner pause,
force-rotate drops queued next; init data gained a `paused` bit in the
Chain cell — owner = keeper initially)
`000DCC0D8252F4B10C65BB5F40066342AB0F1C150F768FF845C101FB53A3331A`;
predicted house address changes with this code/init — recompute with `scripts/deploy.mjs` / the site deploy desk before deploying (live previous-code testnet house `0QAQJAMFGdyNHjrHrvwrw5uRae9IrOR3gdnYn8duTeHFiKhQ`).
Superseded builds — do not deploy: v4 hash
`C5A3A944FE786B06A6CD22ECA51115168DA12EE469DE7B6A8DA50AFD19324D08`,
predicted house `0QCWoF5pHxSAxqIK0ciqD7IK1YJU1ZFicMq853RIJt_OgbIc`
(paytables off-band: blackjack solo player-edge, slots 85%, keno
reserve up to 796,800,000×); keno-payout-cap build hash
`95D89DF0D66D3AAAC91EB3C97A3C057174D96FF8478D185CFACC8E73A8BAAA85`,
predicted house `0QBEME47yWyoqBVX223BWzM18xT0tJRyRZlJYsytumv51L2y`;
pre-economics-fix build hash
`9D81E6BEAC91ADFCB43AFDEA4A39F625BAEBEBB1534D7D27B14B4587600555D1`,
predicted house `0QCbD1j3yk-TGiEEAr3rqr9VlCbw3K_8xqiKNuXVoO8CNkYh`.
The app embeds the code BOC in `app/src/lib/deploy-house.ts`
(`HOUSE_CODE_BOC` / `HOUSE_CODE_HASH`) — re-embed `codeBoc64` from
`build/CovenantHouse.compiled.json` (init-data layout unchanged from
v4, `wrappers/init.mjs`) before deploying from the app. Frontend must
also adopt the v5 encodings in `wrappers/opcodes.ts` (roulette columns
44–46, slots rand(20) symbols, keno partial tiers, mines StartSession
arg, hi-lo streak session/actions, sessionOf appended fields, all
paytables/reserves) — the v4 frontend copy/math does not match v5.

## Known limits — read before mainnet value

- **No audit yet.** This contract custodies player vault funds; get an
  independent audit and a testnet soak with the real jetton and the real
  keeper before mainnet value.
- **Keeper trust and liveness.** The keeper cannot change an outcome after
  committing (the link is bound by the commitment and mixed with the
  player's seed), but it knows every future link: anyone who learns the
  chain secret can grind a player seed and win future rounds from a fresh
  wallet (keeper wallet itself is barred from playing, error 143), and it
  must reveal by each entry's deadline or the house pays max payout.
  Full audit: ../RANDOMNESS-SECURITY.md.
  While a chain is active, plays keep being accepted even if the keeper
  is down; each times out at max payout, and because timeouts do **not**
  consume links, the freed slot lets the next play in against the same
  link — a dead keeper with a live chain means repeated max payouts
  until the bank can no longer cover `reserved`. Owner `SetPaused`
  (0x52495319) stops new entries immediately (pending still drains) —
  use it first on any leak/keeper-death suspicion. Monitor the keeper,
  owner-commit the next chain early (keeper flags it under 500 reveals),
  and if secrets are lost/leaked: pause, settle/time out every pending
  round, then owner `CommitChain` with `force` (drops any queued next),
  unpause.
- **Jetton-transfer bounces auto-recredit** (rich bounce carries amount/
  destination/kind; only bounces from the house jetton wallet honoured).
  Keep a healthy TON float anyway: a bounce still costs fees and delays
  the payout. Old-round lottery entries rent against house TON until
  someone runs `CleanupLottery`; per-player records (vault/last/faith/
  scrolls/stake/lock-head) persist by design, bounded by min attaches.
- **Competition and pay desk are NOT on-chain.** Pay desk needs a written
  brief, work submission and a poster decision (off-chain content and
  adjudication); competition needs an all-player P&L leaderboard, and
  players are not enumerable on-chain. The frontend must label both as
  off-chain/preview until a separate design lands — do not present them
  as settled by this contract. Tithe + holy lottery ARE on-chain.
- Token decimals are assumed 9 and stake limits are raw-unit constants;
  changing the jetton after `SetHouseJettonWallet` is impossible by design
  (redeploy). Before that, the owner can correct a wrong token.
- **v1/v2 testnet houses abandoned**: v1
  (`0QAGsPhBOciTuMhnejMXPmOF1LMwZpt6JtjE4bkJE84lncUA`) locked a mistaken
  owner-address token forever; v2 (Fortuna, code hash
  `6F4290025753D18540D462814F403806E8D832C1BD7B1EE8EBD508521339F7DD`,
  predicted house `0QDEPXQOWVXQcpMKCN8IDArpMDYoCkpTpWsXXRgiT6n2yUVk` for the
  same owner) is superseded by hash-chain randomness (v3/v4 never deployed; v5 is the deploy candidate). The old house
  holds ~0.6 testnet TON; recovering it is likely not worth it.
- `buybackBalance` exits via `OwnerWithdrawBuyback` (owner-run buy/burn
  off-contract; previously the pot had no exit and locked forever). `stakerPot` is distributed on-chain (see
  Locks/staking below); accumulator rounding can leave a few raw units
  of dust in `stakerPot` permanently.
