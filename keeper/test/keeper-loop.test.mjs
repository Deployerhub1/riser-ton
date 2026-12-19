// End-to-end keeper loop tests against an in-memory fake house.
// The fake implements CovenantHouse v4 semantics:
//   CommitChain {commitment, reveals}: active immediately if no live chain
//     and nothing pending, else queued as next (rejected if next already
//     set); next activates when current exhausts with nothing pending.
//   Reveal {nonce, reveal}: settles oldest pending iff H(reveal) ==
//     commitment; otherwise rejected, link NOT consumed. H = cell hash
//     via src/chain.mjs hashValue (cross-checked vs @ton/core separately).
//   Pending entries are kind-tagged (0 single / 1 session / 2 lottery)
//   in ONE FIFO queue; pendingOf returns the full v4 14-field tuple.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Address, TupleBuilder, TupleReader } from '@ton/core';
import { Keeper } from '../src/keeper.mjs';
import { loadConfig } from '../src/config.mjs';
import { hashValue, bigintToBytes32, bytes32ToBigint } from '../src/chain.mjs';
import { OP, PENDING_KIND } from '../src/ton.mjs';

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
    this.pending = new Map(); // queryId -> {kind, sessionId, action, arg, game, deadline}
    this.sends = [];
    this.calls = {}; // getter name -> count, for RPC-budget tests
    this.seqnoCalls = 0;
    this.reclaimRaceOnce = false; // next reveal: entry vanishes, link kept
  }
  play(opts = {}) {
    this.nonce += 1n;
    this.pending.set(this.nonce, {
      kind: opts.kind ?? PENDING_KIND.Single,
      sessionId: BigInt(opts.sessionId ?? 0),
      action: opts.action ?? 0,
      arg: opts.arg ?? 0,
      game: opts.game ?? (opts.kind === PENDING_KIND.Session ? 8 : 0),
      choice: opts.choice ?? 0,
      stake: BigInt(opts.stake ?? 1_000_000_000),
      maxPayout: BigInt(opts.maxPayout ?? 2_000_000_000),
      deadline: BigInt(opts.deadline ?? Math.floor(Date.now() / 1000) + 600),
      linkIndex: (this.totalReveals - this.revealsLeft) + this.pending.size,
    });
    return this.nonce;
  }
  sessionStep(opts = {}) {
    return this.play({ kind: PENDING_KIND.Session, sessionId: 7, action: 1, ...opts });
  }
  lotteryDraw(opts = {}) {
    return this.play({ kind: PENDING_KIND.Lottery, stake: 0, maxPayout: 0, ...opts });
  }
  oldestPending() {
    return this.pending.size
      ? [...this.pending.keys()].sort((a, b) => (a < b ? -1 : 1))[0]
      : 0n;
  }
  async runMethodWithError(_addr, name, stack = []) {
    this.calls[name] = (this.calls[name] ?? 0) + 1;
    const int = (v) => new TupleReader([{ type: 'int', value: BigInt(v) }]);
    switch (name) {
      case 'nonce': return { exit_code: 0, stack: int(this.nonce) };
      case 'chainCommitment': return { exit_code: 0, stack: int(this.commitment) };
      case 'revealsLeft': return { exit_code: 0, stack: int(this.revealsLeft) };
      case 'keeper': return { exit_code: -13, stack: int(0) }; // getter absent
      case 'chainData': {
        const head = this.oldestPending();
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
            { type: 'int', value: 0n }, // paused
          ]),
        };
      }
      case 'pendingOf': {
        // Full v4 tuple: (found, player?, stake, game, choice, deadline,
        // playerSeed, attached, maxPayout, linkIndex, kind, sessionId,
        // action, arg). Not-found returns found:false + zeros.
        const q = stack[0].value;
        const e = this.pending.get(q);
        const b = new TupleBuilder();
        if (!e) {
          b.writeBoolean(false);
          b.writeAddress(null);
          for (let i = 0; i < 12; i++) b.writeNumber(0n);
        } else {
          b.writeBoolean(true);
          b.writeAddress(Address.parse(HOUSE));
          b.writeNumber(e.stake);
          b.writeNumber(BigInt(e.game));
          b.writeNumber(BigInt(e.choice));
          b.writeNumber(e.deadline);
          b.writeNumber(12345n); // playerSeed
          b.writeNumber(5_000_000n); // attached
          b.writeNumber(e.maxPayout);
          b.writeNumber(BigInt(e.linkIndex)); // linkIndex
          b.writeNumber(BigInt(e.kind));
          b.writeNumber(e.sessionId);
          b.writeNumber(BigInt(e.action));
          b.writeNumber(BigInt(e.arg));
        }
        return { exit_code: 0, stack: new TupleReader(b.build()) };
      }
      default: return { exit_code: -13, stack: int(0) };
    }
  }
  async getBalance() { return 1_000_000_000n; }
  // Simulate the OWNER committing the keeper's prepared chain (keeper
  // itself can no longer commit — owner-only on-chain).
  ownerCommit(health) {
    const commitment = BigInt('0x' + health.preparedCommitment);
    const reveals = health.preparedReveals;
    this.sends.push({ op: 'owner-commit', reveals });
    if ((!this.active || this.revealsLeft === 0) && this.pending.size === 0) {
      this.commitment = commitment;
      this.revealsLeft = reveals;
      this.totalReveals = reveals;
      this.active = true;
    } else if (!this.nextSet) {
      this.nextCommitment = commitment;
      this.nextReveals = reveals;
      this.nextSet = true;
    }
  }
  applySend(body, value) {
    const s = body.beginParse();
    const op = s.loadUint(32);
    if (op === OP.CommitChain) {
      const commitment = s.loadUintBig(256);
      const reveals = s.loadUint(32);
      this.sends.push({ op: 'commit', reveals, value });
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
    if (op === OP.TimeoutSettle) {
      const nonce = s.loadUintBig(64);
      this.sends.push({ op: 'timeout', nonce, value });
      this.pending.delete(nonce); // link NOT consumed
      return;
    }
    if (op === OP.Reveal) {
      const nonce = s.loadUintBig(64);
      const reveal = s.loadUintBig(256);
      this.sends.push({ op: 'reveal', nonce, value });
      if (this.reclaimRaceOnce) {
        this.reclaimRaceOnce = false;
        this.pending.delete(nonce); // reclaimed before reveal landed
        return; // reveal rejected: commitment unchanged, link not consumed
      }
      const oldest = this.oldestPending();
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
      getSeqno: async () => { house.seqnoCalls += 1; return house.sends.length; },
      sendTransfer: async ({ messages }) =>
        house.applySend(messages[0].body, messages[0].info.value.coins),
    },
  };
  return new Keeper(config, { client: house, wallet });
}

