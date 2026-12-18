import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideChainSupply, decideReveal } from '../src/decide.mjs';

const base = {
  hasActiveChain: true,
  unknownChain: false,
  revealsLeft: 5000,
  pendingCount: 0,
  hasPreparedChain: false,
  preparedCommitSent: false,
  rotateBelow: 100,
};

test('healthy chain: nothing to do', () => {
  assert.deepEqual(decideChainSupply(base), {
    generate: false,
    commit: false,
    reason: 'healthy',
  });
});

test('no active chain: generate + commit immediately, even with pending', () => {
  const s = { ...base, hasActiveChain: false, revealsLeft: 0, pendingCount: 3 };
  const d = decideChainSupply(s);
  assert.equal(d.generate, true);
  assert.equal(d.commit, true);
});

test('no active chain but prepared exists: commit it, do not regenerate', () => {
  const s = { ...base, hasActiveChain: false, revealsLeft: 0, hasPreparedChain: true };
  const d = decideChainSupply(s);
  assert.equal(d.generate, false);
  assert.equal(d.commit, true);
});

test('exhausted chain: commit next even with pending games', () => {
  const s = { ...base, revealsLeft: 0, pendingCount: 2, hasPreparedChain: true, preparedCommitSent: true };
  const d = decideChainSupply(s);
  assert.equal(d.commit, true);
  assert.equal(d.reason, 'chain-exhausted');
});

test('low reveals, nothing pending: generate + commit early', () => {
  const d = decideChainSupply({ ...base, revealsLeft: 99 });
  assert.equal(d.generate, true);
  assert.equal(d.commit, true);
});

test('low reveals with pending games: generate + commit (queues as next)', () => {
  const d = decideChainSupply({ ...base, revealsLeft: 99, pendingCount: 1 });
  assert.equal(d.generate, true);
  assert.equal(d.commit, true);
});

test('low reveals, unknown next chain queued: do not commit over it', () => {
  const d = decideChainSupply({
    ...base, revealsLeft: 50, unknownNextChain: true,
  });
  assert.equal(d.generate, false);
  assert.equal(d.commit, false);
  assert.equal(d.reason, 'unknown-next-chain-queued');
});

test('low reveals, next already committed/queued: nothing to do', () => {
  const d = decideChainSupply({
    ...base, revealsLeft: 50, hasPreparedChain: true, preparedCommitSent: true,
  });
  assert.deepEqual(d, { generate: false, commit: false, reason: 'next-already-committed' });
});

test('unknown on-chain chain with reveals left: never overwrite', () => {
  const d = decideChainSupply({
    ...base, hasActiveChain: false, unknownChain: true, revealsLeft: 4000,
  });
  assert.deepEqual(d, { generate: false, commit: false, reason: 'unknown-onchain-chain' });
});

test('unknown on-chain chain exhausted: may commit ours', () => {
  const d = decideChainSupply({
    ...base, hasActiveChain: false, unknownChain: true, revealsLeft: 0, hasPreparedChain: true,
  });
  assert.equal(d.commit, true);
});

test('unknown chain, revealsLeft unknown: stay hands-off', () => {
  const d = decideChainSupply({
    ...base, hasActiveChain: false, unknownChain: true, revealsLeft: null,
  });
  assert.equal(d.commit, false);
});

test('decideReveal gates', () => {
  assert.equal(decideReveal({ pendingCount: 0, hasActiveChain: true, revealsLeft: 10 }).reveal, false);
  assert.equal(decideReveal({ pendingCount: 1, hasActiveChain: false, revealsLeft: null }).reveal, false);
  assert.equal(decideReveal({ pendingCount: 1, hasActiveChain: true, revealsLeft: 0 }).reveal, false);
  assert.equal(decideReveal({ pendingCount: 1, hasActiveChain: true, revealsLeft: 1 }).reveal, true);
  assert.equal(decideReveal({ pendingCount: 1, hasActiveChain: true, revealsLeft: null }).reveal, true);
});
