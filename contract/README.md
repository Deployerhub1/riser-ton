# CovenantHouse on TON (Riser / Covenant Floor) — v3

Tolk port of the RISE `CovenantHouse.sol` house: players hold a vault balance
of the game token, stake from the vault against the house bank, and every
game is settled by verifiable randomness. On TON the game token is a Jetton
(TEP-74, placeholder until the real RISER jetton launches, like the EVM
version). **v3 randomness is a keeper hash chain** (Fortuna was removed):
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
```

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
per round, oldest pending round first (FIFO)**: `Reveal {queryId, reveal}`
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
- `Play` requires an active chain with **`revealsLeft > pendingCount`** —
  every pending round owns a reserved link, so reveals can never run out
  mid-round (error 120 otherwise). Pre-commit the next chain well before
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
never blocks or reverts settlement. The keeper should attach ~0.01 TON to
`Reveal` (and whoever calls `TimeoutSettle` likewise) to cover gas; any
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
| `0x0f8a7ea5` | JettonTransfer (outbound) | house → house jetton wallet | withdraw payout / dead-wallet burn |

Deposit / fund-bank is a normal jetton transfer to the house address whose
forward payload starts with a 32-bit tag (accepted as raw remaining bits,
TEP-74 Either-inline, or Either-ref):

- `0x52495344` ("RISD") — deposit: `vault[sender] += amount`
- `0x52495346` ("RISF") — fund bank: `bank += amount`, **owner sender only**;
  a non-owner using this tag is credited to their vault instead
- missing/unknown tag — treated as a deposit, so funds never vanish

Withdraw deducts the vault and sends a TEP-74 transfer from the house jetton
wallet (`responseDestination` = house, forward amount 1 nanoton to trigger
the recipient notification, 0.02 TON attached from the house balance).

## Games

Stake range 1..500,000 tokens (raw units, 9 decimals assumed; keno max
10,000). Multipliers mirror `Riser-original/src/lib/play.ts` + `tables.ts`
exactly. `payout = stake * multX100 / 100` (floor), credited to the vault.

| game | name | choice encoding | pays |
|---|---|---|---|
| 0 | dice | 0 under 7, 1 over 7, 2 exact 7, exact sum s (2..12) ⇒ `1+s` (3..13) | 2.30× / 2.30× / 5.76× / `3456/ways` x100 |
| 1 | roulette | straight n ⇒ n (0..36), 37 red, 38 black, 39 even, 40 odd, 41/42/43 dozens | 36× / 2× / 3× (zero loses outside) |
| 2 | slots | 0 | triple 7 25×, BAR 10×, GEM/BELL 5×, other triple 2×, pair 1.5× |
| 3 | plinko | 0 low, 1 medium, 2 high (8 steps) | tables from play.ts |
| 4 | keno | choice = pick count 1..10, `picks` mask bit n for n in 1..40 | full card 80×, payout capped 10,000 tokens |
| 5 | baccarat | 0 Player, 1 Banker, 2 Tie | 2× / 2× / 9×; tie returns Player/Banker stake |
| 6 | hilo | 0 Higher, 1 Lower | hit 1.9×, rank match 1× push |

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
so anyone can recompute beta and the multiplier.

## Accounting

All amounts are raw jetton units. Identity over jettons actually sitting in
the house jetton wallet:

```
walletBalance == sum(vault[*]) + bank + stakerPot + buybackBalance + deadPending
```

Pending stakes are escrowed inside `bank`; `reserved` (≤ bank) is the sum
of pending max payouts. On reveal settlement `payout` moves bank → vault.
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
playerSeed, attached, maxPayout, linkIndex)`,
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
```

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
   reveal every round promptly — a missed 600s deadline pays max payout.

v3 code hash `1A7B749506D9F4B0B34F54815BA2D7B1F285B55F2EAEBDA4DD7F1E8C30B83C68`;
predicted v3 testnet house for owner = keeper
`0QCV3K0pACeXF2KtrPRxVJ21ZHG2-zrCHWr51WpFdOZI7jK3` is
`0QBaB49fcw_zwxRPfww9LqptT5HAH4yEYBicpFifOLHzPOwy`.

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
- **Interactive tables are not on-chain yet**: blackjack, mines, casino
  hold'em, heads-up and two-seat need multi-step/interactive randomness and
  are intentionally rejected (`game > 6`). Only the 7 single-draw games
  above settle on-chain.
- Token decimals are assumed 9 and stake limits are raw-unit constants;
  changing the jetton after `SetHouseJettonWallet` is impossible by design
  (redeploy). Before that, the owner can correct a wrong token.
- **v1/v2 testnet houses abandoned**: v1
  (`0QAGsPhBOciTuMhnejMXPmOF1LMwZpt6JtjE4bkJE84lncUA`) locked a mistaken
  owner-address token forever; v2 (Fortuna, code hash
  `6F4290025753D18540D462814F403806E8D832C1BD7B1EE8EBD508521339F7DD`,
  predicted house `0QDEPXQOWVXQcpMKCN8IDArpMDYoCkpTpWsXXRgiT6n2yUVk` for the
  same owner) is superseded by v3 hash-chain randomness. The old house
  holds ~0.6 testnet TON; recovering it is likely not worth it.
- `stakerPot`/`buybackBalance` are accounting pots only — distribution/
  buyback execution is a separate, owner-run process.
