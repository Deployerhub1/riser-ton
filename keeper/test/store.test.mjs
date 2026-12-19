import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  parseChainKey,
  encryptState,
  decryptState,
  loadState,
  saveState,
} from '../src/store.mjs';
import { generateChain, chainToJSON } from '../src/chain.mjs';

const key = () => randomBytes(32);

function sampleState() {
  const chain = generateChain(20);
  return {
    version: 1,
    chains: [
      {
        id: 'abc',
        status: 'active',
        createdAt: new Date().toISOString(),
        commitSentAt: null,
        nextIndex: 3,
        ...chainToJSON(chain),
      },
    ],
    lastScannedNonce: '42',
    knownPending: ['40', '42'],
    nextUnsettledNonce: '40',
    pendingTotalSeen: 42,
    lastRevealAt: null,
  };
}

test('parseChainKey accepts 64 hex chars, rejects everything else', () => {
  assert.equal(parseChainKey('ab'.repeat(32)).length, 32);
  assert.equal(parseChainKey('AB'.repeat(32)).length, 32);
  assert.throws(() => parseChainKey('abcd'));
  assert.throws(() => parseChainKey('zz'.repeat(32)));
  assert.throws(() => parseChainKey(''));
  assert.throws(() => parseChainKey(undefined));
});

test('encrypt/decrypt roundtrip; ciphertext hides the reveals', () => {
  const k = key();
  const state = sampleState();
  const fileObj = encryptState(state, k);
  assert.equal(fileObj.alg, 'aes-256-gcm');
  const serialised = JSON.stringify(fileObj);
  // No reveal hex (nor commitment hex) appears in the stored file.
  for (const hex of state.chains[0].revealsHex) {
    assert.equal(serialised.includes(hex), false);
  }
  assert.equal(serialised.includes(state.chains[0].commitmentHex), false);
  assert.deepEqual(decryptState(fileObj, k), state);
});

test('fresh IV per save: same state encrypts differently', () => {
  const k = key();
  const state = sampleState();
  assert.notEqual(encryptState(state, k).ciphertext, encryptState(state, k).ciphertext);
});

test('wrong key and tampered ciphertext are rejected', () => {
  const state = sampleState();
  const fileObj = encryptState(state, key());
  assert.throws(() => decryptState(fileObj, key()));

  const tampered = { ...fileObj };
  const raw = Buffer.from(tampered.ciphertext, 'base64');
  raw[0] ^= 1;
  tampered.ciphertext = raw.toString('base64');
  const k = key();
  const good = encryptState(state, k);
  const bad = { ...good, ciphertext: tampered.ciphertext };
  assert.throws(() => decryptState(bad, k));
  assert.throws(() => decryptState({ version: 2, alg: 'aes-256-gcm' }, k));
});

test('save/load file roundtrip, atomic, mode 0600; missing file -> null', () => {
  const dir = mkdtempSync(join(tmpdir(), 'keeper-test-'));
  const path = join(dir, 'nested', 'chain.enc.json');
  const k = key();
  assert.equal(loadState(path, k), null);

  const state = sampleState();
  saveState(path, state, k);
  assert.deepEqual(loadState(path, k), state);
  assert.equal(statSync(path).mode & 0o777, 0o600);

  // Overwrite works and reflects new state.
  state.lastScannedNonce = '43';
  saveState(path, state, k);
  assert.equal(loadState(path, k).lastScannedNonce, '43');
});

test('loadState refuses wrong key / corrupt file instead of starting over', () => {
  const dir = mkdtempSync(join(tmpdir(), 'keeper-test-'));
  const path = join(dir, 'chain.enc.json');
  saveState(path, sampleState(), key());
  assert.throws(() => loadState(path, key()), /cannot decrypt/);

  writeFileSync(path, 'not json{');
  assert.throws(() => loadState(path, key()), /not valid JSON/);
  // File left untouched for manual recovery.
  assert.equal(readFileSync(path, 'utf8'), 'not json{');
});

test('decryptState refuses truncated tag / wrong iv length', () => {
  const k = key();
  const fileObj = encryptState(sampleState(), k);
  const shortTag = { ...fileObj, tag: Buffer.alloc(8).toString('base64') };
  assert.throws(() => decryptState(shortTag, k), /malformed iv\/tag/);
  const shortIv = { ...fileObj, iv: Buffer.alloc(8).toString('base64') };
  assert.throws(() => decryptState(shortIv, k), /malformed iv\/tag/);
  // Untouched file still decrypts.
  assert.equal(decryptState(fileObj, k).version, 1);
});
