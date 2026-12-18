# Riser TON Keeper — hash-chain randomness

Settles pending Covenant Floor games by revealing links from a pre-committed
hash chain. **No Fortuna, no VRF oracle.** The keeper commits a chain
commitment to the house contract up front; every game is then settled by the
next link, which was fixed before the game was played. The keeper cannot
choose or bias an outcome — its only power is *withholding* a reveal
(liveness) — and withholding is expensive for the house: after 600s anyone
can `TimeoutSettle` a stuck round, paying the player the round's **max
payout** (link not consumed). Keep the keeper up.

## How it works

```
H(x) = hash(cell(x:uint256))                       ← TON cell hash, contract `chainHash`
x_N = random 32 bytes (secret terminal)
x_i = H(x_{i+1})                                    ← chain built backwards
CommitChain { commitment: x_0, reveals: N }         ← op 0x52495309
Reveal      { nonce, reveal: x_1 }                  ← op 0x5249530A, keeper-only
Reveal      { nonce, reveal: x_2 }  …               ← settles oldest pending FIFO
```

The contract checks `H(reveal) == currentCommitment`, settles the oldest
pending game with `reveal` as the randomness seed, then sets
`currentCommitment = reveal`. The hash definition lives in exactly one place,
[`src/chain.mjs`](src/chain.mjs) — if the contract's hash ever changes, change
`hashValue` there and nothing else.

The loop (every `KEEPER_POLL_MS`, default 3s):

1. **Sync** position from the on-chain `chainCommitment()` by finding it inside
   a stored chain — restart recovery never trusts local counters.
2. **Scan** pending games via `chainData()` (`pendingCount` + `headNonce`;
   falls back to `nonce()` + `pendingOf(q)` scanning).
3. **Chain supply**: when `revealsLeft < KEEPER_ROTATE_BELOW` (default 100),
   generate + persist (encrypted) the next chain and commit it — the contract
   queues it as the next chain and activates it automatically at exhaustion,
   so early commit is always safe. A chain is always persisted **before** its
   `CommitChain` is sent.
4. **Reveal** for the oldest pending game; the local index advances **only**
   after the on-chain commitment becomes the reveal that was sent. A reveal
   that times out or hits an already-settled/reclaimed game does not consume
   the link — the same link settles the next game.

Safety behaviours:

