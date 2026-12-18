// ============================================================================
// chain.mjs — hash-chain generation / verification for the Riser TON keeper.
//
// *** THE HASH DEFINITION LIVES HERE AND NOWHERE ELSE. ***
// If the house contract's hash ever changes, change `hashValue` below (and
// nothing else in this service) so keeper and contract agree again.
//
// HASH DEFINITION (matches CovenantHouse.tolk v4 `chainHash` exactly):
//
//     H(x) = hash(cell(x:uint256))
//
// the TON cell representation hash of a cell holding only the uint256 x,
// i.e. in Tolk:  beginCell().storeUint(x, 256).endCell().hash()
// This is NOT plain SHA-256 of the 32 bytes (TVM SHA256U) — verified
// against the contract source on 2026-12-18. For this fixed cell shape
// (256 bits, no refs) the representation hash reduces to
// sha256(0x00 || 0x40 || bytes32(x)) — descriptor bytes d1=0x00 (no refs,
// level 0), d2=0x40 (256 bits) — which hashValue implements directly so
// this module stays dependency-free. A unit test cross-checks it against
// @ton/core's beginCell().storeUint(x,256).endCell().hash().
//
// CHAIN CONSTRUCTION (classic Lamport hash chain, generated backwards):
//
//     x_N     = crypto.randomBytes(32)          // secret terminal value
//     x_{i}   = H(x_{i+1})   for i = N-1 .. 0
//     commitment_0 = x_0                        // published via CommitChain
//     reveals, in order: x_1, x_2, ..., x_N     // N reveals total
//
// The contract checks H(reveal) == currentCommitment, then sets
// currentCommitment = reveal. So after k reveals the on-chain commitment
// is x_k and revealsLeft = N - k. Each reveal was fixed before the chain
// was committed, i.e. before any game it settles was played — the keeper
// cannot choose or bias a reveal after seeing a bet. The keeper's only
// power is withholding a reveal (liveness), never changing the outcome.
//
// SECURITY: unrevealed links are secret. Anyone holding them can predict
// every future settlement. Never log a reveal before it is confirmed
// on-chain (this service never logs reveal values at all), and keep the
// chain file encrypted at rest (see store.mjs).
// ============================================================================

import { createHash, randomBytes } from 'node:crypto';

export const HASH_DEFINITION =
  'H(x) = hash(cell(x:uint256))  [TON cell representation hash, matches CovenantHouse.tolk chainHash]';

/**
 * The one and only hash function. Input/output: 32-byte Buffers.
 * @param {Buffer} value32
 * @returns {Buffer} 32-byte hash
 */
// Cell descriptors for a 256-bit, ref-less cell: d1 = 0x00, d2 = 0x40.
const CELL_DESCRIPTORS = Buffer.from([0x00, 0x40]);

export function hashValue(value32) {
  if (!Buffer.isBuffer(value32) || value32.length !== 32) {
    throw new Error('hashValue expects a 32-byte Buffer');
  }
  return createHash('sha256')
    .update(CELL_DESCRIPTORS)
    .update(value32)
    .digest();
}

/**
 * Generate a fresh hash chain.
 *
 * @param {number} length number of reveals (links), e.g. 50000
 * @param {Buffer} [terminal] secret terminal value x_N; random if omitted.
 *   Only pass this in tests — production must use crypto randomness.
 * @returns {{ commitment: Buffer, reveals: Buffer[], total: number }}
 *   commitment = x_0 (public, sent in CommitChain);
 *   reveals[i] = x_{i+1}, revealed strictly in array order.
 */
export function generateChain(length, terminal) {
  if (!Number.isInteger(length) || length < 1) {
    throw new Error('chain length must be a positive integer');
  }
  const xN = terminal ?? randomBytes(32);
  if (!Buffer.isBuffer(xN) || xN.length !== 32) {
    throw new Error('terminal must be a 32-byte Buffer');
  }
  // Build backwards: xs[N] = terminal, xs[i] = H(xs[i+1]).
  const xs = new Array(length + 1);
  xs[length] = Buffer.from(xN);
  for (let i = length - 1; i >= 0; i--) {
    xs[i] = hashValue(xs[i + 1]);
  }
  return {
    commitment: xs[0],
    reveals: xs.slice(1), // x_1 .. x_N in reveal order
    total: length,
  };
}

