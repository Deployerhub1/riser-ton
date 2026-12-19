import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideChainSupply, decideReveal } from '../src/decide.mjs';

const base = {
  hasActiveChain: true,
  unknownChain: false,
  revealsLeft: 5000,
  pendingCount: 0,
  hasPreparedChain: false,
  preparedQueued: false,
  rotateBelow: 100,
};

test('healthy chain: nothing to do', () => {
  assert.deepEqual(decideChainSupply(base), {
    generate: false,
    ownerCommit: false,
    reason: 'healthy',
  });
});

test('no active chain: generate + owner-commit immediately, even with pending', () => {
  const s = { ...base, hasActiveChain: false, revealsLeft: 0, pendingCount: 3 };
  const d = decideChainSupply(s);
  assert.equal(d.generate, true);
  assert.equal(d.ownerCommit, true);
});

test('no active chain but prepared exists: owner-commit it, do not regenerate', () => {
  const s = { ...base, hasActiveChain: false, revealsLeft: 0, hasPreparedChain: true };
  const d = decideChainSupply(s);
  assert.equal(d.generate, false);
  assert.equal(d.ownerCommit, true);
});

test('exhausted chain: owner-commit next even with pending games', () => {
  const s = { ...base, revealsLeft: 0, pendingCount: 2, hasPreparedChain: true, preparedQueued: false };
  const d = decideChainSupply(s);
  assert.equal(d.ownerCommit, true);
  assert.equal(d.reason, 'chain-exhausted');
});

test('low reveals, nothing pending: generate + owner-commit early', () => {
  const d = decideChainSupply({ ...base, revealsLeft: 99 });
  assert.equal(d.generate, true);
  assert.equal(d.ownerCommit, true);
});

test('low reveals with pending games: generate + owner-commit (queues as next)', () => {
  const d = decideChainSupply({ ...base, revealsLeft: 99, pendingCount: 1 });
  assert.equal(d.generate, true);
  assert.equal(d.ownerCommit, true);
});

test('low reveals, unknown next chain queued: do not commit over it', () => {
  const d = decideChainSupply({
    ...base, revealsLeft: 50, unknownNextChain: true,
  });
  assert.equal(d.generate, false);
  assert.equal(d.ownerCommit, false);
  assert.equal(d.reason, 'unknown-next-chain-queued');
});

test('low reveals, next already committed/queued: nothing to do', () => {
  const d = decideChainSupply({
    ...base, revealsLeft: 50, hasPreparedChain: true, preparedQueued: true,
  });
  assert.deepEqual(d, { generate: false, ownerCommit: false, reason: 'next-already-committed' });
});

test('unknown on-chain chain with reveals left: never overwrite', () => {
  const d = decideChainSupply({
    ...base, hasActiveChain: false, unknownChain: true, revealsLeft: 4000,
  });
  assert.deepEqual(d, { generate: false, ownerCommit: false, reason: 'unknown-onchain-chain' });
});

test('unknown on-chain chain exhausted: owner may commit ours', () => {
  const d = decideChainSupply({
    ...base, hasActiveChain: false, unknownChain: true, revealsLeft: 0, hasPreparedChain: true,
  });
  assert.equal(d.ownerCommit, true);
});

test('unknown chain, revealsLeft unknown: stay hands-off', () => {
  const d = decideChainSupply({
    ...base, hasActiveChain: false, unknownChain: true, revealsLeft: null,
  });
  assert.equal(d.ownerCommit, false);
});

test('decideReveal gates', () => {
  assert.equal(decideReveal({ pendingCount: 0, hasActiveChain: true, revealsLeft: 10 }).reveal, false);
  assert.equal(decideReveal({ pendingCount: 1, hasActiveChain: false, revealsLeft: null }).reveal, false);
  assert.equal(decideReveal({ pendingCount: 1, hasActiveChain: true, revealsLeft: 0 }).reveal, false);
  assert.equal(decideReveal({ pendingCount: 1, hasActiveChain: true, revealsLeft: 1 }).reveal, true);
  assert.equal(decideReveal({ pendingCount: 1, hasActiveChain: true, revealsLeft: null }).reveal, true);
});

import { pollDelayMs } from '../src/decide.mjs';

test('pollDelayMs: idle period minus cycle time, floored', () => {
  const s = { pollMs: 3000, fastPollMs: 1500, hotWindowMs: 180000, lastActivityAt: null, now: 1_000_000 };
  assert.equal(pollDelayMs({ ...s, cycleMs: 0 }), 3000);
  assert.equal(pollDelayMs({ ...s, cycleMs: 800 }), 2200);
  assert.equal(pollDelayMs({ ...s, cycleMs: 9000 }), 250); // never busy-loop
});

test('pollDelayMs: hot window uses fast period, then cools down', () => {
  const now = 1_000_000;
  const s = { pollMs: 10000, fastPollMs: 1500, hotWindowMs: 180000, now, cycleMs: 400 };
  assert.equal(pollDelayMs({ ...s, lastActivityAt: now - 1000 }), 1100);
  assert.equal(pollDelayMs({ ...s, lastActivityAt: now - 179999 }), 1100);
  assert.equal(pollDelayMs({ ...s, lastActivityAt: now - 180000 }), 9600);
  assert.equal(pollDelayMs({ ...s, lastActivityAt: null }), 9600);
  // A fast period configured slower than idle never slows the loop.
  assert.equal(pollDelayMs({ ...s, fastPollMs: 20000, lastActivityAt: now }), 9600);
});
