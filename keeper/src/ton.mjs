// ton.mjs — TON access: RPC client, W5 keeper wallet, house getters,
// CommitChain / Reveal message builders and sending.
//
// Contract interface (CovenantHouse.tolk v4, verified 2026-12-18):
//   CommitChain op 0x52495309 { commitment: uint256, reveals: uint32 }
//     OWNER-only; keeper never sends it (prepares + exposes commitment)
//   Reveal      op 0x5249530A { nonce: uint64, reveal: uint256 }
//     keeper-only; nonce = headNonce (oldest pending entry, any kind);
//     attach >= 0.02 TON (poker showdowns need ~0.013 TON of gas)
//   TimeoutSettle 0x5249530B / SetKeeper 0x5249530C (owner; not sent here)
// Pending entries (v4) share one FIFO queue, tagged by kind:
//   0 single (Play round) · 1 session step · 2 lottery draw
// Getters: chainData() primary (see getChainData), keeper() for mismatch
// warnings, chainCommitment()/revealsLeft()/nonce()/pendingOf(q) fallbacks.
// Missing getters return null; RPC failures throw (see runGetter).

import { Address, beginCell, internal, SendMode, toNano } from '@ton/core';
import { TonClient, WalletContractV5R1 } from '@ton/ton';
import { mnemonicToPrivateKey } from '@ton/crypto';
import { bigintToBytes32, bytes32ToBigint } from './chain.mjs';
import { MIN_MSG_VALUE_TON } from './config.mjs';
import { log } from './log.mjs';

export const OP = {
  CommitChain: 0x52495309, // OWNER-only; keeper never sends it (prepares + exposes commitment)
  Reveal: 0x5249530a, // keeper-only; settles oldest pending (headNonce)
  TimeoutSettle: 0x5249530b, // anyone, after 600s; link NOT consumed
  SetKeeper: 0x5249530c, // owner-only; keeper initially = owner at deploy
};

/** Pending-queue entry kinds (pendingOf `kind` field, v4). */
export const PENDING_KIND = { Single: 0, Session: 1, Lottery: 2 };

const PENDING_KIND_NAMES = ['single', 'session', 'lottery'];

/** 'single' | 'session' | 'lottery' | 'unknown-<kind>' for future kinds. */
export function pendingKindName(kind) {
  return PENDING_KIND_NAMES[kind] ?? `unknown-${kind}`;
}

/**
 * What a missed 600s deadline costs, by kind — for logs/warnings only.
 * The keeper reveals every kind the same way (FIFO, one link each);
 * TimeoutSettle itself is never sent by this service.
 */
export function pendingTimeoutConsequence(kind) {
  switch (kind) {
    case PENDING_KIND.Single:
      return 'TimeoutSettle pays the round max payout to the player; link not consumed';
    case PENDING_KIND.Session:
      return 'TimeoutSettle pays the session reserved max payout to the player; link not consumed';
    case PENDING_KIND.Lottery:
      return 'TimeoutSettle reopens the lottery round (entries and pot intact); link not consumed';
    default:
      return 'TimeoutSettle settles the entry without consuming the link';
  }
}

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

