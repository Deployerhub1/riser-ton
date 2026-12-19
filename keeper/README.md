# Riser TON Keeper — hash-chain randomness

Settles pending Covenant Floor entries by revealing links from a
pre-committed hash chain. **No Fortuna, no VRF oracle.** The keeper prepares
a chain and the OWNER commits its commitment to the house contract up front
(CommitChain is owner-only, so a stolen keeper key cannot author a known
chain); every entry is then
settled by the next link, which was fixed before the entry was created.
The keeper cannot change an outcome after seeing a bet, and withholding a
reveal is expensive for the house: after an entry's deadline (600s plus
15s per entry queued ahead of it) anyone can `TimeoutSettle` it (link not
consumed). **But the keeper knows every future link** — a compromised
keeper/Railway account can predict and win future rounds by betting with a
ground seed from a fresh wallet. The contract bars the keeper wallet
itself from playing/entering and lottery closing is owner-only; the rest
is monitoring + rotation. See ../RANDOMNESS-SECURITY.md. What that costs depends on the entry kind (v4):

| kind | entry | deadline timeout |
|---|---|---|
| 0 `single` | a `Play` round (games 0–6) | player paid the round's **max payout** |
| 1 `session` | one reveal-needing step of an interactive session (games 7–11) | player paid the session's **reserved max payout** |
| 2 `lottery` | a `CloseLottery` draw | no prize invented — the round **reopens**, entries and pot intact |

All three kinds share **one FIFO pending queue** and are settled by the
same keeper `Reveal`, one link each, oldest first. Kind only changes
logging, health reporting and the timeout consequence — never whether or
how the keeper reveals. Keep the keeper up.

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
pending entry with `reveal` as the randomness seed, then sets
`currentCommitment = reveal`. The hash definition lives in exactly one place,
[`src/chain.mjs`](src/chain.mjs) — if the contract's hash ever changes, change
`hashValue` there and nothing else.

The loop (poll period `KEEPER_POLL_MS`, default 3s idle; `KEEPER_FAST_POLL_MS`, default 1.5s, for `KEEPER_HOT_WINDOW_MS` after pending/reveal activity — see Reveal latency below):

1. **Sync** position from the on-chain `chainCommitment()` by finding it inside
   a stored chain (commitment index map, O(1) per poll) — restart recovery
   never trusts local counters.
2. **Scan** pending entries via `chainData()` (`pendingCount` + `headNonce`).
   Kind enumeration with `pendingOf(q)` (full v4 tuple: kind, sessionId,
   action, arg, deadline, …) is **deferred until after the reveal loop**
   (the head entry itself is re-read pre-reveal as the anti-leak gate). Enumeration is
   cached (entry fields are immutable; overdue entries are re-verified)
   and RPC-budgeted, and partial kind data never blocks revealing. Falls
   back to `nonce()` + `pendingOf(q)` scanning without `chainData()`.
3. **Chain supply** (after reveals, never delaying them): when
   `revealsLeft < KEEPER_ROTATE_BELOW` (default 500), generate + persist
   (encrypted) the next chain and flag `needsOwnerCommit` on `/health`
   with `preparedCommitment`/`preparedReveals` for the owner to commit
   from their wallet (House desk form). The contract queues it as the next
   chain and activates it automatically at exhaustion. A chain is always
   persisted **before** its commitment is exposed for committing.
4. **Reveal** for the oldest pending entry — only after a pre-reveal
   verification (fresh `chainData` + `pendingOf(head)`: head still this
   entry, deadline outside the 15s safety margin, optional verify-RPC
   agreement), because a bounced reveal publishes the next link while it
   is still assigned to a later entry. Past the deadline the keeper
   timeout-settles the head itself instead of racing a reveal. Attaching
   **≥ 0.02 TON** (v4
   poker showdowns need ~0.013 TON of gas; default attach 0.05, floor
   enforced in config and again at send time). The local index advances
   **only** after the on-chain commitment becomes the reveal that was sent
   (or, on the last link, the queued next chain's commitment as it
   activates). A reveal that times out or hits an already-settled/timed-out
   entry does not consume the link — the same link settles the next entry,
   whatever its kind.

Safety behaviours:

- If the on-chain commitment (or queued next commitment) matches **no**
  stored chain (lost chain file, wrong key, someone else's chain), the keeper
  refuses to overwrite it or reveal, logs an error, and `/health` reports
  `ok:false`.
- RPC failures (incl. toncenter 429s) abort the cycle with backoff — they are
  never mistaken for "getter missing".
- Secrets (mnemonic, chain key, unrevealed links) are never logged. Reveal
  values are never logged at all, even after confirmation. Reveal logs are
  kind-aware (kind/sessionId/action/arg/deadline/seconds-to-timeout) and
  the keeper warns when the head entry is within 120s of its deadline,
  naming the per-kind consequence. An unknown future kind is warned about
  once and still revealed FIFO.

## ⚠️ Keeper wallet = bot wallet, low balance only

`KEEPER_MNEMONIC` must be a **dedicated throwaway W5 wallet** holding only a
small TON float (~1 TON) for sending `CommitChain`/`Reveal` messages
(0.05 TON attached per message by default, minimum 0.02; excess stays in
the house float / bounces back on failure — net cost is gas). It must **never** be the owner wallet and never hold house funds or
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
| `KEEPER_VERIFY_RPC_ENDPOINT` | strongly recommended (mainnet) | — | independent second RPC (different provider, https); its chainData must agree before any reveal is sent |
| `KEEPER_REVEAL_DEADLINE_MARGIN_SEC` | | `15` | never send a reveal this close to the head deadline (bounce-leak race) |
| `TONCENTER_API_KEY` | strongly recommended | — | raises the toncenter rate ceiling; with a key + toncenter endpoint the RPC gate auto-shrinks 1200ms → 250ms (see Reveal latency). Get a free key at toncenter.com |
| `KEEPER_DRY_RUN` | | — | `1` = print actions, send nothing (chain still generated + persisted encrypted, so the owner can commit that same chain) |
| `KEEPER_CHAIN_LENGTH` | | `10000` | reveals per chain (single rounds + session steps + lottery draws); shorter = smaller leak window, max 100000 |
| `KEEPER_ROTATE_BELOW` | | `500` | prepare/commit next chain below this many reveals |
| `KEEPER_POLL_MS` | | `3000` | idle poll period (one `chainData` read per cycle ≈ 20 req/min) |
| `KEEPER_FAST_POLL_MS` | | `1500` | poll period while hot (pending seen / reveal sent within the hot window) |
| `KEEPER_HOT_WINDOW_MS` | | `180000` | how long activity keeps the loop at the fast period |
| `KEEPER_CONFIRM_POLL_MS` | | `1200` | reveal/commit confirm poll period (first check ~1s after send) |
| `KEEPER_RPC_MIN_INTERVAL_MS` | | `1200` public / `250` keyed toncenter | min spacing between RPC request starts — the 429 guard; do not lower on public tiers |
| `KEEPER_MSG_VALUE_TON` | | `0.05` | TON attached to each commit/reveal — **minimum 0.02** (v4 reveal gas); lower values are rejected at startup and at send time |
| `KEEPER_LOW_BALANCE_TON` | | `0.2` | warn below this keeper balance |
| `KEEPER_CONFIRM_TIMEOUT_MS` | | `90000` | wait for on-chain confirmation before retry logic |
| `KEEPER_COMMIT_RETRY_MS` | | `120000` | cooldown before re-sending an unconfirmed commit |
| `PORT` | | `8080` | health endpoint port (Railway sets this) |

Generate a chain key:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Back the chain key up offline with the mnemonic. **Losing the chain file or
its key while a chain is live means pending entries cannot be revealed**
(single/session entries timeout-settle at max payout after their deadline, a lottery
draw reopens; the owner can force-rotate the chain
when nothing is pending — see playbook).

## Reveal latency

Measured on the live testnet service (2026-12-19, first two real
reveals, from keeper logs + entry deadlines): the round landed
on-chain **8s and 11s before the keeper even sent its reveal**, and
keeper-side confirmation took another **4.2s** each — 12–15s from
round-on-chain to settled, before the frontend's own poll noticed.
Causes, in order: `KEEPER_POLL_MS=10000` idle sleep (detection delay
0–10s), three extra gated RPCs around every reveal (`pendingOf`
enumeration before, fresh `getSeqno`, sync + enumeration after) at
the 1.2s public-tier gate, and `KEEPER_CONFIRM_POLL_MS=4000` (first
confirm look a flat 4s after send).

Current path, per reveal on public RPC: detect within one poll
period (3s idle / 1.5s hot, period-based so cycle time counts),
**one** `chainData` sync read, send (seqno cached — the bot wallet
only ever sends from this process, one message in flight), confirm
with one `chainData` read per poll starting ~1s after send, and that
confirm snapshot doubles as the next sync. Typical round-on-chain →
settled is now roughly **3–7s** (detection ≤3s idle / ≤1.5s hot, send
after one gate spacing, 1–2 TON block hops, first confirm look at
~1s), and the frontend polls settlement in parallel every ~1.2s and
stops the animation the moment it sees the result.

**The remaining lever is `TONCENTER_API_KEY`.** Public tiers allow
~1 req/s per IP (Railway egress is shared), which is why every keeper
request is serialized behind the 1.2s gate — removing that gate
caused a real 429 outage and must not be repeated. With a free
toncenter API key the ceiling rises and the keeper automatically
shrinks the gate to 250ms. To use it: create a key at toncenter.com,
set `TONCENTER_API_KEY` on the keeper service, and remove the
`TON_RPC_ENDPOINT` override (or point it at toncenter's
`https://testnet.toncenter.com/api/v2/jsonRPC` /
`https://toncenter.com/api/v2/jsonRPC` — a key pointed at another
public endpoint does not raise that endpoint's limit, so the gate
stays at 1.2s there). Expected gain: each gated step drops ~1s, so
detection→send→confirm tightens by roughly 2–3s and queued reveals
drain ~1s apart instead of ~2.4s. Never put the key in the frontend
(anything `VITE_*` is public); the browser reads public toncenter
from the player's own IP.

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
`{ ok, revealsLeft, lastRevealAt, pendingSeen, pendingTotalSeen,
pendingByKind: {single, session, lottery, unknown}, pendingByKindComplete,
headNonce, headKind, headKindName, headDeadline, secondsToHeadTimeout,
nextChainQueued, unknownNextChain, network, dryRun, unknownChain, updatedAt }`
(HTTP 503 when `ok` is false). No secrets on this endpoint.
`pendingByKind` counts the pending queue by kind; it is exact unless
`pendingByKindComplete` is false (enumeration hit its RPC budget/span cap
or `pendingOf` is unavailable — reveals are unaffected either way).
`headKind`/`headDeadline`/`secondsToHeadTimeout` describe the oldest
pending entry (null when nothing is pending; seconds can go negative once
the deadline has passed). `nextChainQueued` is true while a next
chain is queued on-chain awaiting activation.

## Deploy on Railway

1. New Railway service from this repo, root directory `keeper/`
   (start command `npm start`; Node ≥ 20).
2. Add a **volume** mounted at `/data` — the encrypted chain file must survive
   redeploys. Set `KEEPER_CHAIN_FILE=/data/keeper-chain.enc.json`.
   ⚠️ Without a volume, every redeploy loses the chain: pending
   single/session entries timeout-settle at max payout (a lottery draw
   reopens) and the owner must force-rotate the chain.
3. Set env vars: `HOUSE_ADDRESS`, `NETWORK`, `KEEPER_MNEMONIC`,
   `KEEPER_CHAIN_KEY`, `TONCENTER_API_KEY` (or `TON_RPC_ENDPOINT`).
4. Deploy, then check logs/health: startup line shows the keeper wallet
   address; `needsOwnerCommit: true` with `preparedCommitment` means the
   owner must commit that chain on the House desk before play opens.
5. Point Railway health checks at `/health`.
6. Keep **one replica only** — two keepers racing reveals waste gas and can
   double-send (harmless to outcomes, links are only consumed on-chain once,
   but don't).

## SetKeeper (one-time, owner)

The house only accepts `Reveal` from its configured keeper (`CommitChain`:
owner-only). At deploy, keeper = owner, so this step is required before
the bot can settle anything; the owner then commits the keeper-prepared
chain (see Rotation). From the **owner wallet** on the house desk, run
**SetKeeper** (op `0x5249530C`, body `{keeper:address}`) with the keeper
wallet address printed in the keeper's startup log (`keeperWallet`). The
keeper address cannot be the house, token, or house jetton wallet
(setting it back to the owner is allowed for manual recovery).
Verify the house `keeper()` getter returns that address; the keeper also
warns in logs if it doesn't match. Until SetKeeper is done, reveals bounce
and the keeper retries — no funds are lost (messages bounce), but rounds
timeout-settle after their deadline (max payout / lottery reopen), so do this
before opening play.

## Rotation (normal operation)

Below 500 reveals the next chain is generated + persisted and `/health`
flags `needsOwnerCommit` (`ok:false`) with the prepared commitment. The
owner commits it on the House desk; the contract queues it
(`nextChainQueued: true`) and activates it at exhaustion. If the owner
does not commit in time, play stops at exhaustion — it does not drain.
A 10,000-link chain covers 10,000 settled entries.

## Incident playbook

**Keeper down / pending entries stuck** — check `/health`
(`pendingByKind`, `headKind`, `secondsToHeadTimeout`) and logs; check
keeper wallet balance (top up ~1 TON); check RPC 429s (set
`TONCENTER_API_KEY`). After an entry's deadline anyone can `TimeoutSettle` it:
single rounds and session steps pay **max payout** (house fault), a
lottery draw **reopens** with entries/pot intact. Downtime therefore
costs real money on games/sessions; the keeper settles the backlog FIFO
when it returns, and timeout-settled entries don't consume links.

**Chain file lost or key lost** — the on-chain chain is orphaned; nobody can
reveal for it. Keeper logs `unknown-onchain-chain` and refuses to overwrite.
Options: (a) restore file/key from backup and restart; (b) wait for pending
entries to timeout-settle (deadline; max payout / lottery reopen), then owner
sends `CommitChain`
with the trailing **force** bit (owner-only, nothing pending) to replace the
orphaned chain — or simply let the keeper commit fresh once nothing is
pending and the orphaned chain is exhausted/force-replaced. Do **not** delete
state and hope — the keeper will not silently start over.

**Suspected leak (mnemonic, chain key, or chain file)** — assume future
settlements are predictable and the float is gone:
1. **Owner pauses the house first** (House desk → Pause house, or
   `SetPaused` 0x52495319): no new entries can bet against the leaked
   chain; pending entries still drain.
2. Stop the keeper service. Create a **new** keeper wallet, fund ~1 TON.
3. Owner runs **SetKeeper** to the new wallet (old key can no longer reveal).
4. Generate a **new** `KEEPER_CHAIN_KEY`, delete/retire the old chain file
   (fresh volume path), update env (`KEEPER_MNEMONIC`, `KEEPER_CHAIN_KEY`).
5. Restart: keeper prepares a fresh chain. Once pending has drained,
   owner **force-commits** the prepared commitment (drops any queued next
   chain), then unpauses. Never unpause against a leaked chain.

**Wrong house/network env** — keeper logs house + network + wallet at startup;
`keeper()` mismatch warning means SetKeeper points elsewhere. Fix env, restart.

## Contract interface (verified against CovenantHouse.tolk v4, 2026-12-18)

- `CommitChain` op `0x52495309` `{commitment:uint256, reveals:uint32}`,
  **owner-only** (keeper prepares + exposes the commitment on `/health`). Active immediately if no live chain and nothing pending;
  otherwise queued as next chain (`E_NEXT_CHAIN_SET` if one is already
  queued), auto-activating at exhaustion. Optional trailing owner-only
  `force` bit replaces the active chain and drops any queued next chain when nothing is pending (leak recovery);
  this keeper never sends it.
- `Reveal` op `0x5249530A` `{nonce:uint64, reveal:uint256}`, keeper-only;
  nonce must be the head (oldest) pending entry — single round, session
  step or lottery draw, one FIFO queue; `H(reveal) == commitment` or
  rejected without consuming the link. Attach ≥ 0.02 TON.
- `TimeoutSettle` op `0x5249530B` `{queryId:uint64}`, anyone after the
  entry's deadline (600s + 15s/entry queued ahead); link not consumed. Single: max payout to the
  player. Session: session reserved max payout to the player. Lottery:
  round reopens (entries/pot intact). This keeper never sends it.
- `SetKeeper` op `0x5249530C` `{keeper:address}`, owner-only; keeper is the
  owner at deploy until set.
- `H(x) = hash(cell(x:uint256))` (contract `chainHash`) — implemented in
  `src/chain.mjs`, unit-tested against `@ton/core` cell hashing.
- Getters used: `chainData()` (active, commitment, revealsLeft,
  totalReveals, nextSet, nextCommitment, nextReveals, pendingCount,
  headNonce), `keeper()`, `pendingOf(q)` (full v4 tuple parsed in
  `src/ton.mjs`: found, player, stake, game, choice, deadline, playerSeed,
  attached, maxPayout, linkIndex, **kind, sessionId, action, arg**), with
  `chainCommitment()`/`revealsLeft()`/`nonce()` as fallbacks. `Play`,
  reveal-needing session steps and `CloseLottery` all require
  `revealsLeft > pendingCount`, so every pending entry owns a reserved link.
- Beta mixes the player's `playerSeed` with the reveal on-chain (per-kind
  layouts in `contract/wrappers/opcodes.ts`), so the house cannot change
  or grind an outcome after seeing a bet. The keeper never needs the seed
  — but it does know future links, so it *can* predict an entry's beta
  once the bet (and its public seed) lands, and could win by betting
  itself with a ground seed. That trust is documented in
  ../RANDOMNESS-SECURITY.md; the contract bars the keeper wallet from
  Play/StartSession/LotteryEnter (error 143) and CloseLottery is
  owner-only.

## Layout

```
src/chain.mjs    hash definition + chain generation/verification + commitment index map (ONE place)
src/store.mjs    AES-256-GCM encrypted state file, atomic writes
src/decide.mjs   pure rotation/reveal decisions + contract assumptions A1–A3
src/ton.mjs      RPC client, W5 wallet, getters (incl. pendingOf v4 parser), message builders
src/keeper.mjs   the loop: sync → scan → supply → reveal
src/config.mjs   env parsing (secrets from env only)
src/index.mjs    entry point + /health
test/            node --test: chain, store, decide, messages/config/pendingOf, loop (kind-tagged fake house)
```
