import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Address, TupleBuilder, TupleReader } from '@ton/core';
import {
  OP,
  PENDING_KIND,
  buildCommitChainBody,
  buildRevealBody,
  parsePendingStack,
  getPendingInfo,
  pendingKindName,
  pendingTimeoutConsequence,
  sendToHouse,
} from '../src/ton.mjs';
import { bytes32ToBigint } from '../src/chain.mjs';
import { loadConfig, MIN_MSG_VALUE_TON } from '../src/config.mjs';

test('opcodes match the fixed contract interface', () => {
  assert.equal(OP.CommitChain, 0x52495309);
  assert.equal(OP.Reveal, 0x5249530a);
  assert.equal(OP.TimeoutSettle, 0x5249530b);
  assert.equal(OP.SetKeeper, 0x5249530c);
});

test('CommitChain body: op || commitment uint256 || reveals uint32', () => {
  const commitment = randomBytes(32);
  const slice = buildCommitChainBody(commitment, 10000).beginParse();
  assert.equal(slice.loadUint(32), 0x52495309);
  assert.equal(slice.loadUintBig(256), bytes32ToBigint(commitment));
  assert.equal(slice.loadUint(32), 10000);
  assert.equal(slice.remainingBits, 0);
});

test('Reveal body: op || nonce uint64 || reveal uint256', () => {
  const reveal = randomBytes(32);
  const slice = buildRevealBody(123456789n, reveal).beginParse();
  assert.equal(slice.loadUint(32), 0x5249530a);
  assert.equal(slice.loadUintBig(64), 123456789n);
  assert.equal(slice.loadUintBig(256), bytes32ToBigint(reveal));
  assert.equal(slice.remainingBits, 0);
});

const goodEnv = {
  HOUSE_ADDRESS: '0QDEPXQOWVXQcpMKCN8IDArpMDYoCkpTpWsXXRgiT6n2yUVk',
  KEEPER_CHAIN_KEY: 'ab'.repeat(32),
  KEEPER_MNEMONIC: Array(24).fill('word').join(' '),
};

test('config: defaults are testnet + toncenter + chain 10000/rotate 500, msg >= 0.02', () => {
  const c = loadConfig({ ...goodEnv });
  assert.equal(c.network, 'testnet');
  assert.equal(c.rpcEndpoint, 'https://testnet.toncenter.com/api/v2/jsonRPC');
  assert.equal(c.chainLength, 10000);
  assert.equal(c.rotateBelow, 500);
  assert.equal(MIN_MSG_VALUE_TON, 0.02);
  assert.ok(c.msgValueTon >= MIN_MSG_VALUE_TON);
  assert.equal(c.dryRun, false);
  assert.equal(c.mnemonic.length, 24);
});

test('config: KEEPER_MSG_VALUE_TON floor is 0.02 TON (v4 reveal attach)', () => {
  assert.equal(loadConfig({ ...goodEnv, KEEPER_MSG_VALUE_TON: '0.02' }).msgValueTon, 0.02);
  assert.equal(loadConfig({ ...goodEnv, KEEPER_MSG_VALUE_TON: '0.05' }).msgValueTon, 0.05);
  assert.throws(
    () => loadConfig({ ...goodEnv, KEEPER_MSG_VALUE_TON: '0.019' }),
    /KEEPER_MSG_VALUE_TON must be >= 0\.02/,
  );
  assert.throws(
    () => loadConfig({ ...goodEnv, KEEPER_MSG_VALUE_TON: '0.01' }),
    /KEEPER_MSG_VALUE_TON/,
  );
});

test('sendToHouse refuses attach below 0.02 TON even with a hand-built config', async () => {
  const sent = [];
  const keeper = {
    address: Address.parse(goodEnv.HOUSE_ADDRESS),
    secretKey: Buffer.alloc(64),
    opened: {
      getSeqno: async () => 0,
      sendTransfer: async ({ messages }) => sent.push(messages[0]),
    },
  };
  const body = buildRevealBody(1n, Buffer.alloc(32, 1));
  await assert.rejects(
    () => sendToHouse(null, keeper, { houseAddress: goodEnv.HOUSE_ADDRESS, msgValueTon: 0.01 }, body),
    />= 0\.02 TON/,
  );
  assert.equal(sent.length, 0);
  await sendToHouse(null, keeper, { houseAddress: goodEnv.HOUSE_ADDRESS, msgValueTon: 0.02 }, body);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].info.value.coins, 20_000_000n);
});

test('config: mainnet endpoint + custom RPC override', () => {
  const c = loadConfig({ ...goodEnv, NETWORK: 'mainnet' });
  assert.equal(c.rpcEndpoint, 'https://toncenter.com/api/v2/jsonRPC');
  const custom = loadConfig({ ...goodEnv, TON_RPC_ENDPOINT: 'https://example.invalid/rpc' });
  assert.equal(custom.rpcEndpoint, 'https://example.invalid/rpc');
});

