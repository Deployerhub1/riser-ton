# Riser on TON — Covenant Floor

The Covenant Floor casino, rebuilt for TON. Same twelve tables, same look,
same copy as the RISE original, with the chain words changed: TON is gas,
value is RISER, and RISER is a Jetton token with 9 decimals.

Randomness is a keeper hash chain: the house commits to a chain of
secrets up front, each round mixes in a fresh seed from the player's
browser, and the keeper reveals the next secret to settle. If the
house does not reveal within 10 minutes, anyone can settle the round
at its maximum payout. Every settled round can be checked in the
browser on the table.

## Run

```
npm install
npm run dev
```

Build and typecheck:

```
npm run build
npm run typecheck
```

`npm run build` typechecks first, then builds the static site into `dist/`.
`vercel.json` rewrites every route to `index.html`, so `/`, `/chapel`,
`/wallet`, `/house`, and `/table/<id>` all work when served statically.

## Settings

Copy `.env.example` to `.env.local` for local runs, or set the same values
in Vercel:

- `VITE_TON_NETWORK` — `mainnet` (the default) or `testnet`. This picks the
  toncenter endpoint, the explorer, and the network
  the wallet is asked to sign on.
- `VITE_HOUSE_ADDRESS` — the deployed house contract address. Leave it
  empty until the house is deployed. While it is empty the site says the
  house is not deployed yet, shows no invented numbers, and every table is
  a preview round where no RISER moves.
- `VITE_RISER_TOKEN_ADDRESS` — pin for the real RISER jetton master.
  Set it at mainnet launch: deposits, bank funding and SetToken then
  refuse any other token, whatever a network reader reports. Leave
  empty on testnet (the rehearsal token is per-owner).
- `VITE_KEEPER_ADDRESS` — keeper bot wallet shown on the House desk.
  A testnet default is built in; set the mainnet keeper at launch, or
  the desk will show no keeper funding step on mainnet.
- `VITE_OWNER_ADDRESS` — the dev/owner wallet. When set, the House tab,
  header button, mobile bar item, and deploy panel show only to that
  wallet (and to the on-chain owner once deployed); everyone else sees a
  plain owner-only notice. Leave empty on a fresh install so deploy stays
  findable until the house is live.

## TON Connect manifest

Wallets read `public/tonconnect-manifest.json`. Before going live, make
sure its `url` matches the real deployed domain exactly, and set `iconUrl`
to the full address of the icon on that same domain, for example
`https://riser-ton.vercel.app/favicon.svg`. The site itself loads the
manifest from its own origin, so the file must be reachable at
`/tonconnect-manifest.json` on the deployed domain.

## What is live and what is preview

Live on TON (contract v4), once the house is deployed, the RISER token is
set on it, a wallet is connected, the fairness chain has a free reveal,
and the vault covers the stake:

- All twelve tables. Dice, Roulette, Slots, Plinko, Keno, Baccarat and
  Hi-Lo are single-shot rounds. Mines, Blackjack, Casino Hold'em,
  Heads-up Hold'em and Two-seat Blackjack are interactive sessions:
  StartSession escrows the stake, then every move (hit, pick, call,
  check, double, split, fold, cash out) is its own SessionAction wallet
  confirmation with a fresh player seed, 0.005 GRAM attached and the
  unused part returned. The board polls `sessionOf`, renders the packed
  cards/tiles, enables only the moves the contract allows, shows the
  10-minute reveal deadline (claim max payout) and the 1-hour move
  deadline (close abandoned), and checks each step's reveal/seed/beta.
- Covenant locks, pilgrimage and faith (Wallet): Lock/Pilgrimage move
  principal vault -> locked on TON, Unlock returns it at maturity,
  ClaimStakerRewards pays claimable rewards to the vault. Nothing is
  kept in localStorage as a source of truth any more; old preview locks
  never moved RISER and do not carry over.
- Tithe and the holy lottery (Chapel): Tithe prepays scrolls from the
  vault into the pot with the bulk bonus; LotteryEnter takes pay / burn
  / faith / tithe-scroll modes; owner or keeper closes the round and
  the draw pays 90% of the pot, 10% carries.
- Deposit, fund-bank, withdraw, timeout claim, and the owner settings
  on the House page.

Preview, and labelled that way on the table:

- Any table while the house, token, wallet, chain or vault balance is
  missing. The round plays out locally and no RISER moves.
- Pay desk and competition in the Chapel: off-chain, not yet built, and
  not settled by the house contract. No RISER moves there.

Paytables match the contract exactly (see `src/data/tables.ts`, the one
place multipliers are stated): keno full-card pays by pick count
(3.8x/16x/78x/400x/2,000x/... capped at 10,000 RISER), baccarat banker
1.95x, mines cash-out is fair odds x 0.97 (max 2,231x), hi-lo is one
blind call at 1.9x.