async function boot(house, keeper) {
  const h = await keeper.runOnce();
  if (h.needsOwnerCommit) {
    house.ownerCommit(h);
    return keeper.runOnce();
  }
  return h;
}

function tmpChainFile() {
  return join(mkdtempSync(join(tmpdir(), 'keeper-loop-')), 'chain.enc.json');
}

test('boot: prepares chain for owner commit (keeper never commits); pending game revealed', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile());

  let health = await keeper.runOnce();
  assert.equal(house.sends.length, 0); // keeper sends no CommitChain
  assert.equal(health.needsOwnerCommit, true);
  assert.ok(health.preparedCommitment);
  assert.equal(health.ok, false); // alert until owner commits
  house.ownerCommit(health);
  health = await keeper.runOnce();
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
  await boot(house, keeper);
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
  await boot(house, first);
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
  assert.equal(house.sends.filter((s) => s.op === 'owner-commit').length, 1);
});

test('timeout-settle race (session step): link not consumed, reused for the next entry', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile());
  await boot(house, keeper);
  house.sessionStep(); // session timeout pays reserved max on-chain, entry gone
  house.reclaimRaceOnce = true;
  await keeper.runOnce(); // reveal times out, game gone, link kept
  assert.equal(house.revealsLeft, 20);
  assert.equal(house.pending.size, 0);

  house.lotteryDraw();
  await keeper.runOnce(); // same link settles this lottery draw
  assert.equal(house.pending.size, 0);
  assert.equal(house.revealsLeft, 19);
});

