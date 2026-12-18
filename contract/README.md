# CovenantHouse on TON (Riser / Covenant Floor)

Tolk port of the RISE `CovenantHouse.sol` house: players hold a vault balance
of the game token, stake from the vault against the house bank, and every
game is settled by verifiable randomness. On TON the game token is a Jetton
(TEP-74, placeholder until the real RISER jetton launches, like the EVM
version) and randomness comes from **Fortuna**, TON's threshold-BLS
VRF. The Fortuna address is pinned at deploy; there is no `SetFortuna`.

```
contracts/CovenantHouse.tolk   the contract (Tolk, compiled with @ton/tolk-js 1.5.0)
wrappers/opcodes.ts            shared opcode/encoding constants (frontend MUST match)
wrappers/init.mjs              initial storage cell builder
scripts/compile.mjs            npm run compile -> build/CovenantHouse.compiled.json + code hash
scripts/deploy.mjs             print-only deploy helper (never sends, never touches keys)
tests/covenant-house.test.mjs  npm test — @ton/sandbox suite, mock Fortuna + mock jetton wallet
```

## Fortuna

| Network | Fortuna address |
|---|---|
| mainnet | `UQAao6PxnFWUAPfPRPbWwe6ZZxMPrBhEhp4ISmwP1rIp8OLc` |
| testnet | `0QAHAhzkfTlT0xW4jL2tCkaOJRBPaWvASmdv8oVNsOHnkeYT` |

Wire types are byte-identical to Fortuna's consumer template:
`RequestRandomness` opcode `0x30` `{queryId:uint64, seed:uint256, callbackGas:coins}`
house → Fortuna, `VrfCallback` opcode `0x50` `{queryId:uint64, beta:uint256}`
Fortuna → house. The callback sender must equal the pinned Fortuna address;
spoofed callbacks and unknown `queryId`s are **ignored silently** (Fortuna
sends the callback `bounce:false`, so the handler is revert-proof by design).
A request that never settles can be reclaimed by the player after 1 hour.

Fees: a request's attached value must cover Fortuna's base request fee +
submitter reward + callbackGas + forward reserve + slack (~0.22 TON at
Fortuna defaults, ~0.25 TON with slack). `Play` therefore requires ≥ 0.3 TON
attached, keeps 0.05 TON in the house for gas/storage, forwards the rest
(0.25 TON at the minimum) to Fortuna, and asks for `callbackGas = 0.05 TON`.
Attach more than 0.3 TON and the excess goes to Fortuna, so attach exactly
0.3 TON unless Fortuna's fee surface changes.

## Messages

| Opcode | Message | Who | Body |
|---|---|---|---|
| `0x52495301` | SetToken | owner; correctable until wallet set | `{token:address}` jetton master — rejects owner/house/Fortuna (error 118); owner may correct it while `houseJettonWallet` is unset and bank/nonce/reserved are 0; locked forever once the wallet is set |
| `0x52495302` | SetHouseJettonWallet | owner, once, after SetToken | `{wallet:address}` house's jetton wallet (read `get_wallet_address(house)` from the master off-chain first) — rejects owner/house/token/Fortuna (error 118); setting it locks the token |
| `0x52495303` | SetDeadWallet | owner | `{dead:address}` burn destination for the 15% loss cut |
| `0x7362d09c` | JettonTransferNotification | house jetton wallet only | TEP-74 `{queryId, amount, sender, forwardPayload}` — see tags below |
| `0x52495304` | Withdraw | player | `{amount:coins}` vault → jettons to sender |
| `0x52495305` | Play | player, ≥0.3 TON attached | `{game:uint8, choice:uint16, stake:coins, picks:uint64}` |
| `0x52495306` | Reclaim | player, after deadline | `{queryId:uint64}` refund a stuck stake |
| `0x52495307` | OwnerWithdrawBank | owner | `{amount:coins}` bank jettons → owner; amount must be ≤ bank − reserved, so pending payouts are never touched |
| `0x52495308` | OwnerWithdrawTon | owner | `{amount:coins}` house TON → owner; at least 0.1 TON always stays in the house for gas/storage/VRF callbacks |
| `0x0f8a7ea5` | JettonTransfer (outbound) | house → house jetton wallet | withdraw payout / dead-wallet burn |
| `0x30` / `0x50` | RequestRandomness / VrfCallback | house ↔ Fortuna | see above |

Deposit / fund-bank is a normal jetton transfer to the house address whose
forward payload starts with a 32-bit tag (accepted as raw remaining bits,
TEP-74 Either-inline, or Either-ref):

- `0x52495344` ("RISD") — deposit: `vault[sender] += amount`
- `0x52495346` ("RISF") — fund bank: `bank += amount`, **owner sender only**;
  a non-owner using this tag is credited to their vault instead
- missing/unknown tag — treated as a deposit, so funds never vanish

