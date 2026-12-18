# CovenantHouse on TON (Riser / Covenant Floor) — v4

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
tests/covenant-house-v4.test.mjs  v4 suite: sessions, locks, faith, claims, lottery
```

**v4** (single deploy; v3 was never deployed) puts everything that was
preview/localStorage theatre on-chain: interactive sessions (mines,
blackjack, Casino Hold'em, heads-up Hold'em, two-seat blackjack), stake
locks, pilgrimage + faith, staker-pot distribution, tithe and the holy
lottery. The 7 single-shot tables, hash chain, vault/bank, loss split,
token guardrails and 0.005 TON attach/refund rules are unchanged from v3.
`wrappers/opcodes.ts` carries the full v4 interface spec (ops, actions,
beta layouts, getter stack orders) — frontend and keeper MUST match it.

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

- `CommitChain` is owner-or-keeper; `commitment != 0` and `reveals > 0`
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
  (lost-secret recovery; a stored next chain is kept). Without it, an
  active chain can never be swapped under pending rounds.
- `Play`, session starts/actions that need randomness, and
  `CloseLottery` require an active chain with
  **`revealsLeft > pendingCount`** — every pending entry owns a reserved
  link, so reveals can never run out mid-round (error 120 otherwise). Pre-commit the next chain well before
  `revealsLeft` approaches the pending count.
- Keeper starts as the **owner at deploy**; `SetKeeper` (owner-only)
  rotates it. The old keeper loses reveal rights immediately.

### Timeout = max payout

`Play` sets `deadline = now + 600` seconds. If the keeper has not revealed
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
(withdraw / owner bank) or 0.01 TON (dead burn). `OwnerWithdrawTon` still
keeps ≥ 0.1 TON in the house.

## Messages

| Opcode | Message | Who | Body |
|---|---|---|---|
| `0x52495301` | SetToken | owner; correctable until wallet set | `{token:address}` jetton master — rejects owner/keeper/house (118); correctable while `houseJettonWallet` unset and bank/nonce/reserved are 0; locked forever once the wallet is set |
| `0x52495302` | SetHouseJettonWallet | owner, once, after SetToken | `{wallet:address}` house's jetton wallet (read `get_wallet_address(house)` from the master off-chain first) — rejects owner/keeper/house/token (118); setting it locks the token |
| `0x52495303` | SetDeadWallet | owner | `{dead:address}` burn destination for the 15% loss cut (rejects the house itself) |
| `0x7362d09c` | JettonTransferNotification | house jetton wallet only | TEP-74 `{queryId, amount, sender, forwardPayload}` — see tags below |
| `0x52495304` | Withdraw | player | `{amount:coins}` vault → jettons to sender (0.02 TON jetton msg) |
| `0x52495305` | Play | player, ≥0.005 TON attached | `{game:uint8, choice:uint16, stake:coins, picks:uint64, playerSeed:uint256}` |
| `0x52495306` | Reclaim | anyone, after deadline | **deprecated alias of TimeoutSettle** `{queryId:uint64}` |
| `0x52495307` | OwnerWithdrawBank | owner | `{amount:coins}` bank jettons → owner; amount ≤ bank − reserved |
| `0x52495308` | OwnerWithdrawTon | owner | `{amount:coins}` house TON → owner; ≥0.1 TON stays |
| `0x52495309` | CommitChain | owner or keeper | `{commitment:uint256, reveals:uint32, force?:bool}` — see chain rules |
| `0x5249530A` | Reveal | keeper only | `{queryId:uint64, reveal:uint256}` oldest pending only (FIFO) |
| `0x5249530B` | TimeoutSettle | anyone, after deadline | `{queryId:uint64}` pays max payout, link not consumed |
| `0x5249530C` | SetKeeper | owner | `{keeper:address}` rejects house/token/house jetton wallet |
| `0x5249530D` | FlushDead | owner | `{}` send accrued `deadPending` to the dead wallet now |
| `0x5249530E` | StartSession | player, ≥0.005 TON | `{game:uint8, stake:coins, playerSeed:uint256}` games 7..11, one active session per player |
| `0x5249530F` | SessionAction | player, ≥0.005 TON | `{action:uint8, arg:uint16, playerSeed:uint256}` fresh seed every action |
| `0x52495310` | CloseAbandoned | anyone, after 3600s player deadline | `{player:address}` mines pays cash-out, others forfeit |
| `0x52495311` | Lock | player | `{amount:coins, days:uint16}` from vault, days 7/30/90 |
| `0x52495312` | Pilgrimage | player | `{amount:coins, days:uint16}` from vault, ≥1,000,000 RISER |
| `0x52495313` | Unlock | lock owner, after maturity | `{lockId:uint64}` principal → vault; early unlock always reverts |
| `0x52495314` | ClaimStakerRewards | staker | `{}` claimable → vault |
| `0x52495315` | DistributeStakerPot | anyone | `{}` fold undistributed staker share into the accumulator |
| `0x52495316` | Tithe | player | `{paidScrolls:uint64}` ≥5, from vault at 0.01 RISER/scroll |
| `0x52495317` | LotteryEnter | player | `{scrolls:uint64, mode:uint8}` 0 pay, 1 burn, 2 faith, 3 tithe scrolls |
| `0x52495318` | CloseLottery | owner or keeper, ≥0.005 TON | `{}` queues the draw reveal |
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

## Games

Stake range 1..500,000 tokens (raw units, 9 decimals assumed; keno max
10,000). Multipliers mirror `Riser-original/src/lib/play.ts` + `tables.ts`
**except** the three paytables the v4 audit found bank-draining — keno,
baccarat banker and mines — which are fixed as documented under
"Economics" below. `payout = stake * multX100 / 100` (floor), credited
to the vault.

| game | name | choice encoding | pays |
|---|---|---|---|
| 0 | dice | 0 under 7, 1 over 7, 2 exact 7, exact sum s (2..12) ⇒ `1+s` (3..13) | 2.30× / 2.30× / 5.76× / `3456/ways` x100 |
| 1 | roulette | straight n ⇒ n (0..36), 37 red, 38 black, 39 even, 40 odd, 41/42/43 dozens | 36× / 2× / 3× (zero loses outside) |
| 2 | slots | 0 | triple 7 25×, BAR 10×, GEM/BELL 5×, other triple 2×, pair 1.5× |
| 3 | plinko | 0 low, 1 medium, 2 high (8 steps) | tables from play.ts |
| 4 | keno | choice = pick count 1..10, `picks` mask bit n for n in 1..40 | **full card only** (partial hits pay 0) at the per-pick multiplier in Economics; **no payout cap** — payout = reserved = stake × mult exactly (stake cap 10,000 stays) |
| 5 | baccarat | 0 Player, 1 Banker, 2 Tie | 2× / **1.95×** / 9×; tie returns Player/Banker stake |
| 6 | hilo | 0 Higher, 1 Lower | **one blind call** (first card not shown before the call; no streak/cash-out in the contract — frontend copy must match): hit 1.9×, rank match 1× push |

At `Play` the stake moves vault → bank (escrow) and the bank must cover the
sum of max payouts of **all** pending games (`reserved`), so concurrent
games can never promise more than the bank holds; otherwise the play is
rejected. `queryId = ++nonce`, deadline `now + 600`, and the pending record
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
Draw order: dice 2×n=6 (+1 each); roulette 1×n=37; slots 3×n=6
(reels `[7,BAR,GEM,BELL,CHY,STAR]`); plinko 8×n=2 (1 = right, bucket =
rights); keno rejection n=40 until 10 unique numbers (`value+1`);
baccarat rejection n=52, deal P,B,P,B then third cards per standard rules;
hilo 2 distinct n=52. Card index: `rank = card % 13` (0=A..12=K),
`suit = card / 13`. `lastOf(player)` returns beta, reveal and playerSeed
so anyone can recompute beta and the multiplier. (`lastOf` `multX100` is
`uint64` — the keno 10-pick multiplier does not fit `uint32`.)

## Economics (paytable fixes from the v4 audit)

The original paytables drained the bank in three places; all three are
fixed in this build. RTP = expected gross return per unit staked.

### Keno — per-pick full-card multiplier (was flat 80×)

Pick n numbers (1..10) of 40, 10 drawn. **Only a full card pays; partial
hits pay 0** (unchanged rule — there is no partial-hit paytable).
P(full | n) = C(40−n, 10−n) / C(40, 10). Stake cap stays 10,000 tokens;
there is **no payout cap**: `payout = reserved = stake × mult` exactly
for the chosen pick count, and a keeper timeout pays that same max.
The house is protected by the bank-cover check at `Play`
(`bank + stake >= reserved + maxPay`) — a play whose full max payout
the bank cannot cover is rejected, so high pick counts simply need a
proportionally large bank (a 10-pick 1-token play reserves
796,800,000 tokens; a 1-pick max-stake play reserves 38,000).

| picks | multX100 | mult | P(full card) | RTP |
|---|---|---|---|---|
| 1 | 380 | 3.8× | 1/4 = 25% | **95.00%** |
| 2 | 1,600 | 16× | 3/52 ≈ 5.7692% | **92.31%** |
| 3 | 7,800 | 78× | 3/247 ≈ 1.2146% | **94.74%** |
| 4 | 40,000 | 400× | 21/9,139 ≈ 0.2298% | **91.91%** |
| 5 | 245,400 | 2,454× | 7/18,278 ≈ 0.03830% | **93.98%** |
| 6 | 1,718,000 | 17,180× | 1/18,278 ≈ 0.005471% | **93.99%** |
| 7 | 14,600,000 | 146,000× | 1/155,363 | **93.97%** |
| 8 | 160,600,000 | 1,606,000× | 1/1,708,993 | **93.97%** |
| 9 | 2,570,000,000 | 25,700,000× | 1/27,343,888 | **93.99%** |
| 10 | 79,680,000,000 | 796,800,000× | 1/847,660,528 | **94.00%** |

(The previous build's 10,000-token payout cap bound even a 1-pick
max-stake win — 38,000 nominal paid 10,000 — and destroyed picks ≥ 6
RTP, since it bound already at the 1-token minimum stake; its 5-pick
2,000× also returned only 76.59%. The original flat 80× returned 2000%
at 1 pick and 461.5% at 2 picks.)

### Baccarat — banker pays 1.95× (was 2×)

Player 2×, **Banker 1.95×** (standard 5% commission), Tie 9×;
Player/Banker bets push on a tie. Exact single-deck probabilities
(enumerated): P(Player) ≈ 44.676%, P(Banker) ≈ 45.962%, P(Tie) ≈ 9.362%.
RTP: Player **98.71%**, Banker **98.99%** (was 101.29% at 2× — a drain),
Tie **84.25%**. Reserved max: 200 / 195 / 900 ×100 by choice.

### Mines — 0.97 edge (was exactly fair, 100% RTP)

Cash-out multiplier after `safe` safe picks:

```
multX100(safe) = round-half-up(97 × Π_{i<safe} (25−i)/(22−i))
```

i.e. the fair-odds product × 0.97. RTP at any cash-out point is ~97%
(96.80%..97.15% after ×100 rounding; e.g. 1 safe = 1.10×, 3 safe =
1.45×, 10 safe = 4.90×). Clearing all 22 safe tiles auto-cashes at
exactly **2231×** (multX100 223100, was 2300×), and the session reserve
is **2231× stake** — the bank must cover that before a mines session
starts, so large mines stakes need a proportionally large bank.

### Hi-lo — contract unchanged, copy must match

The contract game is **one blind call**: two distinct cards are drawn,
the player calls Higher/Lower without seeing the first card, hit pays
1.9×, rank match pushes. There is no streak ladder and no cash-out in
the contract (RTP 95.29%). Frontend copy claiming "multiplies by 1.9,
capped at 20×, cash out or lose" describes a game that does not exist
on-chain and must be corrected frontend-side.

## Interactive sessions (v4, games 7–11)

`StartSession {game, stake, playerSeed}` (attach ≥0.005 TON) escrows the
stake vault → bank and reserves the session's **max payout** in
`reserved` (bank must cover `reserved` across single rounds + sessions).
**One active session per player (global)** — a second start reverts
(error 125). Each reveal-needing step queues **one entry in the same
FIFO pending queue** as `Play` rounds (kind 1) and carries a **fresh
`playerSeed`** from the player:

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
3 double, 4 split, 5 mines pick (`arg` = tile 0..24), 6 mines cashout,
7 fold, 8 call, 9 check (heads-up continue, same as call).

| game | name | stake | escrow / reserve | rules (original economics) |
|---|---|---|---|---|
| 7 | mines | 1..500,000 | stake / 2231× | 25 tiles, 3 mines. Pick is a mine with probability 3/(25−safe). Cash-out ×100 = round-half-up(97·Π (25−i)/(22−i)) (fair odds × 0.97 edge); 22 safe auto-cashes 2231×. Starts awaiting player (no deal reveal) |
| 8 | blackjack | 1..500,000 | stake / 5× | Deal P,P,dealer-up. Natural 2.5× (incl. split two-card 21, as original), win 2× wager, push wager, dealer stands all 17s, double hard 9/10/11 only (escrows 2nd stake), split a pair (escrows 2nd stake; split aces one card each then dealer) |
| 9 | Casino Hold'em | ante 1..5,000 | ante / 105× ante | Hole + flop, fold loses ante, call escrows 2× ante then turn/river/dealer hole. Dealer qualifies with pair of 4s+ (or two-pair+): no-qualify pays 4× ante total, win 6×, royal 105×, push 3×, lose 0 |
| 10 | heads-up Hold'em | 20..50,000 | stake / 1.96× | Player is host vs house seat. Hole, then call/check reveals flop, turn, river+seat hole. Fold loses stake; showdown win 1.96× (2% rake), push 1× |
| 11 | two-seat blackjack | 1..500,000 per seat | 2× stake / 5× | Both seats are the player's, hit/stand per seat A then B (no double/split — original seats auto-played), each settled vs dealer at stake, naturals 2.5× |

Timeouts, both sides:

- **Keeper no-reveal (600s):** anyone `TimeoutSettle`s the queued step;
  the player is paid the session's **reserved max payout**, no loss
  split, attach refunded, chain link **not consumed** (same house-fault
  rule as single rounds).
- **Player abandonment (3600s action deadline):** anyone may
  `CloseAbandoned {player}`; **mines pays its accrued cash-out value**,
  every other game **forfeits the wagered amount** (loss split applies).
  The player may still act after the deadline until someone closes.

Session state is readable via `sessionOf(player)` (packed hands: count
in bits 0..3, card i in 6 bits at `4+6i`; rank `card%13`, suit
`card/13`; flags bit0 doubled, bit1 split, bit2 active hand B, bit3
hold'em called). Note the one deliberate difference from the preview:
the dealer hole card is drawn only when the player stands/doubles/
busts (the stated table rule), so a dealer natural is not known — and
does not stop play — before then.

## Locks, pilgrimage, faith, staker claims (v4)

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

## Chapel: tithe + holy lottery (v4)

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
faith, 3 spend tithe scrolls. Entries merge per player per round
(cap 1000 distinct entrants). `CloseLottery` (owner/keeper, attach
≥0.005) queues a draw reveal in the FIFO queue; entries then revert
(error 137). Draw:

```
beta = hash(cell(reveal:uint256, round:uint64, totalScrolls:uint64))
winning scroll = rand(beta, 0, totalScrolls), walked over entries in order
prize = 90% of pot → winner vault; 10% carries into the next round
```

If the keeper misses the 600s draw deadline, `TimeoutSettle` **reopens**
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

v4 getters: `sessionOf(addr)`, `activeSessionCount()`, `locksOf(addr)`,
`lockOf(id)`, `faithOf(addr)`, `scrollsOf(addr)`, `claimableOf(addr)`,
`stakeOf(addr)`, `lockedTotal()`, `totalWeighted()`, `rewardPerWeight()`,
`stakerUndistributed()`, `lotteryData()`, `lotteryEntry(id)`,
`lotteryEntryOf(addr)` — exact stack orders in `wrappers/opcodes.ts`.
`lastOf` also records session settlements (game 7..11, choice = final
action, stake = total wagered, queryId 0 for fold/cashout/abandon).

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
6. Keeper commits the first chain (`CommitChain`, see
   `wrappers/chain.mjs`); play stays rejected (error 120) until a chain is
   active. Pre-commit the next chain before the active one runs low, and
   reveal every entry promptly (attach ≥0.02 TON) — a missed 600s
   deadline pays max payout (sessions included).

v4 code hash (with the Economics paytable fixes and the keno
payout-cap removal)
`C5A3A944FE786B06A6CD22ECA51115168DA12EE469DE7B6A8DA50AFD19324D08`;
predicted v4 testnet house for owner = keeper
`0QCV3K0pACeXF2KtrPRxVJ21ZHG2-zrCHWr51WpFdOZI7jK3` is
`0QCWoF5pHxSAxqIK0ciqD7IK1YJU1ZFicMq853RIJt_OgbIc`
(bounceable `kQCWoF5pHxSAxqIK0ciqD7IK1YJU1ZFicMq853RIJt_Oge_Z`).
Superseded builds — do not deploy: keno-payout-cap build hash
`95D89DF0D66D3AAAC91EB3C97A3C057174D96FF8478D185CFACC8E73A8BAAA85`,
predicted house `0QBEME47yWyoqBVX223BWzM18xT0tJRyRZlJYsytumv51L2y`
(10,000-token payout cap destroyed picks ≥ 6 RTP; 5-pick only 76.59%);
pre-economics-fix build hash
`9D81E6BEAC91ADFCB43AFDEA4A39F625BAEBEBB1534D7D27B14B4587600555D1`,
predicted house `0QCbD1j3yk-TGiEEAr3rqr9VlCbw3K_8xqiKNuXVoO8CNkYh`
(keno/baccarat/mines drain the bank).
The app embeds the code BOC in `app/src/lib/deploy-house.ts`
(`HOUSE_CODE_BOC` / `HOUSE_CODE_HASH`) — re-embed `codeBoc64` from
`build/CovenantHouse.compiled.json` and update `houseInitData` there to
the v4 layout in `wrappers/init.mjs` before deploying from the app.

## Known limits — read before mainnet value

- **No audit yet.** This contract custodies player vault funds; get an
  independent audit and a testnet soak with the real jetton and the real
  keeper before mainnet value.
- **Keeper trust and liveness.** The keeper cannot change an outcome after
  committing (the link is bound by the commitment and mixed with the
  player's seed), but it must keep unrevealed links secret — anyone who
  learns the next link early can compute beta once a `playerSeed` is
  public — and it must reveal within 600s or the house pays max payout.
  While a chain is active, plays keep being accepted even if the keeper
  is down; each times out at max payout, and because timeouts do **not**
  consume links, the freed slot lets the next play in against the same
  link — a dead keeper with a live chain means repeated max payouts
  until the bank can no longer cover `reserved`. There is no play pause.
  Monitor the keeper, rotate chains early (pre-commit), and if secrets
  are lost: settle/time out every pending round, then owner
  `CommitChain` with `force` in the gap before new plays land (or
  `SetKeeper` to a keeper holding a fresh chain and force-commit it).
- **Jetton-transfer bounces are not auto-recredited.** If a withdraw/burn
  transfer bounces (e.g. house TON float too low), the vault/burned
  accounting has already moved; keep a healthy TON float and reconcile
  manually if a bounce ever occurs.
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
  same owner) is superseded by hash-chain randomness (v3, never deployed; v4 is the deploy candidate). The old house
  holds ~0.6 testnet TON; recovering it is likely not worth it.
- `buybackBalance` is an accounting pot only — buyback execution is a
  separate, owner-run process. `stakerPot` is distributed on-chain (see
  Locks/staking below); accumulator rounding can leave a few raw units
  of dust in `stakerPot` permanently.
