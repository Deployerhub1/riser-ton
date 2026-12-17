# Riser on TON — Covenant Floor

The Covenant Floor casino, rebuilt for TON. Same twelve tables, same look,
same copy as the RISE original, with the chain words changed: TON is gas,
value is RISER, and RISER is a Jetton token with 9 decimals.

Randomness comes from Fortuna, the threshold-BLS VRF on TON:

- Mainnet: `UQAao6PxnFWUAPfPRPbWwe6ZZxMPrBhEhp4ISmwP1rIp8OLc`
- Testnet: `0QAHAhzkfTlT0xW4jL2tCkaOJRBPaWvASmdv8oVNsOHnkeYT`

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
  Fortuna address, the toncenter endpoint, the explorer, and the network
  the wallet is asked to sign on.
- `VITE_HOUSE_ADDRESS` — the deployed house contract address. Leave it
  empty until the house is deployed. While it is empty the site says the
  house is not deployed yet, shows no invented numbers, and every table is
  a preview round where no RISER moves.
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

Live on TON, once the house is deployed, the RISER token is set on it, a
wallet is connected, and the vault covers the stake:

- Dice, Roulette, Slots, Plinko, Keno, Baccarat, and Hi-Lo. Play sends the
  round to the house with 0.35 TON for the Fortuna VRF fee, the answer
  coming back, and a small reserve. The table waits for Fortuna, then shows
  the same result the house settled and the payout read back from the house.
- Deposit and fund-bank send RISER as a jetton transfer from the player's
  own jetton wallet to the house, carrying 0.15 TON with 0.05 TON forwarded.
- Withdraw, reclaim, and the owner settings on the House page: set token,
  set house jetton wallet, set dead wallet, fund the bank.

Preview or on this device, and labelled that way on the table:

- Any of the seven TON tables while the house, token, wallet, or vault
  balance is missing. The round plays out locally and no RISER moves.
- Blackjack, Mines, Casino Hold'em, Heads-up Hold'em, and Two-seat
  Blackjack. These settle on this device for now.
- Locks, pilgrimage, and faith on the Wallet and Chapel pages. These are
  kept on this device, keyed to the connected TON address, exactly as in
  the original.

If a live round is still waiting for Fortuna long after it was sent, the
Wallet page can reclaim it by its round number. If Fortuna never answered,
the stake returns to the vault.

## House messages

Opcodes shared with the house contract, defined in `src/lib/chain.ts`:

- SetToken `0x52495301` — token address
- SetHouseJettonWallet `0x52495302` — wallet address
- SetDeadWallet `0x52495303` — dead address
- Withdraw `0x52495304` — amount in coins
- Play `0x52495305` — game uint8, choice uint16, stake in coins, picks uint64
- Reclaim `0x52495306` — round number uint64

A deposit is a standard jetton transfer (`0x0f8a7ea5`) to the player's own
jetton wallet, addressed to the house, with a forward payload cell holding
`0x52495344` for a vault deposit or `0x52495346` to fund the bank.

Game ids: dice 0, roulette 1, slots 2, plinko 3, keno 4, baccarat 5,
hilo 6. Choice encoding and the seeded draw order that reproduces a
settled round from the Fortuna beta are written out in `src/lib/chain.ts`
and `src/lib/play.ts`.
