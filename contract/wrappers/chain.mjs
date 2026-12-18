// CovenantHouse v4 hash-chain reference helpers (keeper + frontend).
// These MUST match contracts/CovenantHouse.tolk exactly:
//
//   H(x) = hash(cell(x:uint256))
//   beta = hash(cell(reveal:uint256, playerSeed:uint256, player:address,
//                    nonce:uint64, game:uint8, choice:uint16))
//          one cell, fields in exactly that order, no refs.
//
// Chain links link1..linkN satisfy H(link(i+1)) == link(i). The keeper
// commits commitment = H(link1), reveals = N, then reveals link1, link2,
// ... in order. Keep the unrevealed links secret: anyone who learns the
// next link early can compute beta for a round once the playerSeed is
// known (the seed is public at Play), so the keeper must reveal promptly
// and never reuse a chain.
import { beginCell } from '@ton/core';
import { randomBytes } from 'node:crypto';

const toBigInt = (buf) => BigInt('0x' + buf.toString('hex'));

/** H(x): hash of the single-field cell (x:uint256), as bigint. */
export function chainHash(x) {
  return toBigInt(beginCell().storeUint(x, 256).endCell().hash());
}

/**
 * Build a fresh chain of `length` links.
 * Returns { commitment, reveals } where reveals[0] is revealed first.
 * `tailSecret` (bigint) is only for deterministic tests — in production
 * omit it so the tail is 32 fresh random bytes. Store `reveals` in the
 * keeper's secret store; only `commitment` goes on-chain (CommitChain).
 */
export function buildChain(length, tailSecret = null) {
  if (!Number.isInteger(length) || length <= 0) {
    throw new Error('chain length must be a positive integer');
  }
  let cur = tailSecret ?? toBigInt(randomBytes(32));
  const reveals = [];
  for (let i = 0; i < length; i++) {
    reveals.unshift(cur);
    cur = chainHash(cur);
  }
  return { commitment: cur, reveals };
}

/** Fresh random playerSeed:uint256 for a Play message. */
export function randomPlayerSeed() {
  return toBigInt(randomBytes(32));
}

/**
 * beta for a settled round, exactly as the contract computes it.
 * player: Address; nonce/game/choice: number|bigint; reveal/playerSeed: bigint.
 */
export function betaFor({ reveal, playerSeed, player, nonce, game, choice }) {
  return toBigInt(
    beginCell()
      .storeUint(reveal, 256)
      .storeUint(playerSeed, 256)
      .storeAddress(player)
      .storeUint(nonce, 64)
      .storeUint(game, 8)
      .storeUint(choice, 16)
      .endCell()
      .hash(),
  );
}

/**
 * v4 session step beta, exactly as the contract computes it.
 * player: Address; sessionId/step/game/action/arg: number|bigint.
 * playerSeed must be FRESH for every start/action.
 */
export function sessionBetaFor({ reveal, playerSeed, player, sessionId, step, game, action, arg }) {
  return toBigInt(
    beginCell()
      .storeUint(reveal, 256)
      .storeUint(playerSeed, 256)
      .storeAddress(player)
      .storeUint(sessionId, 64)
      .storeUint(step, 32)
      .storeUint(game, 8)
      .storeUint(action, 8)
      .storeUint(arg, 16)
      .endCell()
      .hash(),
  );
}

/** v4 lottery draw beta: hash(cell(reveal, round, totalScrolls)). */
export function lotteryBetaFor({ reveal, round, totalScrolls }) {
  return toBigInt(
    beginCell()
      .storeUint(reveal, 256)
      .storeUint(round, 64)
      .storeUint(totalScrolls, 64)
      .endCell()
      .hash(),
  );
}
