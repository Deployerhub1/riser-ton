// ton.mjs — TON access: RPC client, W5 keeper wallet, house getters,
// CommitChain / Reveal message builders and sending.
//
// Contract interface (CovenantHouse.tolk v3, verified 2026-12-18):
//   CommitChain op 0x52495309 { commitment: uint256, reveals: uint32 }
//     owner-or-keeper; queues as next chain if one is live
//   Reveal      op 0x5249530A { nonce: uint64, reveal: uint256 }
//     keeper-only; nonce = headNonce (oldest pending)
//   TimeoutSettle 0x5249530B / SetKeeper 0x5249530C (owner; not sent here)
// Getters: chainData() primary (see getChainData), keeper() for mismatch
// warnings, chainCommitment()/revealsLeft()/nonce()/pendingOf(q) fallbacks.
// Missing getters return null; RPC failures throw (see runGetter).

import { Address, beginCell, internal, SendMode, toNano } from '@ton/core';
import { TonClient, WalletContractV5R1 } from '@ton/ton';
import { mnemonicToPrivateKey } from '@ton/crypto';
import { bigintToBytes32, bytes32ToBigint } from './chain.mjs';
import { log } from './log.mjs';

export const OP = {
  CommitChain: 0x52495309, // owner-or-keeper; queues as next chain if one is live
  Reveal: 0x5249530a, // keeper-only; settles oldest pending (headNonce)
  TimeoutSettle: 0x5249530b, // anyone, after 600s; link NOT consumed
  SetKeeper: 0x5249530c, // owner-only; keeper initially = owner at deploy
};

/** CommitChain body: op(32) || commitment(uint256) || reveals(uint32). */
export function buildCommitChainBody(commitment32, reveals) {
  return beginCell()
    .storeUint(OP.CommitChain, 32)
    .storeUint(bytes32ToBigint(commitment32), 256)
    .storeUint(reveals, 32)
    .endCell();
}

/** Reveal body: op(32) || nonce(uint64) || reveal(uint256). */
export function buildRevealBody(nonce, reveal32) {
  return beginCell()
    .storeUint(OP.Reveal, 32)
    .storeUint(BigInt(nonce), 64)
    .storeUint(bytes32ToBigint(reveal32), 256)
    .endCell();
}

export function createClient(config) {
  return new TonClient({
    endpoint: config.rpcEndpoint,
    apiKey: config.toncenterApiKey ?? undefined,
  });
}

/**
 * Build the keeper W5 wallet from the env mnemonic.
 * ⚠️ Dedicated low-balance bot wallet only — see config.mjs warning.
 * Returns { wallet, opened, secretKey, address } — secretKey stays in
 * memory, is never logged or persisted.
 */
export async function createKeeperWallet(client, config) {
  const keyPair = await mnemonicToPrivateKey(config.mnemonic);
  const wallet = WalletContractV5R1.create({
    publicKey: keyPair.publicKey,
    walletId: {
      networkGlobalId: config.network === 'mainnet' ? -239 : -3,
      context: { walletVersion: 'v5r1', workchain: 0, subwalletNumber: 0 },
    },
  });
  return {
    wallet,
    opened: client.open(wallet),
    secretKey: keyPair.secretKey,
    address: wallet.address,
  };
}

export function friendlyAddress(address, network) {
  return address.toString({
    bounceable: false,
    testOnly: network === 'testnet',
  });
}

// --- getters ---------------------------------------------------------------
// Each returns null ONLY when the getter does not exist on the contract
// (non-zero exit code). RPC/HTTP failures (429 rate limit, network) THROW:
// treating a rate-limited chainCommitment read as "getter missing" would
// drop the keeper into degraded local tracking on stale data. Callers
// distinguish "no chain" (commitment == 0) from "getter unavailable" (null).
//
// Missing getters are cached for 5 minutes to save RPC quota (toncenter's
// free tier rate-limits hard — set TONCENTER_API_KEY or your own RPC).

const MISSING_CACHE_MS = 5 * 60 * 1000;
const missingGetters = new WeakMap(); // client -> Map<name, timestamp>

async function runGetter(client, house, name, stack = []) {
  let missing = missingGetters.get(client);
  if (missing?.has(name) && Date.now() - missing.get(name) < MISSING_CACHE_MS) {
    return null;
  }
  const res = await client.runMethodWithError(house, name, stack);
  if (res.exit_code !== 0) {
    if (!missing) {
      missing = new Map();
      missingGetters.set(client, missing);
    }
    missing.set(name, Date.now());
    return null;
  }
  return res.stack;
}