test('rotation: low reveals commits next chain (queued), activates at exhaustion', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile());
  await boot(house, keeper);
  for (let i = 0; i < 16; i++) house.play();
  await keeper.runOnce(); // settle 16 -> 4 left (< rotateBelow 5)
  assert.equal(house.revealsLeft, 4);
  let health = await keeper.runOnce(); // prepared next; owner commits it (queued)
  assert.equal(health.needsOwnerCommit, true);
  house.ownerCommit(health);
  health = await keeper.runOnce();
  assert.equal(house.sends.filter((s) => s.op === 'owner-commit').length, 2);
  assert.equal(house.nextSet, true);
  assert.equal(health.nextChainQueued, true);
  assert.equal(health.unknownNextChain, false);
  assert.equal(house.revealsLeft, 4);
  for (let i = 0; i < 4; i++) house.play();
  health = await keeper.runOnce(); // settle last 4 -> next chain activates
  assert.equal(house.pending.size, 0);
  assert.equal(house.nextSet, false);
  assert.equal(health.nextChainQueued, false);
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
  // Chain was generated + persisted: a real keeper on the same file offers
  // that same chain for owner commit (no regeneration) and settles with it.
  const real = makeKeeper(house, file);
  await boot(house, real);
  assert.equal(house.sends.filter((s) => s.op === 'owner-commit').length, 1);
  assert.equal(house.active, true);
  house.play();
  await real.runOnce();
  assert.equal(house.pending.size, 0);
  assert.equal(house.revealsLeft, 19);
});

test('RPC rate-limit (429) aborts the cycle instead of degrading to local mode', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile());
  await boot(house, keeper);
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

test('mixed FIFO: session/single/lottery/session settle oldest-first, one link each', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile());
  await boot(house, keeper);
  house.sessionStep({ sessionId: 11, action: 0 }); // deal step, nonce 1
  house.play(); // single round, nonce 2
  house.lotteryDraw(); // lottery draw, nonce 3
  house.sessionStep({ sessionId: 12, action: 5, arg: 17, game: 7 }); // mines pick, nonce 4
  const health = await keeper.runOnce();
  assert.equal(house.pending.size, 0);
  assert.equal(house.revealsLeft, 16); // exactly one link per entry, any kind
  assert.deepEqual(
    house.sends.filter((s) => s.op === 'reveal').map((s) => s.nonce),
    [1n, 2n, 3n, 4n],
  );
  assert.equal(health.pendingSeen, 0);
  assert.deepEqual(health.pendingByKind, { single: 0, session: 0, lottery: 0, unknown: 0 });
  assert.equal(health.pendingByKindComplete, true);
  assert.equal(health.headNonce, null);
  assert.equal(health.headKind, null);
  assert.equal(health.headDeadline, null);
  assert.equal(health.secondsToHeadTimeout, null);
  assert.equal(health.nextChainQueued, false);
});

