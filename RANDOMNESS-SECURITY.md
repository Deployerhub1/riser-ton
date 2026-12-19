# Riser TON — randomness security: who can read what, and what must be trusted

Adversarial audit Dec 19, 2026 (contract / keeper / app), part 2.
Plain answer first, detail after. Ibrahim's question: *is the randomness
real — does nobody know the result except as displayed by the chain?*

## Plain answer

- **Other players and the public cannot read future results.** The chain
  secret lives only in the keeper process (Railway) and its encrypted file.
  On-chain there is only the hash commitment. Player seeds are public once a
  bet lands, but without the unrevealed link nobody can compute the outcome.
  Terminal secret is 32 bytes from Node `crypto.randomBytes` (CSPRNG);
  player seeds are 256 bits from `crypto.getRandomValues`, fresh per
  round/step in the app.
- **The keeper CAN read every future result — before the chain displays
  anything.** That is inherent to a hash chain: the keeper generated the
  links and must reveal them one by one. So the honest answer is: the
  randomness is real against everyone *except* whoever holds the chain
  secret (keeper process, Railway account/env/volume, chain file + key).
  That holder can grind a player seed offline and win future rounds from a
  fresh wallet until the chain is rotated. The contract bars the keeper
  wallet itself from playing/entering, lottery closing is owner-only, and
  chain committing is now owner-only (below) — but a secret-holder using a
  fresh wallet is stopped only by pause + monitoring + rotation, not math.
- **The house cannot change an outcome after seeing a bet.** Links are
  committed before bets exist; the contract settles only when
  `H(reveal) == commitment`, strictly FIFO, and the player's fresh seed is
  mixed in. Selective withholding never pays the house on a single round:
  timeout pays the round's maximum, which is ≥ any reveal outcome.

## Who holds what

| Secret | Where | Who can read it |
|---|---|---|
| Unrevealed chain links | Keeper memory + AES-256-GCM file on Railway volume | Keeper process; anyone with Railway account access, env vars, or volume + `KEEPER_CHAIN_KEY` |
| `KEEPER_CHAIN_KEY` | Railway env var only | Railway account holders / service env readers |
| `KEEPER_MNEMONIC` | Railway env var only | Same. Bot wallet only, ~1 TON float; cannot touch the bank, cannot commit chains, cannot play/enter/close lottery. Can reveal, withhold reveals, timeout-settle |
| Player seed | Public in the Play/session tx + `pendingOf` | Everyone, once the bet lands. Useless without the link; copying it gives a different beta (player + nonce + game/choice bound in) |
| Reveal | Public in the Reveal tx | Everyone, atomically with settlement — the head round is already locked, so seeing it gives no bettable edge |

Env var names the keeper reads: `HOUSE_ADDRESS`, `NETWORK`,
`KEEPER_MNEMONIC`, `KEEPER_CHAIN_KEY`, `KEEPER_CHAIN_FILE`,
`TONCENTER_API_KEY`, `TON_RPC_ENDPOINT`, `KEEPER_VERIFY_RPC_ENDPOINT`,
plus tuning vars. Values must never be printed or committed; `.env*` and
`*.enc.json` are gitignored. The chain file is bound to one
house+network (reuse on another house is refused at startup: reveals on
either house would leak the next link for the other).

## Attack review (ranked)