Withdraw deducts the vault and sends a TEP-74 transfer from the house jetton
wallet (`responseDestination` = house, forward amount 1 nanoton to trigger
the recipient notification, 0.1 TON attached from the house balance).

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
rejected. `queryId = ++nonce`, `seed = hash(cell(player, queryId, now))`,
deadline `now + 3600`.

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
`suit = card / 13`. `lastOf(player)` returns the settled beta so anyone can
recompute the multiplier.

## Accounting

All amounts are raw jetton units. Identity over jettons actually sitting in
the house jetton wallet:

```
walletBalance == sum(vault[*]) + bank + stakerPot + buybackBalance
```

Pending stakes are escrowed inside `bank`; `reserved` (≤ bank) is the sum
of pending max payouts. On settlement `payout` moves bank → vault. On a net
loss (`payout < stake`, including partial payouts like plinko 0.5×) the net
loss splits: **70% stays in bank, 15% to the dead wallet** (sent as a jetton
transfer and counted in `burned`; stays in bank if no dead wallet is set),
**10% `stakerPot`, 5% `buybackBalance`** — the pots are accounting claims on
the house wallet, moved out of `bank` so `bank` is only the house float.
Floor rounding; remainder stays in bank. Wins and pushes have no split.

Getters: `owner`, `fortuna`, `token`/`houseJettonWallet`/`deadWallet`
(each `(bool, address?)`, null until set), `bank`, `burned`, `nonce`,
`stakerPot`, `buybackBalance`, `reserved`, `vaultOf(addr)`,
`pendingOf(queryId) -> (bool, player?, stake, game, choice, deadline)`,
`lastOf(addr) -> (bool, queryId, beta, game, choice, stake, payout, multX100)`,
and combined `houseData`.

## Deploy (owner wallet required; nothing here sends transactions)

```bash
npm install
npm run compile
OWNER_ADDRESS=UQ... NETWORK=testnet node scripts/deploy.mjs   # prints address + StateInit
```

1. From the owner wallet, send ≥ 0.5 TON to the printed house address with
   the StateInit attached (Blueprint/Tonkeeper flow). Empty body is fine.
2. Verify `owner()` and `fortuna()` getters.
3. `SetToken` with the RISER jetton master. A mistake can still be
   corrected until step 4; after that the token is locked forever.
4. Read `get_wallet_address(house)` from the master, `SetHouseJettonWallet`
   with it (once).
5. `SetDeadWallet`, fund the bank (jetton transfer with "RISF" tag), keep a
   TON float in the house for outbound jetton-transfer messages, open play.

## Known limits — read before mainnet value

- **No audit yet.** This contract custodies player vault funds; get an
  independent audit and a testnet soak with the real jetton + real Fortuna
  before mainnet value.
- **Jetton-transfer bounces are not auto-recredited.** If a withdraw/burn
  transfer bounces (e.g. house TON float too low), the vault/burned
  accounting has already moved; keep a healthy TON float and reconcile
  manually if a bounce ever occurs.
- **Interactive tables are not on-chain yet**: blackjack, mines, casino
  hold'em, heads-up and two-seat need multi-step/interactive randomness and
  are intentionally rejected (`game > 6`). Only the 7 single-draw games
  above settle on-chain.
- **Fortuna operator liveness**: if operators never fulfill, the game sits
  pending until the player reclaims after 1 hour (stake refunded; the VRF
  fee is not). Fortuna has no slashing at launch — fulfillment is
  incentive-driven.
- Token decimals are assumed 9 and stake limits are raw-unit constants;
  changing the jetton after `SetHouseJettonWallet` is impossible by design
  (redeploy). Before that, the owner can correct a wrong token (v2).
- **v1 testnet house abandoned** (`0QAGsPhBOciTuMhnejMXPmOF1LMwZpt6JtjE4bkJE84lncUA`,
  code hash `038BA5AC…F915B7B`): the owner wallet address was set as the
  token and v1 `SetToken` was once-only, so it can never take the real
  jetton. v2 code hash `6F4290025753D18540D462814F403806E8D832C1BD7B1EE8EBD508521339F7DD`;
  predicted v2 testnet house for owner `0QCV3K0pACeXF2KtrPRxVJ21ZHG2-zrCHWr51WpFdOZI7jK3`
  is `0QDEPXQOWVXQcpMKCN8IDArpMDYoCkpTpWsXXRgiT6n2yUVk`. The old house holds
  ~0.6 testnet TON; `OwnerWithdrawTon` exists on v1 too, but the site points
  at one house via `VITE_HOUSE_ADDRESS`, so recovering it means temporarily
  pointing the env back at the old house (or sending the opcode by hand) —
  testnet TON, likely not worth it.
- `stakerPot`/`buybackBalance` are accounting pots only — distribution/
  buyback execution is a separate, owner-run process.
