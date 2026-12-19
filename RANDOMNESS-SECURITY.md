# Riser TON — randomness security: who can read what, and what must be trusted

Audit Dec 19, 2026 (contract / keeper / app). Plain answer first, detail after.

## Plain answer

- **Other players and the public cannot read future results.** The chain
  secret lives only in the keeper process (Railway) and its encrypted file.
  On-chain there is only the hash commitment. Player seeds are public once a
  bet lands, but without the unrevealed link nobody can compute the outcome.
- **The keeper can read every future result.** That is inherent to a hash
  chain: the keeper generated the links and must reveal them one by one.
  Anyone who compromises the keeper service, its Railway account, its env
  vars, or the chain file + key can predict — and, by betting with a ground
  player seed, *win* — future rounds until the chain is rotated. The
  contract now bars the keeper wallet itself from playing/entering, and
  lottery closing is owner-only, but a secret-holder using a fresh wallet
  is stopped only by monitoring and rotation, not by math.
- **The house cannot change an outcome after seeing a bet.** Links are
  committed before bets exist; the contract settles only when
  `H(reveal) == commitment`, strictly FIFO, and the player's fresh seed is
  mixed in. Selective withholding never pays the house: timeout pays the
  round's maximum, which is ≥ any reveal outcome.

## Who holds what

| Secret | Where | Who can read it |
|---|---|---|
| Unrevealed chain links | Keeper memory + AES-256-GCM file on Railway volume | Keeper process; anyone with Railway account access, env vars, or volume + `KEEPER_CHAIN_KEY` |
| `KEEPER_CHAIN_KEY` | Railway env var only | Railway account holders / service env readers |
| `KEEPER_MNEMONIC` | Railway env var only | Same. Bot wallet only, ~1 TON float; cannot touch the bank. Can reveal, commit chains, and (if it also gets the chain secret) play-to-win from another wallet |
| Player seed | Public in the Play/session tx + `pendingOf` | Everyone, once the bet lands. Useless without the link; copying it gives a different beta (player address + nonce + game/choice are bound in) |
| Reveal | Public in the Reveal tx | Everyone, atomically with settlement — the head round is already locked, so seeing it gives no bettable edge |

Env var names the keeper reads: `HOUSE_ADDRESS`, `NETWORK`,
`KEEPER_MNEMONIC`, `KEEPER_CHAIN_KEY`, `KEEPER_CHAIN_FILE`,
`TONCENTER_API_KEY`, `TON_RPC_ENDPOINT`, plus tuning vars
(`KEEPER_CHAIN_LENGTH`, `KEEPER_ROTATE_BELOW`, `KEEPER_POLL_MS`,
`KEEPER_MSG_VALUE_TON`, `KEEPER_LOW_BALANCE_TON`,
`KEEPER_CONFIRM_TIMEOUT_MS`, `KEEPER_COMMIT_RETRY_MS`, `KEEPER_DRY_RUN`,
`PORT`). Values must never be printed or committed; `.env*` and `*.enc.json`
are gitignored.

## Attack review

**Chain-secret holder betting (keeper / Railway compromise) — CRITICAL, residual.**
Knowing the next link(s), an attacker grinds `playerSeed` offline until
beta gives the jackpot (keno 10,000×, mines to the 1,000× cap pick by pick,
lottery entry size that lands the winning scroll in their range), then bets.
Nonce and queue position are predictable; with an empty queue this is
deterministic. Mitigations in place: keeper wallet barred from
Play/StartSession/LotteryEnter (error 143), lottery close owner-only,
10,000-link default chains (smaller leak window), encrypted-at-rest file,
secrets never logged, health endpoint carries no secrets.
Mitigations that are operational, not code: Railway account 2FA + least
privilege, rotate chain + keeper wallet + chain key on any suspicion
(playbook in keeper/README), **win-rate/payout monitoring** (alert on any
wallet whose realized RTP or max-tier hit rate is statistically impossible,
e.g. repeated top-tier keno/mines-cap wins, and on reserved-bank jumps),
and a **per-round payout cap policy** (today one round may reserve ~the
whole bank; consider capping max payout at a fraction of bank for mainnet).

**Queue flood → timeout drain — FIXED in contract.**
Deadlines were flat `now + 600` while the keeper reveals sequentially
(~seconds each, RPC-throttled). Flooding cheap keno rounds (1 token stake,
10,000× reserve) could push tail entries past 600s while an honest keeper
drained the head; each tail `TimeoutSettle` pays max payout — up to the
whole reserved bank. Now deadline = `600 + 15 × entries-ahead` seconds and
the queue is capped at 512 (error 142), so a live keeper always drains
before any deadline; a dead keeper still pays max, later for queued entries.

