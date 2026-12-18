import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { OP, buildCommitChainBody, buildRevealBody } from '../src/ton.mjs';
import { bytes32ToBigint } from '../src/chain.mjs';
import { loadConfig } from '../src/config.mjs';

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

test('config: defaults are testnet + toncenter + 10000/100', () => {
  const c = loadConfig({ ...goodEnv });
  assert.equal(c.network, 'testnet');
  assert.equal(c.rpcEndpoint, 'https://testnet.toncenter.com/api/v2/jsonRPC');
  assert.equal(c.chainLength, 10000);
  assert.equal(c.rotateBelow, 100);
  assert.equal(c.dryRun, false);
  assert.equal(c.mnemonic.length, 24);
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