test('health: pendingByKind + head kind/deadline/seconds-to-timeout (dry-run, nothing revealed)', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile(), { dryRun: true });
  const headDeadline = Math.floor(Date.now() / 1000) + 300;
  house.sessionStep({ sessionId: 21, action: 1, deadline: headDeadline }); // head
  house.play();
  house.play();
  house.lotteryDraw();
  const health = await keeper.runOnce();
  assert.equal(house.sends.length, 0); // dry-run reveals nothing
  assert.equal(health.pendingSeen, 4);
  assert.deepEqual(health.pendingByKind, { single: 2, session: 1, lottery: 1, unknown: 0 });
  assert.equal(health.pendingByKindComplete, true);
  assert.equal(health.headNonce, '1');
  assert.equal(health.headKind, PENDING_KIND.Session);
  assert.equal(health.headKindName, 'session');
  assert.equal(health.headDeadline, headDeadline);
  assert.ok(health.secondsToHeadTimeout <= 300 && health.secondsToHeadTimeout >= 290);
  assert.equal(health.nextChainQueued, false);
});

test('health: lottery head is reported as kind 2 with its deadline', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile(), { dryRun: true });
  const headDeadline = Math.floor(Date.now() / 1000) + 600;
  house.lotteryDraw({ deadline: headDeadline });
  house.sessionStep();
  const health = await keeper.runOnce();
  assert.deepEqual(health.pendingByKind, { single: 0, session: 1, lottery: 1, unknown: 0 });
  assert.equal(health.headKind, PENDING_KIND.Lottery);
  assert.equal(health.headKindName, 'lottery');
  assert.equal(health.headDeadline, headDeadline);
  assert.ok(health.secondsToHeadTimeout <= 600 && health.secondsToHeadTimeout >= 590);
});

test('unknown pending kind: counted as unknown, still revealed FIFO', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile());
  await boot(house, keeper);
  house.play({ kind: 7 }); // future kind the keeper does not know
  house.play();
  const health = await keeper.runOnce();
  assert.equal(house.pending.size, 0); // both settled, oldest first
  assert.deepEqual(
    house.sends.filter((s) => s.op === 'reveal').map((s) => s.nonce),
    [1n, 2n],
  );
  assert.equal(health.pendingSeen, 0);
});

test('attach: every keeper send carries >= 0.02 TON (default and floor config)', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile());
  await boot(house, keeper);
  house.sessionStep();
  house.lotteryDraw();
  await keeper.runOnce(); // reveals
  assert.ok(house.sends.length >= 2);
  for (const send of house.sends.filter((x) => x.value !== undefined)) {
    assert.ok(send.value >= 20_000_000n, `${send.op} attached ${send.value} < 0.02 TON`);
  }

  // Exactly at the floor is accepted and sent as exactly 0.02 TON.
  const house2 = new FakeHouse();
  const floorKeeper = makeKeeper(house2, tmpChainFile(), { msgValueTon: 0.02 });
  await boot(house2, floorKeeper);
  house2.play();
  await floorKeeper.runOnce();
  assert.ok(house2.sends.length >= 1);
  for (const send of house2.sends.filter((x) => x.value !== undefined)) assert.equal(send.value, 20_000_000n);
});

test('enumeration skips settled gaps (non-head timeout) and counts kinds correctly', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile());
  await boot(house, keeper);
  house.play(); // 1 single
  house.sessionStep(); // 2 session — will timeout-settle out of order
  house.lotteryDraw(); // 3 lottery
  house.pending.delete(2n); // non-head entry gone, gap in the queue
  const health = await keeper.runOnce(); // reveals 1 then 3, FIFO across the gap
  assert.equal(house.pending.size, 0);
  assert.deepEqual(
    house.sends.filter((s) => s.op === 'reveal').map((s) => s.nonce),
    [1n, 3n],
  );
  assert.equal(house.revealsLeft, 18);
  assert.equal(health.pendingSeen, 0);
  assert.equal(health.pendingByKindComplete, true);
});

