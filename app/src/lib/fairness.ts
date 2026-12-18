import { Address, beginCell } from "@ton/core";

/**
 * Hash-chain fairness, checked in the browser. Definitions match the
 * house contract exactly (CovenantHouse.tolk, wrappers/opcodes.ts):
 *
 *   H(x) = hash(cell(x:uint256))     TON cell representation hash
 *   beta = hash(cell(reveal:uint256, playerSeed:uint256,
 *                    player:address, nonce:uint64,
 *                    game:uint8, choice:uint16))
 *
 * The keeper commits H(first link) up front and reveals links in
 * order; the contract only settles a round when H(reveal) equals the
 * commitment on-chain, then the commitment becomes that reveal. The
 * player's seed, made fresh in this browser for every round, mixes
 * into the beta, so neither side alone controls the result.
 */

/** A fresh player seed for one round: 256 bits from the browser. */
export function randomPlayerSeed(): bigint {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let seed = 0n;
  for (const byte of bytes) seed = (seed << 8n) | BigInt(byte);
  return seed;
}

export function uint256Hex(value: bigint): string {
  return value.toString(16).padStart(64, "0");
}

export function parseUint256Hex(text: string | null | undefined): bigint | null {
  if (!text || !/^[0-9a-fA-F]{1,64}$/.test(text.trim())) return null;
  return BigInt(`0x${text.trim()}`);
}

export function shortHex(text: string | null | undefined): string {
  if (!text) return "not captured";
  return text.length > 20 ? `${text.slice(0, 10)}…${text.slice(-8)}` : text;
}

/** H(x): the cell hash of a cell holding x as uint256. */
export function chainHash(x: bigint): bigint {
  const cell = beginCell().storeUint(x, 256).endCell();
  return BigInt(`0x${cell.hash().toString("hex")}`);
}

export function chainHashHex(x: bigint): string {
  return uint256Hex(chainHash(x));
}

/** The beta the house drew the round from, recomputed exactly. */
export function deriveBeta(
  reveal: bigint,
  playerSeed: bigint,
  player: Address,
  nonce: bigint,
  game: bigint,
  choice: bigint,
): bigint {
  const cell = beginCell()
    .storeUint(reveal, 256)
    .storeUint(playerSeed, 256)
    .storeAddress(player)
    .storeUint(nonce, 64)
    .storeUint(game, 8)
    .storeUint(choice, 16)
    .endCell();
  return BigInt(`0x${cell.hash().toString("hex")}`);
}

/** True when hashing the reveal gives back the commitment from before it. */
export function checkReveal(commitment: bigint, reveal: bigint): boolean {
  return chainHash(reveal) === commitment;
}

/** True when the beta is exactly the reveal + seed + round details hash. */
export function checkBeta(
  beta: bigint,
  reveal: bigint,
  playerSeed: bigint,
  player: Address,
  nonce: bigint,
  game: bigint,
  choice: bigint,
): boolean {
  return deriveBeta(reveal, playerSeed, player, nonce, game, choice) === beta;
}

/**
 * Session step beta (v4): hash(cell(reveal, playerSeed, player,
 * sessionId:uint64, step:uint32, game:uint8, action:uint8, arg:uint16)).
 * Each step's cards/tiles draw from this beta alone, so a reveal can
 * never be replayed into a later step.
 */
export function deriveSessionBeta(
  reveal: bigint,
  playerSeed: bigint,
  player: Address,
  sessionId: bigint,
  step: bigint,
  game: bigint,
  action: bigint,
  arg: bigint,
): bigint {
  const cell = beginCell()
    .storeUint(reveal, 256)
    .storeUint(playerSeed, 256)
    .storeAddress(player)
    .storeUint(sessionId, 64)
    .storeUint(step, 32)
    .storeUint(game, 8)
    .storeUint(action, 8)
    .storeUint(arg, 16)
    .endCell();
  return BigInt(`0x${cell.hash().toString("hex")}`);
}

export function checkSessionBeta(
  beta: bigint,
  reveal: bigint,
  playerSeed: bigint,
  player: Address,
  sessionId: bigint,
  step: bigint,
  game: bigint,
  action: bigint,
  arg: bigint,
): boolean {
  return deriveSessionBeta(reveal, playerSeed, player, sessionId, step, game, action, arg) === beta;
}