// Public RPC tiers (toncenter/onfinality without a key) allow ~1 req/s per
// IP, and Railway egress IPs are shared — unthrottled bursts 429 instantly
// and the keeper can never commit/reveal (that was a real outage). So
// serialize every HTTP request through a min-interval gate and retry
// 429/5xx with backoff inside the adapter, so a rate-limited call
// eventually lands instead of failing the whole cycle.
//
// The gate interval comes from config (KEEPER_RPC_MIN_INTERVAL_MS,
// default 1200ms on public tiers, 250ms with a toncenter API key —
// see config.mjs). Latency work must cut the *number* of requests on
// the reveal path, never remove this gate: at 1200ms spacing the
// keeper stays at ~0.83 req/s worst-case, under the public ceiling.
function makeThrottledAdapter(minIntervalMs) {
  let rpcChain = Promise.resolve();
  let rpcLastStart = 0;
  return function throttledAdapter(config) {
    const run = async () => {
      const wait = rpcLastStart + minIntervalMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      rpcLastStart = Date.now();
      let lastErr;
      for (let attempt = 0; attempt < 6; attempt++) {
        try {
          const res = await fetch(config.url, {
            method: (config.method ?? 'post').toUpperCase(),
            headers: config.headers ?? {},
            body: config.data,
          });
          const text = await res.text();
          let data;
          try { data = JSON.parse(text); } catch { data = text; }
          if (res.status === 429 || res.status >= 500) {
            lastErr = new Error(`Request failed with status code ${res.status}`);
            lastErr.response = { status: res.status, data };
            // Honour Retry-After when the provider sends one (seconds),
            // capped so a bogus header cannot stall reveals for minutes;
            // otherwise the proven 5s/10s/15s… backoff. Never retry a
            // 429 sooner than 5s — that is what turned rate limits into
            // a permanent outage before.
            const retryAfterSec = Number(res.headers?.get?.('retry-after'));
            const backoffMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
              ? Math.min(30000, Math.max(5000, retryAfterSec * 1000))
              : 5000 * (attempt + 1);
            if (attempt < 5) await new Promise((r) => setTimeout(r, backoffMs));
            rpcLastStart = Date.now();
            continue;
          }
          if (res.status >= 400) {
            const err = new Error(`Request failed with status code ${res.status}`);
            err.response = { status: res.status, data };
            throw err;
          }
          return { data, status: res.status, statusText: res.statusText, headers: {}, config };
        } catch (err) {
          if (err.response) throw err;
          lastErr = err;
          await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
          rpcLastStart = Date.now();
        }
      }
      throw lastErr;
    };
    const result = rpcChain.then(run, run);
    rpcChain = result.catch(() => {});
    return result;
  };
}