**1. Chain-secret holder betting (keeper / Railway compromise) — CRITICAL, residual.**
Knowing the next link(s), an attacker grinds `playerSeed` offline until
beta gives the jackpot (keno 10,000×, mines to the 1,000× cap pick by pick,
lottery entry size that lands the winning scroll in their range), then bets.
Nonce and queue position are predictable; with an empty queue this is
deterministic. Cheaper variant: sacrificial small-max entries ahead of a
big accomplice entry give the holder a choice of links (reveal vs
timeout-shift), and the sacrificial entries themselves collect max payout
on timeout. Mitigations in code: keeper wallet barred from
Play/StartSession/LotteryEnter (143), SetKeeper refuses a wallet holding a
live session/current lottery entry, lottery close owner-only, 10,000-link
default chains, encrypted-at-rest file, secrets never logged (recursive
scrub), health carries no secrets. Operational, still required: Railway
2FA + least privilege, **owner pause first** on suspicion (SetPaused stops
new entries; pending drains), rotate chain + keeper wallet + chain key
(playbook in keeper/README), **win-rate/payout monitoring** (none exists in
code today — alert on any wallet whose realized RTP or max-tier hit rate is
statistically impossible, and on reserved-bank jumps), and a **per-round
payout cap policy** (today one round may reserve ~the whole bank).

**2. Keeper-key-only chain authorship — FIXED in contract.**
Previously `CommitChain` accepted owner-or-keeper: whoever stole the hot
keeper mnemonic could commit a chain *they* generated, wait for activation,
then reveal their own accomplice rounds and win at will — full randomness
compromise from the mnemonic alone, no chain secret needed. Now
CommitChain is **owner-only**; the keeper prepares chains and exposes
`preparedCommitment`/`preparedReveals`/`needsOwnerCommit` on `/health` for
the owner to commit from their wallet (House desk form). A stolen keeper
key can now only reveal/withhold/timeout (bounded by pending max payouts)
and spend its float. Trade-off: owner must commit each new chain (keeper
flags it under 500 reveals left; health `ok:false` until committed).

**3. Bounced Reveal leaks the next link — MITIGATED in keeper, residual RPC trust.**
A Reveal tx body contains the link. If it bounces (head already
timeout-settled, RPC lied about the head, duplicate keeper), the link is
public while still assigned to a later entry — the next bettor can grind
against it. Fixes: keeper re-verifies fresh `chainData` + `pendingOf(head)`
(found, linkIndex sane, deadline outside a 15s safety margin) before every
reveal and refuses to send on any disagreement; past the deadline it
timeout-settles the head itself instead of racing a reveal; plaintext-HTTP
RPC endpoints are rejected at startup (MITM fake-head); optional
`KEEPER_VERIFY_RPC_ENDPOINT` (independent provider) must agree on
commitment/head/pendingCount before any reveal — set this for mainnet.
Reveals also run before chain-supply work so supply can never delay a
reveal toward its deadline. Residual: a single lying RPC that fakes
*consistent* chainData+pendingOf can still trick a reveal without the
verify endpoint; duplicate keeper replicas remain forbidden. Any bounced
reveal = treat link as leaked: owner pauses, force-rotates when pending
drains.

**4. Leak rotation gaps — FIXED in contract.**
There was no pause (a leaked chain stayed bettable until exhaustion) and
force-rotate kept a queued next chain (a leaked/garbage next chain would
activate later behind the owner's back, with bettors able to race the
activation block). Now: owner `SetPaused` (0x52495319) blocks
Play/StartSession/reveal-needing SessionAction/LotteryEnter/CloseLottery
(error 144) while Reveal/TimeoutSettle drain pending; force-commit drops
any queued next chain. Dead-keeper repeated max payouts (timeout frees the
slot, next play reuses the link) are likewise stopped by pausing.

**5. Queue flood → timeout drain — FIXED in contract (earlier).**
Deadline = `600 + 15 × entries-ahead` seconds, queue capped at 512
(error 142) for Play/Start/CloseLottery. SessionAction has no queue cap
(each session queues one step; bounded by revealsLeft > pendingCount and
bank reserve). A live keeper drains before any deadline; a dead keeper
still pays max — pause stops new entries joining the drain.

**6. Keeper withholding / selective abort — residual trust.**
Revealing pays ≤ max; withholding pays exactly max, so withholding one
round never profits the house. Collusion variant (shift later entries onto
earlier links) is attack 1. Lottery variant: withholding a draw reopens
the round at no prize cost; re-closing with a changed totalScrolls changes
beta — owner-only close bounds who can play this, secret-holder collusion
remains attack 1.