test('config: missing house / key / mnemonic fail loudly', () => {
  assert.throws(() => loadConfig({ ...goodEnv, HOUSE_ADDRESS: '' }), /HOUSE_ADDRESS/);
  assert.throws(() => loadConfig({ ...goodEnv, KEEPER_CHAIN_KEY: '' }), /KEEPER_CHAIN_KEY/);
  assert.throws(() => loadConfig({ ...goodEnv, KEEPER_CHAIN_KEY: 'xyz' }), /64 hex/);
  assert.throws(() => loadConfig({ ...goodEnv, KEEPER_MNEMONIC: '' }), /KEEPER_MNEMONIC/);
  assert.throws(
    () => loadConfig({ ...goodEnv, KEEPER_MNEMONIC: 'only three words' }),
    /24 words/,
  );
  assert.throws(() => loadConfig({ ...goodEnv, NETWORK: 'devnet' }), /NETWORK/);
});

test('config: dry-run does not require a mnemonic, still requires chain key', () => {
  const c = loadConfig({ ...goodEnv, KEEPER_MNEMONIC: '', KEEPER_DRY_RUN: '1' });
  assert.equal(c.dryRun, true);
  assert.equal(c.mnemonic, null);
  assert.throws(
    () => loadConfig({ ...goodEnv, KEEPER_CHAIN_KEY: '', KEEPER_DRY_RUN: '1' }),
    /KEEPER_CHAIN_KEY/,
  );
});

// --- pendingOf v4 parser ---------------------------------------------------
// Stack: (found, player?, stake, game, choice, deadline, playerSeed,
// attached, maxPayout, linkIndex, kind, sessionId, action, arg)

function pendingStack({ found = true, kind = 0, sessionId = 0n, action = 0, arg = 0 } = {}) {
  const b = new TupleBuilder();
  b.writeBoolean(found);
  b.writeAddress(found ? Address.parse(goodEnv.HOUSE_ADDRESS) : null);
  const fields = found
    ? [1_000_000_000n, 8n, 0n, 1_893_456_000n, 999n, 5_000_000n, 5_000_000_000n, 3n,
       BigInt(kind), sessionId, BigInt(action), BigInt(arg)]
    : Array(12).fill(0n);
  for (const v of fields) b.writeNumber(v);
  return new TupleReader(b.build());
}

test('pendingOf parser: session step carries kind/sessionId/action/arg/deadline', () => {
  const info = parsePendingStack(
    pendingStack({ kind: PENDING_KIND.Session, sessionId: 42n, action: 5, arg: 17 }),
    9n,
  );
  assert.equal(info.queryId, 9n);
  assert.equal(info.found, true);
  assert.ok(info.player instanceof Address);
  assert.equal(info.stake, 1_000_000_000n);
  assert.equal(info.game, 8);
  assert.equal(info.deadline, 1_893_456_000n);
  assert.equal(info.playerSeed, 999n);
  assert.equal(info.attached, 5_000_000n);
  assert.equal(info.maxPayout, 5_000_000_000n);
  assert.equal(info.linkIndex, 3);
  assert.equal(info.kind, 1);
  assert.equal(info.kindName, 'session');
  assert.equal(info.sessionId, 42n);
  assert.equal(info.action, 5);
  assert.equal(info.arg, 17);
});

test('pendingOf parser: single and lottery kinds, not-found zeros', () => {
  const single = parsePendingStack(pendingStack({ kind: PENDING_KIND.Single }), 1n);
  assert.equal(single.kindName, 'single');
  assert.equal(single.sessionId, 0n);

  const lottery = parsePendingStack(pendingStack({ kind: PENDING_KIND.Lottery }), 2n);
  assert.equal(lottery.kind, 2);
  assert.equal(lottery.kindName, 'lottery');

  const missing = parsePendingStack(pendingStack({ found: false }), 3n);
  assert.equal(missing.found, false);
  assert.equal(missing.player, null);
  assert.equal(missing.deadline, 0n);
  assert.equal(missing.kind, 0);
});

test('pendingOf parser: short pre-v4 stack defaults kind to single', () => {
  const b = new TupleBuilder();
  b.writeBoolean(true);
  b.writeAddress(Address.parse(goodEnv.HOUSE_ADDRESS));
  // v3 fields only: stake, game, choice, deadline, playerSeed, attached,
  // maxPayout, linkIndex — no kind/sessionId/action/arg tail.
  for (const v of [5n, 0n, 1n, 1_893_456_000n, 7n, 5_000_000n, 10n, 0n]) b.writeNumber(v);
  const info = parsePendingStack(new TupleReader(b.build()), 4n);
  assert.equal(info.found, true);
  assert.equal(info.deadline, 1_893_456_000n);
  assert.equal(info.kind, PENDING_KIND.Single);
  assert.equal(info.sessionId, 0n);
  assert.equal(info.action, 0);
  assert.equal(info.arg, 0);
});