export function createClient(config, endpointOverride) {
  const endpoint = endpointOverride || config.rpcEndpoint;
  // Never send the toncenter API key to a non-toncenter endpoint (e.g. the
  // independent verify RPC): it would hand the key to that provider.
  let host = '';
  try { host = new URL(endpoint).hostname; } catch { /* no key */ }
  const apiKey = /(^|\.)toncenter\.com$/.test(host)
    ? (config.toncenterApiKey ?? undefined)
    : undefined;
  return new TonClient({
    endpoint,
    apiKey,
    httpAdapter: makeThrottledAdapter(config.rpcMinIntervalMs ?? 1200),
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
  // Appended after headNonce in newer houses; absent on older ones.
  const paused = stack.remaining > 0 ? stack.readBoolean() : false;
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
    paused,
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
 * Parse a pendingOf stack (v4, exact stack order from wrappers/opcodes.ts):
 *   (found:bool, player:address?, stake:coins, game:uint8, choice:uint16,
 *    deadline:uint64, playerSeed:uint256, attached:coins, maxPayout:coins,
 *    linkIndex:uint32, kind:uint8, sessionId:uint64, action:uint8, arg:uint16)
 * kind 0 single / 1 session step / 2 lottery draw; sessionId/action/arg are
 * only meaningful for kind 1 (0 otherwise). deadline is unix seconds
 * (entry creation + 600). A not-found entry returns found:false with the
 * remaining fields zeroed, exactly as the contract returns them.
 *
 * Shorter stacks are tolerated field-by-field (missing tail fields take
 * zero defaults, kind defaults to single) so a pre-v4 house still parses;
 * a full v4 stack is always read in full.
 *
 * @param {import('@ton/core').TupleReader} stack
 * @param {bigint|number} [queryId] echoed back as `queryId` (bigint)
 */
export function parsePendingStack(stack, queryId) {
  const read = (fn, fallback) => (stack.remaining > 0 ? fn() : fallback);
  const found = read(() => stack.readBoolean(), false);
  const player = read(() => stack.readAddressOpt(), null);
  const stake = read(() => stack.readBigNumber(), 0n);
  const game = read(() => stack.readNumber(), 0);
  const choice = read(() => stack.readNumber(), 0);
  const deadline = read(() => stack.readBigNumber(), 0n);
  const playerSeed = read(() => stack.readBigNumber(), 0n);
  const attached = read(() => stack.readBigNumber(), 0n);
  const maxPayout = read(() => stack.readBigNumber(), 0n);
  const linkIndex = read(() => stack.readNumber(), 0);
  const kind = read(() => stack.readNumber(), PENDING_KIND.Single);
  const sessionId = read(() => stack.readBigNumber(), 0n);
  const action = read(() => stack.readNumber(), 0);
  const arg = read(() => stack.readNumber(), 0);
  return {
    queryId: queryId === undefined ? null : BigInt(queryId),
    found,
    player,
    stake,
    game,
    choice,
    deadline,
    playerSeed,
    attached,
    maxPayout,
    linkIndex,
    kind,
    kindName: pendingKindName(kind),
    sessionId,
    action,
    arg,
  };
}

/**
 * Full pending entry `queryId` (see parsePendingStack), or null if the
 * pendingOf getter is unavailable. RPC failures throw (see runGetter).
 * @returns {Promise<object|null>}
 */
export async function getPendingInfo(client, house, queryId) {
  const stack = await runGetter(client, house, 'pendingOf', [
    { type: 'int', value: BigInt(queryId) },
  ]);
  return stack === null ? null : parsePendingStack(stack, queryId);
}

/**
 * Is entry `queryId` still pending?
 * @returns {Promise<boolean|null>} null if getter unavailable
 */
export async function getPending(client, house, queryId) {
  const info = await getPendingInfo(client, house, queryId);
  return info === null ? null : info.found;
}

/** TimeoutSettle body: op(32) || queryId(uint64). Anyone, after deadline. */
export function buildTimeoutBody(queryId) {
  return beginCell()
    .storeUint(OP.TimeoutSettle, 32)
    .storeUint(BigInt(queryId), 64)
    .endCell();
}

// --- sending ---------------------------------------------------------------

/**
 * Seqno cache. The keeper wallet is a dedicated bot wallet that only
 * this process sends from, strictly one message in flight at a time,
 * so the next seqno is known locally after every successful send.
 * Fetching it fresh cost one extra gated RPC (≥1.2s on public tiers)
 * in front of every single reveal. The cache is short-lived and is
 * dropped on any send error and whenever a confirm times out (see
 * invalidateSeqno callers in keeper.mjs), so a wallet that was used
 * elsewhere, or a send whose fate is unknown, always re-reads the
 * real seqno before the next attempt.
 */
const SEQNO_CACHE_MS = 15 * 60 * 1000;

export function invalidateSeqno(keeper) {
  if (keeper) keeper._seqnoCache = null;
}

/**
 * Send one internal message from the keeper wallet to the house.
 * Sends are strictly sequential — one in flight at a time, confirmed
 * before the next — which is what makes the seqno cache above safe.
 */
export async function sendToHouse(client, keeper, config, body) {
  // Attach floor: v4 Reveal settlement (poker showdowns) needs ~0.013 TON
  // of gas, so every keeper message attaches >= 0.02 TON. Config load
  // enforces this too; re-check here so a hand-built config cannot send
  // an under-funded reveal that runs out of gas mid-settlement.
  if (!(config.msgValueTon >= MIN_MSG_VALUE_TON)) {
    throw new Error(
      `KEEPER_MSG_VALUE_TON must be >= ${MIN_MSG_VALUE_TON} TON (attach floor for v4 reveals), got ${config.msgValueTon}`,
    );
  }
  const house = Address.parse(config.houseAddress);
  const cached = keeper._seqnoCache;
  const seqno =
    cached && Date.now() - cached.at < SEQNO_CACHE_MS
      ? cached.seqno
      : await keeper.opened.getSeqno();
  try {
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
  } catch (err) {
    // Unknown whether the external message landed; never guess the
    // next seqno after that.
    invalidateSeqno(keeper);
    throw err;
  }
  keeper._seqnoCache = { seqno: seqno + 1, at: Date.now() };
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
