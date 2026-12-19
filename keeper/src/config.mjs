// config.mjs — environment configuration. Pure (no @ton imports) so it is
// unit-testable. Secrets come from env ONLY: KEEPER_MNEMONIC and
// KEEPER_CHAIN_KEY are never read from files, never logged, never defaulted.
//
// ============================================================================
// ⚠️  KEEPER WALLET = BOT WALLET. LOW BALANCE ONLY. ⚠️
// KEEPER_MNEMONIC belongs to a dedicated throwaway wallet that holds only a
// small TON float (~1 TON) for sending Reveal/TimeoutSettle messages (CommitChain is owner-only). It must
// NEVER be the owner wallet, never hold house funds, never hold jettons of
// value. If this service or its env leaks, the loss is the float — the
// house bank is unreachable from the keeper key (keeper can only reveal).
// ============================================================================

import { parseChainKey } from './store.mjs';

/**
 * Minimum TON attached to every keeper message (CommitChain / Reveal).
 * v4 Reveal settlement can need ~0.013 TON of gas (poker showdowns), so
 * the contract docs require attach >= 0.02 TON; excess stays in the house
 * float. Enforced here at config load AND again in ton.mjs sendToHouse
 * (in case a config object is built by hand).
 */
export const MIN_MSG_VALUE_TON = 0.02;

function intEnv(env, name, fallback, { min, max } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new Error(`${name} must be an integer, got "${raw}"`);
  if (min !== undefined && n < min) throw new Error(`${name} must be >= ${min}`);
  if (max !== undefined && n > max) throw new Error(`${name} must be <= ${max}`);
  return n;
}