test('latency: one reveal = sync + verify reads + send + one confirm read', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile());
  await boot(house, keeper);
  house.calls = {};
  house.seqnoCalls = 0;
  house.play();
  const health = await keeper.runOnce();
  assert.equal(house.pending.size, 0);
  // chainData: 1 sync + 1 pre-reveal verify + 1 confirm. The verify
  // reads (fresh chainData + pendingOf) are the anti-leak gate: a reveal
  // sent against a stale/fake head bounces and publishes the next link.
  assert.equal(house.calls.chainData, 3);
  assert.equal(house.calls.pendingOf ?? 0, 1);
  assert.equal(house.calls.chainCommitment ?? 0, 0);
  assert.equal(health.hot, true);
  assert.equal(health.pendingSeen, 0);
});

test('latency: draining 3 pending = 1 sync + 3x(verify + confirm) reads', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile());
  await boot(house, keeper);
  house.calls = {};
  house.seqnoCalls = 0;
  house.play(); house.play(); house.play();
  await keeper.runOnce();
  assert.equal(house.pending.size, 0);
  assert.equal(house.calls.chainData, 7);
  assert.equal(house.calls.pendingOf ?? 0, 3);
});

test('deadline margin: reveal held inside margin; past deadline keeper timeout-settles, link kept', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile());
  await boot(house, keeper);
  const now = Math.floor(Date.now() / 1000);
  house.play({ deadline: now + 5 }); // inside 15s margin
  await keeper.runOnce();
  assert.equal(house.sends.filter((x) => x.op === 'reveal').length, 0);
  assert.equal(house.pending.size, 1);
  // Move past deadline: keeper timeout-settles instead of racing a reveal
  // (a bounced reveal would leak the link for the next entry).
  house.pending.get(1n).deadline = BigInt(now - 1);
  await keeper.runOnce();
  assert.equal(house.sends.filter((x) => x.op === 'reveal').length, 0);
  assert.equal(house.sends.filter((x) => x.op === 'timeout').length, 1);
  assert.equal(house.pending.size, 0);
  assert.equal(house.revealsLeft, 20); // link not consumed
  house.play();
  await keeper.runOnce();
  assert.equal(house.pending.size, 0);
  assert.equal(house.revealsLeft, 19); // same link settles next entry
});

test('fake head from RPC: keeper refuses to reveal against a moved head', async () => {
  const house = new FakeHouse();
  const keeper = makeKeeper(house, tmpChainFile());
  await boot(house, keeper);
  house.play();
  // RPC starts lying about headNonce after the sync read: wrap chainData
  // so the pre-reveal verify sees a different head than sync did.
  const orig = house.runMethodWithError.bind(house);
  let chainDataCalls = 0;
  house.runMethodWithError = async (addr, name, stack) => {
    const res = await orig(addr, name, stack);
    if (name === 'chainData') {
      chainDataCalls += 1;
      if (chainDataCalls >= 2) {
        // rebuild stack with headNonce = 999
        const items = [];
        // read original 10 fields via a fresh call is complex; instead
        // signal disagreement by returning pendingCount 0 shape:
        return { exit_code: 0, stack: new TupleReader([
          { type: 'int', value: -1n },
          { type: 'int', value: house.commitment },
          { type: 'int', value: BigInt(house.revealsLeft) },
          { type: 'int', value: BigInt(house.totalReveals) },
          { type: 'int', value: 0n },
          { type: 'int', value: 0n },
          { type: 'int', value: 0n },
          { type: 'int', value: 1n },
          { type: 'int', value: 999n },
          { type: 'int', value: 0n },
        ]) };
      }
    }
    return res;
  };
  await keeper.runOnce();
  assert.equal(house.sends.filter((x) => x.op === 'reveal').length, 0);
  assert.equal(house.pending.size, 1);
});

test('state binding: chain file refuses a different house address', async () => {
  const house = new FakeHouse();
  const file = tmpChainFile();
  const keeper = makeKeeper(house, file);
  await boot(house, keeper);
  assert.throws(
    () => makeKeeper(house, file, { houseAddress: '0:' + '11'.repeat(32) }),
    /bound to a different HOUSE_ADDRESS/,
  );
});