/**
 * Verify a whole chain: H(reveals[0]) == commitment and
 * H(reveals[i]) == reveals[i-1] for i >= 1.
 * @param {{commitment: Buffer, reveals: Buffer[]}} chain
 * @returns {boolean}
 */
export function verifyChain(chain) {
  const { commitment, reveals } = chain;
  if (!Buffer.isBuffer(commitment) || commitment.length !== 32) return false;
  if (!Array.isArray(reveals) || reveals.length < 1) return false;
  let prev = commitment;
  for (const reveal of reveals) {
    if (!Buffer.isBuffer(reveal) || reveal.length !== 32) return false;
    if (!hashValue(reveal).equals(prev)) return false;
    prev = reveal;
  }
  return true;
}

/**
 * Restart recovery / position finding: given the on-chain current
 * commitment, find where we are in a stored chain.
 *
 *   current == commitment (x_0)   -> next reveal index 0,        left = N
 *   current == reveals[i] (x_i+1) -> next reveal index i + 1,    left = N-i-1
 *   current == reveals[N-1] (x_N) -> next reveal index N,        left = 0
 *   anything else                 -> -1 (unknown chain — do not reveal)
 *
 * @param {{commitment: Buffer, reveals: Buffer[]}} chain
 * @param {Buffer} currentCommitment on-chain commitment (32 bytes)
 * @returns {number} next reveal index, or -1 if not part of this chain
 */
/**
 * Commitment index map for a chain: hex(commitment) -> next reveal index.
 *   hex(x_0) -> 0, hex(reveals[i] = x_{i+1}) -> i + 1.
 * Built once per chain object and cached in a WeakMap, so position
 * finding is O(1) per poll even at the v4 default length of 50,000
 * (a linear scan per poll per stored chain would not be). The persisted
 * representation is unchanged — the map is derived, never stored.
 * Chain objects are treated as immutable once built/loaded (the keeper
 * prunes by dropping the whole entry, never by mutating reveals).
 *
 * @param {{commitment: Buffer, reveals: Buffer[]}} chain
 * @returns {Map<string, number>}
 */
const commitmentIndexCache = new WeakMap();

export function buildCommitmentIndex(chain) {
  let index = commitmentIndexCache.get(chain);
  if (index) return index;
  index = new Map();
  index.set(chain.commitment.toString('hex'), 0);
  for (let i = 0; i < chain.reveals.length; i++) {
    index.set(chain.reveals[i].toString('hex'), i + 1);
  }
  commitmentIndexCache.set(chain, index);
  return index;
}

export function findNextIndex(chain, currentCommitment) {
  if (!Buffer.isBuffer(currentCommitment) || currentCommitment.length !== 32) {
    return -1;
  }
  const idx = buildCommitmentIndex(chain).get(currentCommitment.toString('hex'));
  return idx === undefined ? -1 : idx;
}

/** Reveals remaining when the next reveal index is `nextIndex`. */
export function revealsLeft(chain, nextIndex) {
  return chain.reveals.length - nextIndex;
}

// --- hex (de)serialisation for the encrypted store -------------------------

export function chainToJSON(chain) {
  return {
    commitmentHex: chain.commitment.toString('hex'),
    revealsHex: chain.reveals.map((r) => r.toString('hex')),
    total: chain.reveals.length,
  };
}

export function chainFromJSON(json) {
  const commitment = Buffer.from(json.commitmentHex, 'hex');
  const reveals = json.revealsHex.map((h) => Buffer.from(h, 'hex'));
  if (commitment.length !== 32 || reveals.some((r) => r.length !== 32)) {
    throw new Error('stored chain has malformed 32-byte values');
  }
  if (json.total !== undefined && json.total !== reveals.length) {
    throw new Error('stored chain total does not match reveals length');
  }
  return { commitment, reveals, total: reveals.length };
}

/** uint256 bigint -> 32-byte big-endian Buffer (for getter results). */
export function bigintToBytes32(value) {
  const hex = BigInt(value).toString(16).padStart(64, '0');
  if (hex.length > 64) throw new Error('value does not fit in uint256');
  return Buffer.from(hex, 'hex');
}

/** 32-byte Buffer -> uint256 bigint (for message bodies). */
export function bytes32ToBigint(buf) {
  return BigInt('0x' + buf.toString('hex'));
}
