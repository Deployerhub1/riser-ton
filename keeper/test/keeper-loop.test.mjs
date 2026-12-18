// End-to-end keeper loop tests against an in-memory fake house.
// The fake implements CovenantHouse v3 semantics:
//   CommitChain {commitment, reveals}: active immediately if no live chain
//     and nothing pending, else queued as next (rejected if next already
//     set); next activates when current exhausts with nothing pending.
//   Reveal {nonce, reveal}: settles oldest pending iff H(reveal) ==
//     commitment; otherwise rejected, link NOT consumed. H = cell hash
//     via src/chain.mjs hashValue (cross-checked vs @ton/core separately).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Address, TupleReader } from '@ton/core';
import { Keeper } from '../src/keeper.mjs';
import { loadConfig } from '../src/config.mjs';
import { hashValue, bigintToBytes32, bytes32ToBigint } from '../src/chain.mjs';
import { OP } from '../src/ton.mjs';

const HOUSE = '0QDEPXQOWVXQcpMKCN8IDArpMDYoCkpTpWsXXRgiT6n2yUVk';

class FakeHouse {
  constructor() {
    this.commitment = 0n;
    this.revealsLeft = 0;
    this.active = false;
    this.totalReveals = 0;
    this.nextCommitment = 0n;
    this.nextReveals = 0;
    this.nextSet = false;
    this.nonce = 0n;
    this.pending = new Set();
    this.sends = [];
    this.reclaimRaceOnce = false; // next reveal: game vanishes, link kept
  }
  play() {
    this.nonce += 1n;
    this.pending.add(this.nonce);
    return this.nonce;
  }
  async runMethodWithError(_addr, name, stack = []) {
    const int = (v) => new TupleReader([{ type: 'int', value: BigInt(v) }]);
    switch (name) {
      case 'nonce': return { exit_code: 0, stack: int(this.nonce) };
      case 'chainCommitment': return { exit_code: 0, stack: int(this.commitment) };
      case 'revealsLeft': return { exit_code: 0, stack: int(this.revealsLeft) };
      case 'keeper': return { exit_code: -13, stack: int(0) }; // getter absent
      case 'chainData': {
        const head = this.pending.size
          ? [...this.pending].sort((a, b) => (a < b ? -1 : 1))[0]
          : 0n;
        return {
          exit_code: 0,
          stack: new TupleReader([
            { type: 'int', value: this.active ? -1n : 0n },
            { type: 'int', value: this.commitment },
            { type: 'int', value: BigInt(this.revealsLeft) },
            { type: 'int', value: BigInt(this.totalReveals) },
            { type: 'int', value: this.nextSet ? -1n : 0n },
            { type: 'int', value: this.nextCommitment },
            { type: 'int', value: BigInt(this.nextReveals) },
            { type: 'int', value: BigInt(this.pending.size) },
            { type: 'int', value: head },
          ]),
        };
      }
      case 'pendingOf': {
        const q = stack[0].value;
        return { exit_code: 0, stack: int(this.pending.has(q) ? -1n : 0n) };
      }
      default: return { exit_code: -13, stack: int(0) };
    }
  }
  async getBalance() { return 1_000_000_000n; }
  applySend(body) {
    const s = body.beginParse();
    const op = s.loadUint(32);
    if (op === OP.CommitChain) {
      const commitment = s.loadUintBig(256);
      const reveals = s.loadUint(32);
      this.sends.push({ op: 'commit', reveals });
      if ((!this.active || this.revealsLeft === 0) && this.pending.size === 0) {
        this.commitment = commitment;
        this.revealsLeft = reveals;
        this.totalReveals = reveals;
        this.active = true;
      } else if (!this.nextSet) {
        this.nextCommitment = commitment;
        this.nextReveals = reveals;
        this.nextSet = true;
      } // else E_NEXT_CHAIN_SET: rejected, no state change
      return;
    }
    if (op === OP.Reveal) {
      const nonce = s.loadUintBig(64);
      const reveal = s.loadUintBig(256);
      this.sends.push({ op: 'reveal', nonce });
      if (this.reclaimRaceOnce) {
        this.reclaimRaceOnce = false;
        this.pending.delete(nonce); // reclaimed before reveal landed
        return; // reveal rejected: commitment unchanged, link not consumed
      }
      const oldest = [...this.pending].sort((a, b) => (a < b ? -1 : 1))[0];
      const h = bytes32ToBigint(hashValue(bigintToBytes32(reveal)));
      if (nonce === oldest && h === this.commitment && this.revealsLeft > 0) {
        this.pending.delete(nonce);
        this.commitment = reveal;
        this.revealsLeft -= 1;
        // maybeActivateNext
        if (this.nextSet && this.pending.size === 0 && this.revealsLeft === 0) {
          this.commitment = this.nextCommitment;
          this.revealsLeft = this.nextReveals;
          this.totalReveals = this.nextReveals;
          this.nextCommitment = 0n;
          this.nextReveals = 0;
          this.nextSet = false;
        }
      }
      return;
    }
    throw new Error(`unknown op ${op}`);
  }
}

function makeKeeper(house, chainFile, overrides = {}) {
  const config = {
    ...loadConfig({
      HOUSE_ADDRESS: HOUSE,
      KEEPER_CHAIN_KEY: 'cd'.repeat(32),
      KEEPER_MNEMONIC: Array(24).fill('word').join(' '),
      KEEPER_CHAIN_FILE: chainFile,
      KEEPER_CHAIN_LENGTH: '20',
      KEEPER_ROTATE_BELOW: '5',
    }),
    confirmTimeoutMs: 2500,
    confirmPollMs: 50,
    commitRetryMs: 1000,
    ...overrides,
  };
  const wallet = {
    address: Address.parse(HOUSE),
    secretKey: Buffer.alloc(64),
    opened: {
      getSeqno: async () => house.sends.length,
      sendTransfer: async ({ messages }) => house.applySend(messages[0].body),
    },
  };
  return new Keeper(config, { client: house, wallet });
}

