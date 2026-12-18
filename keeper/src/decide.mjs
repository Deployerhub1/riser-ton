// decide.mjs — pure decision logic for chain rotation / committing.
// No I/O, no @ton imports: unit-tested directly.
//
// Contract interface (CovenantHouse.tolk v3):
//   CommitChain op 0x52495309 { commitment: uint256, reveals: uint32 }
//   Reveal      op 0x5249530A { nonce: uint64, reveal: uint256 }  keeper-only,
//               settles the oldest pending game FIFO; contract checks
//               H(reveal) == currentCommitment (see chain.mjs for H).
//
// CONTRACT RULES (verified against CovenantHouse.tolk v3, 2026-12-18):
//  A1. CommitChain (owner-or-keeper): if no active chain with links left
//      AND no round pending, the new chain becomes ACTIVE immediately;
//      otherwise it is stored as the NEXT chain (rejected with
//      E_NEXT_CHAIN_SET if a next chain is already stored — no silent
//      overwrite). The next chain activates automatically in the
//      Reveal/TimeoutSettle that exhausts the current chain with no
//      rounds left pending. So committing early is always safe: it can
//      never replace a live chain. (Owner-only `force` bit replaces the
//      active chain when nothing is pending — lost-secret recovery; this
//      keeper never sends force.)
//  A2. Play requires revealsLeft > pendingCount: every pending round owns
//      a reserved link, so reveals never run out mid-round and pending
//      rounds cannot exist without an active chain.
//  A3. Reveal (keeper-only) must name the head (oldest) pending nonce and
//      H(reveal) == commitment, else rejected WITHOUT consuming the link.
//      TimeoutSettle (anyone, after 600s) pays the round's max payout and
//      also does not consume the link. This keeper advances its local
//      index only after seeing the on-chain commitment become the reveal
//      it sent, so a timed-out/rejected reveal reuses the same link.

/**
 * Decide what to do about chain supply this cycle.
 *
 * @param {object} s
 * @param {boolean} s.hasActiveChain   on-chain commitment matches a stored chain
 * @param {boolean} s.unknownChain     on-chain commitment matches NO stored chain
 * @param {number|null} s.revealsLeft  reveals left on active chain (null if unknown)
 * @param {number} s.pendingCount      known pending games
 * @param {boolean} s.hasPreparedChain a generated+persisted next chain exists
 * @param {boolean} s.preparedCommitSent commit already sent/confirmed queued
 * @param {boolean} [s.unknownNextChain] a next chain we don't own is queued
 * @param {number} s.rotateBelow       rotation threshold
 * @returns {{generate: boolean, commit: boolean, reason: string}}
 */
export function decideChainSupply(s) {
  const exhausted = s.hasActiveChain && s.revealsLeft !== null && s.revealsLeft <= 0;
  const noChain = !s.hasActiveChain && !s.unknownChain;
  const low =
    s.hasActiveChain && s.revealsLeft !== null && s.revealsLeft < s.rotateBelow;

  // Unknown on-chain chain with reveals left: someone else's chain (or a
  // lost chain file). Never overwrite it — we cannot reveal for it, and
  // replacing it mid-flight would break pending games. Alert + wait.
  // If it is exhausted (revealsLeft == 0) we may commit ours.
  if (s.unknownChain && !(s.revealsLeft !== null && s.revealsLeft <= 0)) {
    return { generate: false, commit: false, reason: 'unknown-onchain-chain' };
  }

  const needNow = noChain || exhausted || (s.unknownChain && s.revealsLeft <= 0);

  if (needNow) {
    // No usable chain: generate if needed, commit immediately (even with
    // pending games — settling them is impossible otherwise).
    return {
      generate: !s.hasPreparedChain,
      commit: true,
      reason: noChain ? 'no-active-chain' : 'chain-exhausted',
    };
  }

  if (low) {
    if (s.unknownNextChain) {
      // A next chain we don't own is already queued; committing ours would
      // bounce with E_NEXT_CHAIN_SET. Wait for it to activate (then it
      // becomes the unknown active chain) or for owner intervention.
      return { generate: false, commit: false, reason: 'unknown-next-chain-queued' };
    }
    if (!s.hasPreparedChain) {
      // Generate + persist, then commit: queue semantics make early commit
      // safe even with rounds pending (A1).
      return { generate: true, commit: true, reason: 'low-reveals-commit' };
    }
    if (s.preparedCommitSent) {
      // Next chain already committed/queued — nothing to do until it
      // activates (sync promotes it when the commitment switches).
      return { generate: false, commit: false, reason: 'next-already-committed' };
    }
    return { generate: false, commit: true, reason: 'low-reveals-commit' };
  }

  return { generate: false, commit: false, reason: 'healthy' };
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