**Bounced Reveal leaks the next link — residual, operational.**
A Reveal tx body contains the link. If it bounces (head already
timeout-settled, RPC lied about the head, duplicate keeper), the link is
public while still unassigned if the queue is empty — the next bettor can
grind against it. The keeper must therefore never send a reveal it is not
sure will land: single replica, trusted RPC (API key / own node, HTTPS),
fresh head check before sending, and treat any bounced reveal as a leak:
owner force-rotates the chain (pending must be 0) before new bets settle
against that link. There is no pause function; speed matters.

**Keeper withholding / selective abort.** Revealing pays ≤ max payout;
withholding pays exactly max payout, so withholding a single round never
profits the house. Collusion variant: timing out a head entry shifts later
entries onto earlier links — a secret-holder can compute both assignments
and pick the better one for an accomplice, at the cost of the head's max
payout. Same trust class as above; monitoring + rotation.

**Garbage next chain (keeper key only, no chain secret).** `CommitChain`
accepts any commitment from owner/keeper. A compromised keeper *wallet*
can queue a chain nobody can reveal; when it activates, rounds timeout at
max payout. Length is now capped (≤100,000) and the keeper logs
`unknownNextChain` in `/health` — alert on it, and verify the queued
next commitment matches the keeper's prepared chain before activation.
Owner force-rotate is the recovery once nothing is pending.

**Player-side attacks — none found.** Copy-seed: beta binds player, nonce,
game, choice (sessions: sessionId, step, action, arg), so a copied seed
yields an unrelated beta. Front-running a bet only changes its queue
position/link; outcome stays unknown to the attacker. No abort/cancel
after Play lands. Seed reuse across rounds is dangerous only if the chain
secret also leaks (keeper could grind a future chain against a known
reused seed) — the app always generates a fresh 256-bit seed
(`crypto.getRandomValues`) per round/step; custom clients must too.

**Interactive sessions.** Each step queues its own reveal with a fresh seed;
future cards/tiles are not derivable from earlier reveals. Dealer/opponent
hole cards are dealt only in the step where no player decision remains.
Dealt cards are public on-chain (card counting is legitimate information).
Mines tiles are decided per pick (`rand < mineCount/remaining`), there is
no pre-placed minefield to leak.

**Lottery.** No player seed: beta = hash(reveal, round, totalScrolls).
Fair against everyone except the secret-holder, who can compute the winner
for any total and size an entry to win. Keeper wallet barred from entering
and from closing; owner closes. Residual trust as above.

**Math.** Beta = cell-hash of reveal + seed + binding fields (layouts are
length-distinct per kind, no cross-protocol confusion). Draw stream
`(hash(beta, counter) >> 192) % n` is a 64-bit value mod small n — modulo
bias ~n/2⁶⁴, negligible (lottery totalScrolls would need to approach 2⁶⁴,
economically impossible at 0.01 RISER/scroll). Preview/demo rounds use a
separate crypto RNG and are labelled preview; live results are derived
from the settled beta only, animations show decoys, never the result early.

**Frontend verification.** The verify panel checks beta exactly, and now
checks the reveal against the commitment captured before the bet by
hashing back through the chain (queued rounds capture an earlier link —
previously this showed a false "do not trust" alarm). A commitment that is
not an ancestor is reported as inconclusive, not fraud: the contract
itself enforces `H(reveal) == commitment` at settlement.

**Rotation / exhaustion.** Next chain is generated, persisted encrypted,
then committed while ≥500 links remain; it activates automatically at
exhaustion with an empty queue. Every pending entry reserves a link
(`revealsLeft > pendingCount` to enqueue), so reveals cannot run out
mid-round. A session awaiting player action while the queue drains may
wait for activation; its 3600s action deadline is the bound to watch.

## Residual trust, plainly

Players must trust: (1) the keeper operator + Railway account not to bet,
collude, or leak the chain secret; (2) the owner not to abuse
SetKeeper/force-rotate/bank withdrawal (owner can always take the bank —
that is the design); (3) keeper liveness within each entry's deadline,
backed by max-payout timeout if it fails. Everything else — outcome
integrity after a bet lands, FIFO order, payout math, reserve solvency —
is enforced by the contract and verifiable from public data.