- If the on-chain commitment (or queued next commitment) matches **no**
  stored chain (lost chain file, wrong key, someone else's chain), the keeper
  refuses to overwrite it or reveal, logs an error, and `/health` reports
  `ok:false`.
- RPC failures (incl. toncenter 429s) abort the cycle with backoff — they are
  never mistaken for "getter missing".
- Secrets (mnemonic, chain key, unrevealed links) are never logged. Reveal
  values are never logged at all, even after confirmation.

## ⚠️ Keeper wallet = bot wallet, low balance only

`KEEPER_MNEMONIC` must be a **dedicated throwaway W5 wallet** holding only a
small TON float (~1 TON) for sending `CommitChain`/`Reveal` messages
(0.05 TON attached per message, mostly returned/bounced back; net cost is
gas). It must **never** be the owner wallet and never hold house funds or
jettons of value. If this service leaks, the loss is the float — the keeper
key cannot touch the bank; it can only reveal.

Create it in Tonkeeper/MyTonWallet as a fresh wallet (W5), write the 24 words
down offline, fund ~1 TON, and put the words only in the Railway env var.

## Environment variables

| Var | Required | Default | Meaning |
|---|---|---|---|
| `HOUSE_ADDRESS` | ✅ | — | CovenantHouse contract address |
| `KEEPER_MNEMONIC` | ✅ (not in dry-run) | — | 24 words, dedicated low-balance bot wallet |
| `KEEPER_CHAIN_KEY` | ✅ | — | 64 hex chars (32 bytes), AES-256-GCM key for the chain file |
| `KEEPER_CHAIN_FILE` | | `./data/keeper-chain.enc.json` | encrypted chain state path (Railway: point at a volume, e.g. `/data/keeper-chain.enc.json`) |
| `NETWORK` | | `testnet` | `testnet` \| `mainnet` (also selects W5 wallet id) |
| `TON_RPC_ENDPOINT` | | toncenter for network | JSON-RPC endpoint override |
| `TONCENTER_API_KEY` | strongly recommended | — | toncenter free tier 429s within seconds at this poll rate — get a free key or use your own RPC |
| `KEEPER_DRY_RUN` | | — | `1` = print actions, send nothing (chain still generated + persisted encrypted, so a later real run commits the same chain) |
| `KEEPER_CHAIN_LENGTH` | | `10000` | reveals per chain |
| `KEEPER_ROTATE_BELOW` | | `100` | prepare/commit next chain below this many reveals |
| `KEEPER_POLL_MS` | | `3000` | poll interval |
| `KEEPER_MSG_VALUE_TON` | | `0.05` | TON attached to each commit/reveal |
| `KEEPER_LOW_BALANCE_TON` | | `0.2` | warn below this keeper balance |
| `KEEPER_CONFIRM_TIMEOUT_MS` | | `90000` | wait for on-chain confirmation before retry logic |
| `KEEPER_COMMIT_RETRY_MS` | | `120000` | cooldown before re-sending an unconfirmed commit |
| `PORT` | | `8080` | health endpoint port (Railway sets this) |

Generate a chain key:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Back the chain key up offline with the mnemonic. **Losing the chain file or
its key while a chain is live means pending games cannot be revealed** (they
timeout-settle at max payout after 600s; the owner can force-rotate the chain
when nothing is pending — see playbook).

## Run locally

```bash
cd keeper
npm install
npm test

# Dry-run first (no mnemonic needed, sends nothing):
HOUSE_ADDRESS=0Q... NETWORK=testnet KEEPER_DRY_RUN=1 \
KEEPER_CHAIN_KEY=<64 hex> npm start

# Real run:
HOUSE_ADDRESS=0Q... NETWORK=testnet \
KEEPER_CHAIN_KEY=<64 hex> KEEPER_MNEMONIC="word1 … word24" npm start
```

Health: `GET /health` →
`{ ok, revealsLeft, lastRevealAt, pendingSeen, pendingTotalSeen, network, dryRun, unknownChain, updatedAt }`
(HTTP 503 when `ok` is false). No secrets on this endpoint.

## Deploy on Railway

1. New Railway service from this repo, root directory `keeper/`
   (start command `npm start`; Node ≥ 20).
2. Add a **volume** mounted at `/data` — the encrypted chain file must survive
   redeploys. Set `KEEPER_CHAIN_FILE=/data/keeper-chain.enc.json`.
   ⚠️ Without a volume, every redeploy loses the chain: pending games
   timeout-settle at max payout and the owner must force-rotate the chain.
3. Set env vars: `HOUSE_ADDRESS`, `NETWORK`, `KEEPER_MNEMONIC`,
   `KEEPER_CHAIN_KEY`, `TONCENTER_API_KEY` (or `TON_RPC_ENDPOINT`).
4. Deploy, then check logs: startup line shows the keeper wallet address and
   hash definition; `CommitChain sent/confirmed` means the first chain is live.
5. Point Railway health checks at `/health`.
6. Keep **one replica only** — two keepers racing reveals waste gas and can
   double-send (harmless to outcomes, links are only consumed on-chain once,
   but don't).

## SetKeeper (one-time, owner)

The house only accepts `Reveal` from its configured keeper (`CommitChain`:
owner-or-keeper). At deploy, keeper = owner, so this step is required before
the bot can settle anything. From the **owner wallet** on the house desk, run
**SetKeeper** (op `0x5249530C`, body `{keeper:address}`) with the keeper
wallet address printed in the keeper's startup log (`keeperWallet`). The
keeper address cannot be the owner, house, token, or house jetton wallet.
Verify the house `keeper()` getter returns that address; the keeper also
warns in logs if it doesn't match. Until SetKeeper is done, reveals bounce
and the keeper retries — no funds are lost (messages bounce), but rounds
timeout-settle at max payout after 600s, so do this before opening play.

## Rotation (normal operation)

Automatic: below 100 reveals the next chain is generated, persisted, and
committed; the contract queues it and activates it at exhaustion. Nothing to
do. A 10,000-link chain covers 10,000 settled games.

## Incident playbook

**Keeper down / pending games stuck** — check `/health` and logs; check keeper
wallet balance (top up ~1 TON); check RPC 429s (set `TONCENTER_API_KEY`).
After 600s anyone can `TimeoutSettle` a stuck round at **max payout** (house
fault), so downtime costs real money; the keeper settles the backlog FIFO
when it returns, and timeout-settled rounds don't consume links.

**Chain file lost or key lost** — the on-chain chain is orphaned; nobody can
reveal for it. Keeper logs `unknown-onchain-chain` and refuses to overwrite.
Options: (a) restore file/key from backup and restart; (b) wait for pending
rounds to timeout-settle (600s, max payout), then owner sends `CommitChain`
with the trailing **force** bit (owner-only, nothing pending) to replace the
orphaned chain — or simply let the keeper commit fresh once nothing is
pending and the orphaned chain is exhausted/force-replaced. Do **not** delete
state and hope — the keeper will not silently start over.

**Suspected leak (mnemonic, chain key, or chain file)** — assume future
settlements are predictable and the float is gone:
1. Stop the keeper service.
2. Create a **new** keeper wallet, fund ~1 TON.
3. Owner runs **SetKeeper** to the new wallet (old key can no longer reveal).
4. Generate a **new** `KEEPER_CHAIN_KEY`, delete/retire the old chain file
   (fresh volume path), update env (`KEEPER_MNEMONIC`, `KEEPER_CHAIN_KEY`).
5. Restart: keeper generates + commits a fresh chain. Pending rounds under
   the leaked chain cannot be force-rotated until they settle/timeout
   (600s, max payout) — announce the pause and do not let new games be
   played against a leaked chain.

**Wrong house/network env** — keeper logs house + network + wallet at startup;
`keeper()` mismatch warning means SetKeeper points elsewhere. Fix env, restart.

## Contract interface (verified against CovenantHouse.tolk v3, 2026-12-18)

- `CommitChain` op `0x52495309` `{commitment:uint256, reveals:uint32}`,
  owner-or-keeper. Active immediately if no live chain and nothing pending;
  otherwise queued as next chain (`E_NEXT_CHAIN_SET` if one is already
  queued), auto-activating at exhaustion. Optional trailing owner-only
  `force` bit replaces the active chain when nothing is pending (recovery);
  this keeper never sends it.
- `Reveal` op `0x5249530A` `{nonce:uint64, reveal:uint256}`, keeper-only;
  nonce must be the head (oldest) pending round; `H(reveal) == commitment`
  or rejected without consuming the link.
- `TimeoutSettle` op `0x5249530B` `{queryId:uint64}`, anyone after 600s;
  pays max payout, link not consumed.
- `SetKeeper` op `0x5249530C` `{keeper:address}`, owner-only; keeper is the
  owner at deploy until set.
- `H(x) = hash(cell(x:uint256))` (contract `chainHash`) — implemented in
  `src/chain.mjs`, unit-tested against `@ton/core` cell hashing.
- Getters used: `chainData()` (active, commitment, revealsLeft,
  totalReveals, nextSet, nextCommitment, nextReveals, pendingCount,
  headNonce), `keeper()`, with `chainCommitment()`/`revealsLeft()`/
  `nonce()`/`pendingOf(q)` as fallbacks. Play requires
  `revealsLeft > pendingCount`, so every pending round owns a reserved link.
- Beta mixes the player's `playerSeed` with the reveal on-chain, so neither
  keeper nor player alone controls the outcome; the keeper never needs the
  seed and cannot predict a round's beta before Play.

## Layout

```
src/chain.mjs    hash definition + chain generation/verification (ONE place)
src/store.mjs    AES-256-GCM encrypted state file, atomic writes
src/decide.mjs   pure rotation/reveal decisions + contract assumptions A1–A3
src/ton.mjs      RPC client, W5 wallet, getters, message builders
src/keeper.mjs   the loop: sync → scan → supply → reveal
src/config.mjs   env parsing (secrets from env only)
src/index.mjs    entry point + /health
test/            node --test: chain, store, decide, messages/config, loop (fake house)
```