test('getPendingInfo: null when getter unavailable, parsed entry otherwise', async () => {
  const house = Address.parse(goodEnv.HOUSE_ADDRESS);
  const down = { runMethodWithError: async () => ({ exit_code: -13, stack: pendingStack() }) };
  assert.equal(await getPendingInfo(down, house, 1n), null);

  const up = {
    runMethodWithError: async (_addr, name, stack) => {
      assert.equal(name, 'pendingOf');
      assert.equal(stack[0].value, 5n);
      return { exit_code: 0, stack: pendingStack({ kind: PENDING_KIND.Lottery }) };
    },
  };
  const info = await getPendingInfo(up, house, 5n);
  assert.equal(info.kindName, 'lottery');
  assert.equal(info.queryId, 5n);
});

test('pending kind names and timeout consequences', () => {
  assert.equal(pendingKindName(0), 'single');
  assert.equal(pendingKindName(1), 'session');
  assert.equal(pendingKindName(2), 'lottery');
  assert.equal(pendingKindName(7), 'unknown-7');
  assert.match(pendingTimeoutConsequence(0), /max payout/);
  assert.match(pendingTimeoutConsequence(1), /reserved max payout/);
  assert.match(pendingTimeoutConsequence(2), /reopens the lottery/);
  assert.match(pendingTimeoutConsequence(7), /without consuming the link/);
});

test('config: latency defaults — 3s idle / 1.5s hot poll, 1.2s RPC gate, 1.2s confirm', () => {
  const c = loadConfig({ ...goodEnv });
  assert.equal(c.pollMs, 3000);
  assert.equal(c.fastPollMs, 1500);
  assert.equal(c.hotWindowMs, 180000);
  assert.equal(c.confirmPollMs, 1200);
  assert.equal(c.rpcMinIntervalMs, 1200); // public tier, no key
});

test('config: toncenter API key shrinks RPC gate; key on other endpoints does not', () => {
  const keyed = loadConfig({ ...goodEnv, TONCENTER_API_KEY: 'test-key-not-a-secret' });
  assert.equal(keyed.rpcMinIntervalMs, 250);
  const other = loadConfig({
    ...goodEnv,
    TONCENTER_API_KEY: 'test-key-not-a-secret',
    TON_RPC_ENDPOINT: 'https://ton-testnet.api.onfinality.io/public/jsonRPC',
  });
  assert.equal(other.rpcMinIntervalMs, 1200);
  const explicit = loadConfig({ ...goodEnv, KEEPER_RPC_MIN_INTERVAL_MS: '900' });
  assert.equal(explicit.rpcMinIntervalMs, 900);
});

test('sendToHouse caches seqno across sends and drops it on send error', async () => {
  let seqnoCalls = 0;
  let failNext = false;
  const sentSeqnos = [];
  const keeper = {
    address: Address.parse(goodEnv.HOUSE_ADDRESS),
    secretKey: Buffer.alloc(64),
    opened: {
      getSeqno: async () => { seqnoCalls += 1; return 7; },
      sendTransfer: async ({ seqno }) => {
        if (failNext) { failNext = false; throw new Error('sendBoc 429'); }
        sentSeqnos.push(seqno);
      },
    },
  };
  const config = { houseAddress: goodEnv.HOUSE_ADDRESS, msgValueTon: 0.05 };
  const body = buildRevealBody(1n, Buffer.alloc(32, 1));
  await sendToHouse(null, keeper, config, body);
  await sendToHouse(null, keeper, config, body);
  assert.deepEqual(sentSeqnos, [7, 8]); // second send reused the cache
  assert.equal(seqnoCalls, 1);
  failNext = true;
  await assert.rejects(() => sendToHouse(null, keeper, config, body), /429/);
  await sendToHouse(null, keeper, config, body);
  assert.equal(seqnoCalls, 2); // error invalidated the cache: re-read
});

test('config: chain length capped at 100000 (contract cap)', () => {
  assert.throws(() => loadConfig({ ...goodEnv, KEEPER_CHAIN_LENGTH: '100001' }), /KEEPER_CHAIN_LENGTH/);
  assert.equal(loadConfig({ ...goodEnv, KEEPER_CHAIN_LENGTH: '1000', KEEPER_ROTATE_BELOW: '100' }).chainLength, 1000);
});

test('config: plaintext RPC endpoints rejected (fake-head reveal leak), localhost allowed', () => {
  assert.throws(
    () => loadConfig({ ...goodEnv, TON_RPC_ENDPOINT: 'http://evil.example/rpc' }),
    /must be https/,
  );
  assert.throws(
    () => loadConfig({ ...goodEnv, KEEPER_VERIFY_RPC_ENDPOINT: 'http://evil.example/rpc' }),
    /must be https/,
  );
  const local = loadConfig({ ...goodEnv, TON_RPC_ENDPOINT: 'http://127.0.0.1:8081/jsonRPC' });
  assert.equal(local.rpcEndpoint, 'http://127.0.0.1:8081/jsonRPC');
  const verify = loadConfig({ ...goodEnv, KEEPER_VERIFY_RPC_ENDPOINT: 'https://example.invalid/rpc' });
  assert.equal(verify.verifyRpcEndpoint, 'https://example.invalid/rpc');
  assert.equal(verify.revealDeadlineMarginSec, 15);
});