function tmpChainFile() {
  return join(mkdtempSync(join(tmpdir(), 'keeper-loop-')), 'chain.enc.json');
}

test('boot: generates + commits chain; pending game gets revealed and settled', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile());

  let health = await keeper.runOnce();
  assert.equal(house.sends[0].op, 'commit');
  assert.equal(house.revealsLeft, 20);
  assert.equal(health.revealsLeft, 20);
  assert.equal(health.ok, true);
  assert.equal(health.pendingSeen, 0);

  house.play();
  health = await keeper.runOnce();
  assert.equal(house.pending.size, 0);
  assert.equal(house.revealsLeft, 19);
  assert.equal(health.pendingSeen, 0);
  assert.ok(health.lastRevealAt);
});

test('FIFO: multiple pending games settle oldest-first, one link each', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile());
  await keeper.runOnce(); // commit
  house.play(); house.play(); house.play();
  const health = await keeper.runOnce();
  assert.equal(house.pending.size, 0);
  assert.equal(house.revealsLeft, 17);
  assert.deepEqual(
    house.sends.filter((s) => s.op === 'reveal').map((s) => s.nonce),
    [1n, 2n, 3n],
  );
  assert.equal(health.pendingSeen, 0);
});

test('restart recovery: new process finds position from on-chain commitment', async () => {
  const house = new FakeHouse();
  const file = tmpChainFile();
  const first = makeKeeper(house, file);
  await first.runOnce();
  house.play(); house.play();
  await first.runOnce();
  assert.equal(house.revealsLeft, 18);

  // Simulate restart: brand-new Keeper, same encrypted file + same house.
  const restarted = makeKeeper(house, file);
  house.play();
  const health = await restarted.runOnce();
  assert.equal(house.pending.size, 0); // reveal hashed correctly -> position found
  assert.equal(house.revealsLeft, 17);
  assert.equal(health.revealsLeft, 17);
  // No spurious re-commit on restart.
  assert.equal(house.sends.filter((s) => s.op === 'commit').length, 1);
});

test('timeout-settle race: link not consumed, reused for the next game', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile());
  await keeper.runOnce();
  house.play();
  house.reclaimRaceOnce = true;
  await keeper.runOnce(); // reveal times out, game gone, link kept
  assert.equal(house.revealsLeft, 20);
  assert.equal(house.pending.size, 0);

  house.play();
  await keeper.runOnce(); // same link settles this game
  assert.equal(house.pending.size, 0);
  assert.equal(house.revealsLeft, 19);
});

test('rotation: low reveals commits next chain (queued), activates at exhaustion', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile());
  await keeper.runOnce(); // commit 20, active
  for (let i = 0; i < 16; i++) house.play();
  await keeper.runOnce(); // settle 16 -> 4 left (< rotateBelow 5)
  assert.equal(house.revealsLeft, 4);
  await keeper.runOnce(); // generate + commit next: queued, active untouched
  assert.equal(house.sends.filter((s) => s.op === 'commit').length, 2);
  assert.equal(house.nextSet, true);
  assert.equal(house.revealsLeft, 4);
  for (let i = 0; i < 4; i++) house.play();
  await keeper.runOnce(); // settle last 4 -> next chain activates
  assert.equal(house.pending.size, 0);
  assert.equal(house.nextSet, false);
  assert.equal(house.revealsLeft, 20);
  house.play();
  await keeper.runOnce();
  assert.equal(house.pending.size, 0);
  assert.equal(house.revealsLeft, 19);
});

test('dry-run: sends nothing, but persists the prepared chain', async () => {
  const house = new FakeHouse();
  const file = tmpChainFile();
  const keeper = makeKeeper(house, file, { dryRun: true });
  const health = await keeper.runOnce();
  assert.equal(house.sends.length, 0);
  assert.equal(house.commitment, 0n);
  assert.equal(health.dryRun, true);
  // Chain was generated + persisted: a real keeper on the same file commits
  // that same chain (no regeneration) and settles games with it.
  const real = makeKeeper(house, file);
  await real.runOnce();
  assert.equal(house.sends.filter((s) => s.op === 'commit').length, 1);
  assert.equal(house.active, true);
  house.play();
  await real.runOnce();
  assert.equal(house.pending.size, 0);
  assert.equal(house.revealsLeft, 19);
});

test('RPC rate-limit (429) aborts the cycle instead of degrading to local mode', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile());
  await keeper.runOnce(); // commit
  house.play();
  const original = house.runMethodWithError.bind(house);
  house.runMethodWithError = async () => {
    throw new Error('Request failed with status code 429');
  };
  await assert.rejects(() => keeper.runOnce(), /429/);
  assert.equal(house.sends.filter((s) => s.op === 'reveal').length, 0);
  house.runMethodWithError = original;
  await keeper.runOnce(); // recovers and settles
  assert.equal(house.pending.size, 0);
});

test('unknown on-chain chain: keeper refuses to overwrite or reveal', async () => {
  const house = new FakeHouse();
  house.commitment = 12345n; // someone else's chain
  house.revealsLeft = 500;
  house.active = true;
  const keeper = makeKeeper(house, tmpChainFile());
  house.play();
  const health = await keeper.runOnce();
  assert.equal(house.sends.length, 0);
  assert.equal(health.unknownChain, true);
  assert.equal(health.ok, false);
});
