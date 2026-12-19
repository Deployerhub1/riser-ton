// decide.mjs — pure decision logic for chain rotation / committing.
// No I/O, no @ton imports: unit-tested directly.
//
// Contract interface (CovenantHouse.tolk v4):
//   CommitChain op 0x52495309 { commitment: uint256, reveals: uint32 }
//               OWNER-only: the keeper prepares chains and exposes the
//               prepared commitment; the owner commits it. A hot keeper
//               key that could commit could author a known chain.
//   Reveal      op 0x5249530A { nonce: uint64, reveal: uint256 }  keeper-only,
//               settles the oldest pending entry FIFO; contract checks
//               H(reveal) == currentCommitment (see chain.mjs for H).
//               Attach >= 0.02 TON (v4 poker showdowns need ~0.013 gas).
//
// PENDING ENTRIES (v4): single rounds, session steps and lottery draws
// share ONE FIFO pending queue, tagged by pendingOf `kind`:
//   0 single  — a Play round (games 0..6)
//   1 session — one reveal-needing step of an interactive session
//               (games 7..11; pendingOf also carries sessionId/action/arg)
//   2 lottery — a CloseLottery draw
// The keeper's decisions are deliberately kind-agnostic: every entry is
// settled by the same Reveal naming the head queryId, one link each, in
// FIFO order. Kind only changes what a 600s timeout does on-chain (A3)
// and what the keeper logs/reports in health — never whether to reveal.
//
// CONTRACT RULES (verified against CovenantHouse.tolk v4, 2026-12-18):
//  A1. CommitChain (owner-only): if no active chain with links left
//      AND no round pending, the new chain becomes ACTIVE immediately;
//      otherwise it is stored as the NEXT chain (rejected with
//      E_NEXT_CHAIN_SET if a next chain is already stored — no silent
//      overwrite). The next chain activates automatically in the
//      Reveal/TimeoutSettle that exhausts the current chain with no
//      rounds left pending. So committing early is always safe: it can
//      never replace a live chain. (Owner-only `force` bit replaces the
//      active chain when nothing is pending — lost-secret recovery; this
//      keeper never sends force.)
//  A2. Play, reveal-needing StartSession/SessionAction steps and
//      CloseLottery all require revealsLeft > pendingCount: every pending
//      entry (any kind) owns a reserved link, so reveals never run out
//      mid-entry and pending entries cannot exist without an active chain.
//  A3. Reveal (keeper-only) must name the head (oldest) pending nonce and
//      H(reveal) == commitment, else rejected WITHOUT consuming the link.
//      TimeoutSettle (anyone, after the entry's 600s deadline) also does
//      not consume the link; what it pays depends on kind:
//        single  — the round's max payout to the player;
//        session — the session's reserved max payout to the player;
//        lottery — no prize is invented: the round REOPENS with entries
//                  and pot intact.
//      This keeper advances its local index only after seeing the
//      on-chain commitment become the reveal it sent, so a
//      timed-out/rejected reveal reuses the same link for the next entry,
//      whatever its kind.

/**
 * Decide what to do about chain supply this cycle. The keeper NEVER sends
 * CommitChain (owner-only on-chain): it generates+persist the next chain
 * and flags `ownerCommit` so health/logs tell the owner exactly which
 * commitment to commit from their wallet.
 *
 * @param {object} s
 * @param {boolean} s.hasActiveChain   on-chain commitment matches a stored chain
 * @param {boolean} s.unknownChain     on-chain commitment matches NO stored chain
 * @param {number|null} s.revealsLeft  reveals left on active chain (null if unknown)
 * @param {number} s.pendingCount      known pending entries (all kinds)
 * @param {boolean} s.hasPreparedChain a generated+persisted next chain exists
 * @param {boolean} s.preparedQueued   prepared chain already queued/active on-chain
 * @param {boolean} [s.unknownNextChain] a next chain we don't own is queued
 * @param {number} s.rotateBelow       rotation threshold
 * @returns {{generate: boolean, ownerCommit: boolean, reason: string}}
 */