**7. Garbage/unknown next chain — bounded.**
Only the owner can commit now, so a garbage next chain requires owner
error/compromise. Keeper health `ok:false` on `unknownNextChain` (and on
unknown active chain / needs-owner-commit). Recovery: pause, drain pending,
force-commit a fresh prepared chain (drops the queued next).

**Player-side attacks — none found.** Copy-seed: beta binds player, nonce,
game, choice (sessions: sessionId, step, action, arg), so a copied seed
yields an unrelated beta. Front-running a bet only changes its queue
position/link; outcome stays unknown to the attacker. No abort/cancel
after Play lands; session fold/cashout/abandon cannot reroll a queued step.
Seed reuse across rounds is dangerous only if the chain secret also leaks
(house could grind a future chain against a known reused seed) — the app
always generates a fresh 256-bit seed per round/step; custom clients must
too. House chain-grinding against fresh seeds is useless (seed unknown at
commit time); against the seedless lottery, the chain generator could in
principle grind for an expected total — same trust class as attack 1.

**Interactive sessions.** Each step queues its own reveal with a fresh seed;
future cards/tiles are not derivable from earlier reveals (next link is a
hash preimage). Dealer/opponent hole cards are dealt only in the step where
no player decision remains. Dealt cards are public on-chain (card counting
is legitimate information). Mines tiles are decided per pick
(`rand < mineCount/remaining`), no pre-placed minefield to leak.

**Lottery.** No player seed: beta = hash(reveal, round, totalScrolls).
Fair against everyone except the secret-holder, who can compute the winner
for any total and size an entry to win. Keeper wallet barred from entering
and from closing; owner closes. Residual trust as attack 1.

**Math.** Beta = cell-hash of reveal + seed + binding fields (layouts are
length-distinct per kind, no cross-protocol confusion; beta does not bind
house address — chain-file house binding + never reusing a chain across
houses is the control). Draw stream `(hash(beta, counter) >> 192) % n` is
a 64-bit value mod small n — modulo bias ~n/2⁶⁴, negligible (lottery
totalScrolls would need to approach 2⁶⁴). Replay: commitment advances on
every reveal, beta binds nonce/step/round, so an old reveal cannot settle
again. Preview/demo rounds use a separate crypto RNG (rejection-sampled)
and are labelled preview; live results derive from the settled beta only.

**Frontend verification.** The verify panel checks beta exactly (missing
game/choice now reads inconclusive, not a default-0 check) and checks the
reveal against the commitment captured before the bet by hashing back
through the chain. Limits, honestly: it verifies internal consistency of
values read via RPC — a lying RPC/frontend can fake a consistent set; it
does not independently verify payout derivation or that the captured
commitment was on-chain before the bet. The contract itself enforces
`H(reveal) == commitment` at settlement; independent verification means
reading the house txs on an explorer.

**Rotation / exhaustion.** Next chain is generated + persisted encrypted
when <500 links remain; health flags `needsOwnerCommit` until the owner
commits it (queued as next, auto-activates at exhaustion with empty
queue). Every pending entry reserves a link (`revealsLeft > pendingCount`
to enqueue), so reveals cannot run out mid-round. If the owner does not
commit in time, play stops at exhaustion (no chain) rather than draining.

## Residual trust, plainly

Players must trust: (1) the keeper operator + Railway account not to bet,
collude, or leak the chain secret — they *can* read every future result;
(2) the owner not to abuse pause/force-rotate/SetKeeper/bank withdrawal
(owner can always take the bank — that is the design), and to commit only
the keeper-prepared commitment verified on the health page/logs;
(3) keeper liveness within each entry's deadline, backed by max-payout
timeout, and RPC honesty for reveal timing (verify endpoint recommended).
Everything else — outcome integrity after a bet lands, FIFO order, payout
math, reserve solvency — is enforced by the contract and verifiable from
public data.