export async function getNonce(client, house) {
  const stack = await runGetter(client, house, 'nonce');
  if (stack === null) throw new Error('house nonce() getter unavailable');
  return stack.readBigNumber();
}

/** @returns {Promise<Buffer|null>} 32-byte commitment, zero buffer = no chain, null = getter unavailable */
export async function getChainCommitment(client, house) {
  const stack = await runGetter(client, house, 'chainCommitment');
  return stack === null ? null : bigintToBytes32(stack.readBigNumber());
}

/**
 * chainData() -> (active, commitment, revealsLeft, totalReveals,
 *                 nextSet, nextCommitment, nextReveals, pendingCount, headNonce)
 * One call for the whole sync; preferred over individual getters.
 * @returns {Promise<object|null>} null if getter unavailable
 */
export async function getChainData(client, house) {
  const stack = await runGetter(client, house, 'chainData');
  if (stack === null) return null;
  const active = stack.readBoolean();
  const commitment = bigintToBytes32(stack.readBigNumber());
  const revealsLeft = Number(stack.readBigNumber());
  const totalReveals = Number(stack.readBigNumber());
  const nextSet = stack.readBoolean();
  const nextCommitment = bigintToBytes32(stack.readBigNumber());
  const nextReveals = Number(stack.readBigNumber());
  const pendingCount = Number(stack.readBigNumber());
  const headNonce = stack.readBigNumber();
  return {
    active,
    commitment,
    revealsLeft,
    totalReveals,
    nextSet,
    nextCommitment,
    nextReveals,
    pendingCount,
    headNonce,
  };
}

/** @returns {Promise<number|null>} */
export async function getRevealsLeft(client, house) {
  const stack = await runGetter(client, house, 'revealsLeft');
  return stack === null ? null : Number(stack.readBigNumber());
}

/** @returns {Promise<Address|null>} keeper address if getter exists */
export async function getKeeperAddress(client, house) {
  const stack = await runGetter(client, house, 'keeper');
  if (stack === null) return null;
  // Tolerate both `address` and `(bool, address?)` shapes.
  const first = stack.peek();
  if (first?.type === 'int') {
    const set = stack.readBoolean();
    if (!set) return null;
    return stack.readAddressOpt();
  }
  return stack.readAddressOpt();
}

/**
 * Is game `queryId` still pending? pendingOf returns (bool, ...) in the
 * current contract; only the first field is read so extra fields are fine.
 * @returns {Promise<boolean|null>} null if getter unavailable
 */
export async function getPending(client, house, queryId) {
  const stack = await runGetter(client, house, 'pendingOf', [
    { type: 'int', value: BigInt(queryId) },
  ]);
  return stack === null ? null : stack.readBoolean();
}

// --- sending ---------------------------------------------------------------

/**
 * Send one internal message from the keeper wallet to the house.
 * Fetches a fresh seqno each time (keeper sends are infrequent and strictly
 * sequential — one in flight at a time, confirmed before the next).
 */
export async function sendToHouse(client, keeper, config, body) {
  const house = Address.parse(config.houseAddress);
  const seqno = await keeper.opened.getSeqno();
  await keeper.opened.sendTransfer({
    seqno,
    secretKey: keeper.secretKey,
    sendMode: SendMode.PAY_GAS_SEPARATELY,
    messages: [
      internal({
        to: house,
        value: toNano(String(config.msgValueTon)),
        bounce: true, // failed commit/reveal returns the float
        body,
      }),
    ],
  });
  return { seqno };
}

export async function getKeeperBalanceTon(client, keeper) {
  const nano = await client.getBalance(keeper.address);
  return Number(nano) / 1e9;
}

export function warnIfKeeperMismatch(onChainKeeper, ourAddress, network) {
  if (onChainKeeper && !onChainKeeper.equals(ourAddress)) {
    log.warn('house keeper address does not match this wallet — reveals will be rejected; run SetKeeper on the house desk', {
      onChainKeeper: friendlyAddress(onChainKeeper, network),
      ourWallet: friendlyAddress(ourAddress, network),
    });
    return true;
  }
  return false;
}
