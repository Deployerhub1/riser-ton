import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import {
  hashValue,
  generateChain,
  verifyChain,
  findNextIndex,
  revealsLeft,
  chainToJSON,
  chainFromJSON,
  bigintToBytes32,
  bytes32ToBigint,
} from '../src/chain.mjs';

test('hash definition: TON cell hash of cell(x:uint256), as in contract chainHash', async () => {
  const { beginCell } = await import('@ton/core');
  for (const v of [0n, 1n, 255n, 12345678901234567890n, 2n ** 256n - 1n]) {
    const bytes = Buffer.from(v.toString(16).padStart(64, '0'), 'hex');
    const cellHash = beginCell().storeUint(v, 256).endCell().hash();
    assert.deepEqual(hashValue(bytes), cellHash);
  }
  // And it is NOT plain sha256 of the 32 bytes.
  const x = Buffer.alloc(32, 7);
  assert.notDeepEqual(hashValue(x), createHash('sha256').update(x).digest());
  assert.throws(() => hashValue(Buffer.alloc(31)));
});

test('chain generation: reveal order, each reveal hashes to previous commitment', () => {
  const N = 1000;
  const chain = generateChain(N);
  assert.equal(chain.total, N);
  assert.equal(chain.reveals.length, N);

  // Simulate the contract: commitment starts at x_0, each reveal must hash
  // to the current commitment, then becomes the new commitment.
  let commitment = chain.commitment;
  for (const reveal of chain.reveals) {
    assert.deepEqual(hashValue(reveal), commitment);
    commitment = reveal;
  }
  assert.equal(verifyChain(chain), true);
});

test('chain generation: deterministic from a fixed terminal (backwards build)', () => {
  const terminal = Buffer.alloc(32, 0xab);
  const a = generateChain(10, terminal);
  const b = generateChain(10, terminal);
  assert.deepEqual(a.commitment, b.commitment);
  assert.deepEqual(a.reveals, b.reveals);
  // Last reveal is the terminal secret itself.
  assert.deepEqual(a.reveals[9], terminal);
  // Commitment is H^10(terminal).
  let v = terminal;
  for (let i = 0; i < 10; i++) v = hashValue(v);
  assert.deepEqual(a.commitment, v);
});

test('chain generation: random chains differ, links are unique', () => {
  const a = generateChain(500);
  const b = generateChain(500);
  assert.notDeepEqual(a.commitment, b.commitment);
  const seen = new Set(a.reveals.map((r) => r.toString('hex')));
  assert.equal(seen.size, 500);
  assert.equal(seen.has(a.commitment.toString('hex')), false);
});

test('verifyChain rejects tampering and wrong order', () => {
  const chain = generateChain(50);
  const tampered = {
    commitment: chain.commitment,
    reveals: chain.reveals.map((r) => Buffer.from(r)),
  };
  tampered.reveals[10][0] ^= 1;
  assert.equal(verifyChain(tampered), false);

  const swapped = {
    commitment: chain.commitment,
    reveals: [...chain.reveals],
  };
  [swapped.reveals[0], swapped.reveals[1]] = [swapped.reveals[1], swapped.reveals[0]];
  assert.equal(verifyChain(swapped), false);

  assert.equal(verifyChain({ commitment: Buffer.alloc(32), reveals: chain.reveals }), false);
  assert.equal(verifyChain({ commitment: chain.commitment, reveals: [] }), false);
});

test('restart position-finding from on-chain commitment', () => {
  const N = 100;
  const chain = generateChain(N);

  // Freshly committed: commitment == x_0 -> next index 0, all reveals left.
  assert.equal(findNextIndex(chain, chain.commitment), 0);
  assert.equal(revealsLeft(chain, 0), N);

  // After k reveals the on-chain commitment is reveals[k-1].
  for (const k of [1, 2, 50, 99]) {
    const idx = findNextIndex(chain, chain.reveals[k - 1]);
    assert.equal(idx, k);
    assert.equal(revealsLeft(chain, idx), N - k);
    // Next reveal indeed hashes to the current commitment.
    assert.deepEqual(hashValue(chain.reveals[idx]), chain.reveals[k - 1]);
  }

  // Exhausted: commitment == last reveal -> index N, 0 left.
  assert.equal(findNextIndex(chain, chain.reveals[N - 1]), N);
  assert.equal(revealsLeft(chain, N), 0);

  // Unknown commitment (other chain / zero) -> -1, never reveal.
  assert.equal(findNextIndex(chain, randomBytes(32)), -1);
  assert.equal(findNextIndex(chain, Buffer.alloc(32)), -1);
  assert.equal(findNextIndex(chain, generateChain(N).commitment), -1);
});

test('full-size chain (10000) generates and verifies', () => {
  const chain = generateChain(10000);
  assert.equal(verifyChain(chain), true);
  assert.equal(findNextIndex(chain, chain.reveals[9999]), 10000);
});

test('hex JSON roundtrip preserves chain', () => {
  const chain = generateChain(25);
  const restored = chainFromJSON(JSON.parse(JSON.stringify(chainToJSON(chain))));
  assert.deepEqual(restored.commitment, chain.commitment);
  assert.deepEqual(restored.reveals, chain.reveals);
  assert.equal(verifyChain(restored), true);
  assert.throws(() =>
    chainFromJSON({ commitmentHex: 'abcd', revealsHex: [], total: 0 }),
  );
});

test('uint256 <-> bytes32 conversion', () => {
  for (const v of [0n, 1n, 255n, 2n ** 256n - 1n, 12345678901234567890n]) {
    assert.equal(bytes32ToBigint(bigintToBytes32(v)), v);
  }
  // Big-endian: 1 -> 31 zero bytes + 0x01.
  const one = bigintToBytes32(1n);
  assert.equal(one[31], 1);
  assert.equal(one.subarray(0, 31).every((b) => b === 0), true);
  assert.throws(() => bigintToBytes32(2n ** 256n));
});