export function decideChainSupply(s) {
  const exhausted = s.hasActiveChain && s.revealsLeft !== null && s.revealsLeft <= 0;
  const noChain = !s.hasActiveChain && !s.unknownChain;
  const low =
    s.hasActiveChain && s.revealsLeft !== null && s.revealsLeft < s.rotateBelow;

  // Unknown on-chain chain with reveals left: someone else's chain (or a
  // lost chain file). Never overwrite it — we cannot reveal for it, and
  // replacing it mid-flight would break pending entries. Alert + wait.
  // If it is exhausted (revealsLeft == 0) the owner may commit ours.
  if (s.unknownChain && !(s.revealsLeft !== null && s.revealsLeft <= 0)) {
    return { generate: false, ownerCommit: false, reason: 'unknown-onchain-chain' };
  }

  const needNow = noChain || exhausted || (s.unknownChain && s.revealsLeft <= 0);

  if (needNow) {
    return {
      generate: !s.hasPreparedChain,
      ownerCommit: !s.preparedQueued,
      reason: noChain ? 'no-active-chain' : 'chain-exhausted',
    };
  }

  if (low) {
    if (s.unknownNextChain) {
      // A next chain we don't own is already queued; committing ours would
      // bounce with E_NEXT_CHAIN_SET. Owner must force-rotate (which now
      // also drops the queued next chain) once nothing is pending.
      return { generate: false, ownerCommit: false, reason: 'unknown-next-chain-queued' };
    }
    if (!s.hasPreparedChain) {
      return { generate: true, ownerCommit: true, reason: 'low-reveals-owner-commit' };
    }
    if (s.preparedQueued) {
      return { generate: false, ownerCommit: false, reason: 'next-already-committed' };
    }
    return { generate: false, ownerCommit: true, reason: 'low-reveals-owner-commit' };
  }

  return { generate: false, ownerCommit: false, reason: 'healthy' };
}

/**
 * Decide whether to reveal this cycle.
 * @param {object} s
 * @param {number} s.pendingCount
 * @param {boolean} s.hasActiveChain
 * @param {number|null} s.revealsLeft
 * @returns {{reveal: boolean, reason: string}}
 */
export function decideReveal(s) {
  if (s.pendingCount <= 0) return { reveal: false, reason: 'no-pending' };
  if (!s.hasActiveChain) return { reveal: false, reason: 'no-active-chain' };
  if (s.revealsLeft !== null && s.revealsLeft <= 0) {
    return { reveal: false, reason: 'chain-exhausted' };
  }
  return { reveal: true, reason: 'pending-waiting' };
}

/**
 * How long to sleep before the next poll cycle.
 *
 * Period-based, not sleep-after-work: the target is a poll *period*
 * (idle `pollMs`, or `fastPollMs` while hot), so a cycle that itself
 * took 800ms of RPC sleeps 800ms less. Sleeping the full interval
 * after every cycle quietly stretches the real period by the cycle
 * time. A floor keeps a slow/overrunning cycle from busy-looping —
 * the RPC gate in ton.mjs still spaces every request regardless.
 *
 * "Hot" = a pending entry was seen or a reveal/commit happened within
 * `hotWindowMs`: the next round from a player who is actively playing
 * is detected at the fast period instead of waiting out the idle one.
 *
 * @param {object} s
 * @param {number} s.pollMs idle poll period
 * @param {number} [s.fastPollMs] hot poll period (defaults to pollMs)
 * @param {number} [s.hotWindowMs] how long activity keeps the loop hot
 * @param {number|null} [s.lastActivityAt] ms epoch of last pending/reveal
 * @param {number} s.now ms epoch
 * @param {number} [s.cycleMs] how long the just-finished cycle took
 * @returns {number} ms to sleep before the next cycle
 */
export function pollDelayMs(s) {
  const hot =
    s.lastActivityAt != null &&
    s.hotWindowMs > 0 &&
    s.now - s.lastActivityAt < s.hotWindowMs;
  const period = hot ? Math.min(s.fastPollMs ?? s.pollMs, s.pollMs) : s.pollMs;
  return Math.max(250, period - (s.cycleMs ?? 0));
}