function floatEnv(env, name, fallback, { min } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number, got "${raw}"`);
  if (min !== undefined && n < min) throw new Error(`${name} must be >= ${min}`);
  return n;
}

const TONCENTER = {
  mainnet: 'https://toncenter.com/api/v2/jsonRPC',
  testnet: 'https://testnet.toncenter.com/api/v2/jsonRPC',
};

/**
 * @param {Record<string,string|undefined>} env process.env-like object
 * @returns config object (contains secrets — do not log it whole)
 */
export function loadConfig(env = process.env) {
  const dryRun = env.KEEPER_DRY_RUN === '1' || env.KEEPER_DRY_RUN === 'true';

  const network = (env.NETWORK || 'testnet').toLowerCase();
  if (network !== 'testnet' && network !== 'mainnet') {
    throw new Error(`NETWORK must be "testnet" or "mainnet", got "${env.NETWORK}"`);
  }

  const houseAddress = (env.HOUSE_ADDRESS || '').trim();
  if (!houseAddress) {
    throw new Error('HOUSE_ADDRESS is required (the CovenantHouse contract address)');
  }

  // Chain key: always required — even dry-run persists the generated chain
  // (encrypted) so the owner can commit that same chain.
  if (!env.KEEPER_CHAIN_KEY) {
    throw new Error('KEEPER_CHAIN_KEY is required (64 hex chars; see README)');
  }
  const chainKey = parseChainKey(env.KEEPER_CHAIN_KEY);

  // Mnemonic: required for real sends; optional in dry-run (nothing sends).
  let mnemonic = null;
  const rawMnemonic = (env.KEEPER_MNEMONIC || '').trim();
  if (rawMnemonic) {
    mnemonic = rawMnemonic.split(/\s+/);
    if (mnemonic.length !== 24) {
      // Do not echo the words back.
      throw new Error(`KEEPER_MNEMONIC must be 24 words, got ${mnemonic.length}`);
    }
  } else if (!dryRun) {
    throw new Error(
      'KEEPER_MNEMONIC is required (24 words, dedicated low-balance bot wallet — see README). ' +
        'Use KEEPER_DRY_RUN=1 to run without sending.',
    );
  }

  // One chain covers 10,000 reveals across single rounds, session steps
  // and lottery draws; start rotation with 500 links left so the next
  // chain is queued well before exhaustion. Length is deliberately
  // capped at 100,000 (matching the contract cap): every stored
  // link is a future settlement anyone holding the chain file + key can
  // predict, so a shorter chain shrinks the leak window; rotation is
  // automatic and costs one CommitChain message.
  const chainLength = intEnv(env, 'KEEPER_CHAIN_LENGTH', 10000, { min: 10, max: 100000 });
  const rotateBelow = intEnv(env, 'KEEPER_ROTATE_BELOW', 500, { min: 1 });
  if (rotateBelow >= chainLength) {
    throw new Error('KEEPER_ROTATE_BELOW must be smaller than KEEPER_CHAIN_LENGTH');
  }

  const rpcEndpoint = env.TON_RPC_ENDPOINT || TONCENTER[network];
  // The keeper sends secret reveal links based on what this RPC tells it
  // (head nonce, commitment). A plaintext-HTTP endpoint lets a network
  // attacker fake a pending head, tricking the keeper into broadcasting
  // the next link in a reveal that bounces — after which anyone can grind
  // a player seed against the leaked link and win. HTTPS only (localhost
  // excepted for a local node / tests).
  const assertSafeEndpoint = (name, url) => {
    let u;
    try { u = new URL(url); } catch { throw new Error(`${name} is not a valid URL`); }
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1';
    if (u.protocol !== 'https:' && !local) {
      throw new Error(`${name} must be https:// (a plaintext RPC can fake chain state and leak reveal links)`);
    }
    return url;
  };
  assertSafeEndpoint('TON_RPC_ENDPOINT', rpcEndpoint);
  // Optional second, independent RPC: when set, its chainData must agree
  // with the primary's (commitment + head + pending count) before any
  // reveal is sent. One lying/compromised RPC then cannot trick the
  // keeper into a bouncing reveal that leaks the next link.
  const verifyRpcEndpoint = env.KEEPER_VERIFY_RPC_ENDPOINT
    ? assertSafeEndpoint('KEEPER_VERIFY_RPC_ENDPOINT', env.KEEPER_VERIFY_RPC_ENDPOINT)
    : null;
  const toncenterApiKey = env.TONCENTER_API_KEY || null;
  // Public RPC tiers (toncenter/onfinality without a key) allow roughly
  // 1 req/s per IP and Railway egress IPs are shared, so every keeper
  // HTTP request is serialized behind a min-interval gate (ton.mjs).
  // A toncenter API key raises that ceiling a lot, so with a key AND a
  // toncenter endpoint the gate can safely shrink — that is the single
  // biggest reveal-latency win available (see README "Reveal latency").
  // A key pointed at some other public endpoint proves nothing about
  // that endpoint's limit, so the conservative gate stays there.
  let rpcHost = '';
  try { rpcHost = new URL(rpcEndpoint).hostname; } catch { /* keep conservative */ }
  const keyedToncenter = !!toncenterApiKey && /(^|\.)toncenter\.com$/.test(rpcHost);

  return {
    dryRun,
    network,
    houseAddress,
    chainKey,
    mnemonic,
    chainFile: env.KEEPER_CHAIN_FILE || './data/keeper-chain.enc.json',
    rpcEndpoint,
    verifyRpcEndpoint,
    // Never send a reveal this close to the head entry's deadline: if a
    // TimeoutSettle lands first, the reveal bounces and the link becomes
    // public while still assigned to the NEXT entry (grindable). Past the
    // deadline the keeper timeout-settles the head itself instead.
    revealDeadlineMarginSec: intEnv(env, 'KEEPER_REVEAL_DEADLINE_MARGIN_SEC', 15, { min: 0, max: 300 }),
    toncenterApiKey,
    // Idle poll period. One chainData read per cycle, so 3s idle is
    // ~20 req/min — far under the public-tier ceiling. (The live
    // service ran 10s here, which alone added up to 10s before a
    // reveal was even sent.)
    pollMs: intEnv(env, 'KEEPER_POLL_MS', 3000, { min: 500, max: 60000 }),
    // Adaptive fast poll: for hotWindowMs after a cycle that saw a
    // pending entry or sent/confirmed a reveal, poll at this period
    // instead — a player who just played usually plays again, and
    // their next round should not wait out the idle period.
    fastPollMs: intEnv(env, 'KEEPER_FAST_POLL_MS', 1500, { min: 500, max: 60000 }),
    hotWindowMs: intEnv(env, 'KEEPER_HOT_WINDOW_MS', 180000, { min: 0, max: 3600000 }),
    rpcMinIntervalMs: intEnv(
      env,
      'KEEPER_RPC_MIN_INTERVAL_MS',
      keyedToncenter ? 250 : 1200,
      { min: 0, max: 10000 },
    ),
    chainLength,
    rotateBelow,
    msgValueTon: floatEnv(env, 'KEEPER_MSG_VALUE_TON', 0.05, { min: MIN_MSG_VALUE_TON }),
    lowBalanceTon: floatEnv(env, 'KEEPER_LOW_BALANCE_TON', 0.2, { min: 0 }),
    confirmTimeoutMs: intEnv(env, 'KEEPER_CONFIRM_TIMEOUT_MS', 90000, { min: 5000 }),
    // First confirm check happens ~1s after send, then at this period.
    // The RPC gate still spaces the actual requests, so this cannot
    // burst past the public-tier limit.
    confirmPollMs: intEnv(env, 'KEEPER_CONFIRM_POLL_MS', 1200, { min: 250, max: 10000 }),
    commitRetryMs: intEnv(env, 'KEEPER_COMMIT_RETRY_MS', 120000, { min: 10000 }),
    port: intEnv(env, 'PORT', intEnv(env, 'KEEPER_PORT', 8080, { min: 1, max: 65535 }), {
      min: 1,
      max: 65535,
    }),
  };
}