If the house does not reveal within 10 minutes of a live round or hand
step, the table and the Wallet page can claim it by its round number.
It pays the maximum payout into the vault.

## House messages

Opcodes shared with the house contract, defined in `src/lib/chain.ts`
(matching `contract/wrappers/opcodes.ts`):

- SetToken `0x52495301`, SetHouseJettonWallet `0x52495302`,
  SetDeadWallet `0x52495303`, Withdraw `0x52495304`
- Play `0x52495305` — game uint8, choice uint16, stake coins, picks
  uint64, playerSeed uint256; attach 0.005, excess returned
- CommitChain `0x52495309` (keeper service), TimeoutSettle
  `0x5249530B`, SetKeeper `0x5249530C`, FlushDead `0x5249530D`
- StartSession `0x5249530E` — game uint8 (7-11), stake coins,
  playerSeed uint256; SessionAction `0x5249530F` — action uint8,
  arg uint16, fresh playerSeed; CloseAbandoned `0x52495310` — player
- Lock `0x52495311` / Pilgrimage `0x52495312` — amount coins, days
  uint16; Unlock `0x52495313` — lockId; ClaimStakerRewards
  `0x52495314`; DistributeStakerPot `0x52495315`
- Tithe `0x52495316` — paidScrolls uint64; LotteryEnter `0x52495317`
  — scrolls uint64, mode uint8; CloseLottery `0x52495318`

Reads use `houseData` (fields 0-30), `sessionOf`, `locksOf`/`lockOf`,
`faithOf`, `scrollsOf`, `claimableOf`, `stakeOf`, `lotteryData`,
`lotteryEntryOf`, `pendingOf` and `lastOf`, toncenter first with TonAPI
fallback (`src/lib/reads.ts`, signed-hex stack parsing included).

The deploy panel embeds the compiled v4 code from
`contract/build/CovenantHouse.compiled.json`. After any contract
rebuild, re-embed with `node scripts/embed-house.mjs` (rewrites the
marked block in `src/lib/deploy-house.ts`); check `houseInitData`
against `contract/wrappers/init.mjs` if storage layout changes.

A deposit is a standard jetton transfer (`0x0f8a7ea5`) to the player's own
jetton wallet, addressed to the house, with a forward payload cell holding
`0x52495344` for a vault deposit or `0x52495346` to fund the bank.

Game ids: dice 0, roulette 1, slots 2, plinko 3, keno 4, baccarat 5,
hilo 6, mines 7, blackjack 8, holdem 9, heads-up 10, two-seat 11. Choice encoding and the seeded draw order that reproduces a
settled round from its beta are written out in `src/lib/chain.ts`,
`src/lib/play.ts`, and `src/lib/fairness.ts`.


## Mainnet launch checklist (frontend + ops)

There is no contract upgrade path: a new house is a new contract at a
new address, and vault/lock/session state does not migrate by itself.
Treat mainnet as a fresh deployment, in this order:

1. Deploy the audited house from the owner wallet on mainnet; verify
   the embedded code hash (`HOUSE_CODE_HASH`) matches the audited
   build before signing, and the predicted address matches after.
2. Vercel env (Production only, then redeploy — Vite env is baked in
   at build time): `VITE_TON_NETWORK=mainnet`, `VITE_HOUSE_ADDRESS`,
   `VITE_OWNER_ADDRESS`, `VITE_RISER_TOKEN_ADDRESS` (the launchpad
   jetton master, copied from the launchpad/explorer, never from a
   chat message), `VITE_KEEPER_ADDRESS` (mainnet keeper bot wallet).
   All `VITE_*` values are public in the bundle — never put a secret
   in one.
3. Update `public/tonconnect-manifest.json` `url`/`iconUrl` to the
   exact production domain, and confirm `/tonconnect-manifest.json`
   serves JSON (not the SPA fallback) on that domain.
4. Set token, then house jetton wallet (locks both forever), then
   dead wallet to a burn address nobody controls, then keeper to the
   dedicated low-balance bot wallet. Fund the keeper (~1 TON float)
   and wait for the fairness chain to commit before announcing.
5. Railway keeper: fresh mainnet mnemonic + chain key in Railway
   variables only (never reuse the testnet pair), volume mounted for
   the encrypted chain file, house address + network set to mainnet,
   toncenter API key set. Back up mnemonic + chain key offline
   separately; losing the chain key with rounds pending means those
   rounds pay maximum on timeout.
6. Smoke test with small amounts from a non-owner wallet: deposit,
   one single-shot round, one session step, withdraw, and check the
   verify panel — before funding the bank to full size.
7. Keep the testnet deployment on its own Vercel project/env so a
   testnet build can never overwrite production env, and vice versa.
