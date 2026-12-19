// store.mjs — encrypted-at-rest persistence for keeper state.
//
// The state contains unrevealed hash-chain links: whoever reads them can
// predict every future settlement. So the file on disk is AES-256-GCM
// ciphertext, keyed by KEEPER_CHAIN_KEY (32 bytes, hex, env only).
//
// File format (JSON):
//   { version, alg: "aes-256-gcm", iv, tag, ciphertext }  (base64 fields)
// Plaintext is the JSON state object. AAD binds ciphertext to this service
// so a file swapped in from elsewhere fails authentication.
//
// Writes are atomic (tmp file + fsync + rename, mode 0600): a crash mid-
// write can never leave a half-written chain file. The keeper always
// persists a newly generated chain BEFORE sending its CommitChain message,
// so a crash after committing can always recover the reveals.

import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync, openSync, fsyncSync, closeSync, fchmodSync } from 'node:fs';
import { dirname } from 'node:path';

const AAD = Buffer.from('riser-ton-keeper-chain-v1', 'utf8');

/** Parse + validate KEEPER_CHAIN_KEY (hex, exactly 32 bytes). Never logs it. */
export function parseChainKey(hex) {
  if (typeof hex !== 'string' || !/^[0-9a-fA-F]{64}$/.test(hex.trim())) {
    throw new Error(
      'KEEPER_CHAIN_KEY must be 64 hex characters (32 bytes). ' +
        'Generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"',
    );
  }
  return Buffer.from(hex.trim(), 'hex');
}

/** Encrypt a state object -> file-format object. */
export function encryptState(state, key) {
  const iv = randomBytes(12); // GCM standard nonce size; fresh every save
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(AAD);
  const plaintext = Buffer.from(JSON.stringify(state), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    version: 1,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

/** Decrypt a file-format object -> state object. Throws on wrong key/tamper. */
export function decryptState(fileObj, key) {
  if (fileObj?.version !== 1 || fileObj?.alg !== 'aes-256-gcm') {
    throw new Error('unrecognised chain file format');
  }
  const iv = Buffer.from(fileObj.iv ?? '', 'base64');
  const tag = Buffer.from(fileObj.tag ?? '', 'base64');
  // Exact sizes only: a truncated GCM tag would weaken forgery
  // resistance, and any other IV size means the file was not written
  // by encryptState — refuse rather than improvise.
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error('chain file has malformed iv/tag lengths — refusing to decrypt');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(AAD);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(fileObj.ciphertext, 'base64')),
    decipher.final(), // throws if key wrong or ciphertext tampered
  ]);
  return JSON.parse(plaintext.toString('utf8'));
}

/**
 * Load state from `path`. Returns null if the file does not exist yet
 * (first boot). Throws if it exists but cannot be decrypted — that means
 * wrong KEEPER_CHAIN_KEY or corruption; the keeper must NOT silently
 * start over, because the on-chain commitment may belong to the lost chain.
 */
export function loadState(path, key) {
  if (!existsSync(path)) return null;
  const raw = readFileSync(path, 'utf8');
  let fileObj;
  try {
    fileObj = JSON.parse(raw);
  } catch {
    throw new Error(`chain file at ${path} is not valid JSON — refusing to overwrite it`);
  }
  try {
    return decryptState(fileObj, key);
  } catch (err) {
    throw new Error(
      `cannot decrypt chain file at ${path} (wrong KEEPER_CHAIN_KEY or corrupted file): ${err.message}`,
    );
  }
}

/** Atomically persist state (tmp + fsync + rename, mode 0600). */
export function saveState(path, state, key) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const fileObj = encryptState(state, key);
  const tmp = `${path}.tmp-${process.pid}`;
  // 'wx': never write through a pre-existing tmp file/symlink, and
  // fchmod so the mode is 0600 even under a permissive umask.
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeFileSync(fd, JSON.stringify(fileObj));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
  // Fsync the directory so the rename itself survives a crash.
  try {
    const dfd = openSync(dirname(path) || '.', 'r');
    try {
      fsyncSync(dfd);
    } finally {
      closeSync(dfd);
    }
  } catch {
    /* directory fsync is best-effort on some filesystems */
  }
}
