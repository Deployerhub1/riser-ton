// Adversarial audit tests (Dec 19, 2026): solvency/security fixes.
// Covers bounce recredit (rich bounce), excesses, min-attach/storage
// spam bounds, queue/session/lock caps, refund-owed TON reserve, dead
// wallet diversion, buyback exit, lottery binary-search draw + cleanup,
// close-abandoned forfeit guard, overflow rejects, claim solvency.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { Blockchain } from '@ton/sandbox';
import { Cell, beginCell, contractAddress, toNano } from '@ton/core';
import { runTolkCompiler } from '@ton/tolk-js';
import { compileHouse } from '../scripts/compile.mjs';
import { houseInitData } from '../wrappers/init.mjs';
import { buildChain, betaFor, lotteryBetaFor } from '../wrappers/chain.mjs';

const TOK = 1_000_000_000n;
const OP = {
  SetToken: 0x52495301, SetWallet: 0x52495302, SetDead: 0x52495303,
  Withdraw: 0x52495304, Play: 0x52495305, OwnerBank: 0x52495307,
  OwnerTon: 0x52495308, Commit: 0x52495309, Reveal: 0x5249530A,
  Timeout: 0x5249530B, SetKeeper: 0x5249530C, FlushDead: 0x5249530D,
  Start: 0x5249530E, Action: 0x5249530F, CloseAbandoned: 0x52495310,
  Lock: 0x52495311, Pilgrimage: 0x52495312, Unlock: 0x52495313,
  Claim: 0x52495314, Distribute: 0x52495315, Tithe: 0x52495316,
  LotteryEnter: 0x52495317, CloseLottery: 0x52495318, SetPaused: 0x52495319,
  OwnerBuyback: 0x5249531A, CleanupLottery: 0x5249531B,
  Notify: 0x7362d09c, Excesses: 0xd53276db,
  TagDeposit: 0x52495344, TagFund: 0x52495346,
};
let code, mockCode;
before(async () => {
  code = Cell.fromBase64((await compileHouse()).codeBoc64);
  // Mock house jetton wallet: forwards notifications on op 0x11111111,
  // throws on jetton transfer (0x0f8a7ea5) so it bounces rich-style.
  const src = `tolk 1.5
fun onInternalMessage(in: InMessage) {
    if (in.body.isEmpty()) { return; }
    var body = in.body;
    val op = body.loadUint(32);
    if (op == 0x11111111) {
        val dest = body.loadAddress();
        val value = body.loadCoins();
        val payload = body.loadRef();
        createMessage({ bounce: BounceMode.Only256BitsOfBody,
            value: value, dest: dest, body: payload })
            .send(SEND_MODE_REGULAR);
        return;
    }
    if (op == 0x0f8a7ea5) { assert (false) throw 999; }
}`;
  const res = await runTolkCompiler({
    entrypointFileName: 'mock.tolk', fsReadCallback: () => src,
  });
  assert.equal(res.status, 'ok', res.message);
  mockCode = Cell.fromBase64(res.codeBoc64);
});

async function setup({ bank = 10_000_000n * TOK, deposit = 1_000_000n * TOK,
  chainLen = 5000, mockWallet = false } = {}) {
  const bc = await Blockchain.create();
  bc.now = 1_700_000_000;
  const owner = await bc.treasury('owner'), player = await bc.treasury('player'),
    keeper = await bc.treasury('keeper'), jwT = await bc.treasury('jw'),
    dead = await bc.treasury('dead'), token = await bc.treasury('token');
  const data = houseInitData({ owner: owner.address });
  const address = contractAddress(0, { code, data });
  class H {
    constructor(a, i) { this.address = a; this.init = i; }
    async sendRaw(p, via, value, body) { await p.internal(via, { value, body }); }
    async getStack(p, n, a) { return p.get(n, a); }
  }
  const house = bc.openContract(new H(address, { code, data }));
  let jwAddr = jwT.address, mock = null;
  if (mockWallet) {
    const mdata = beginCell().endCell();
    jwAddr = contractAddress(0, { code: mockCode, data: mdata });
    mock = bc.openContract(new H(jwAddr, { code: mockCode, data: mdata }));
    await mock.sendRaw(owner.getSender(), toNano('1'), beginCell().endCell());
  }
  const c = { bc, owner, player, keeper, jwT, jwAddr, dead, token, address, house, seed: 7n };
  c.send = (via, value, body) => house.sendRaw(via.getSender(), value, body);
  c.tx = (r) => r.transactions.find(
    (t) => t.inMessage?.info?.dest?.equals(address) && t.description?.type === 'generic');
  c.exit = (r) => c.tx(r)?.description.computePhase?.exitCode;
  c.gas = (r) => c.tx(r)?.description.computePhase?.gasUsed;
  c.ok = (r) => { assert.equal(c.exit(r), 0, 'house tx exit 0'); return r; };
  c.fails = (r, codeWanted) => {
    assert.notEqual(c.exit(r), 0, 'house tx must fail');
    if (codeWanted !== undefined) assert.equal(c.exit(r), codeWanted);
    return r;
  };
  c.get = async (n, a = []) => (await house.getStack(n, a)).stack;
  c.num = async (n) => (await c.get(n)).readBigNumber();
  c.addrArg = (w) => [{ type: 'slice', cell: beginCell().storeAddress(w).endCell() }];
  c.vault = async (w) => (await c.get('vaultOf', c.addrArg(w))).readBigNumber();
  c.bal = async () => (await bc.getContract(address)).balance;
  c.notify = (from, amount, tag) => {
    const body = beginCell().storeUint(OP.Notify, 32).storeUint(0, 64)
      .storeCoins(amount).storeAddress(from).storeUint(tag, 32).endCell();
    if (mockWallet) {
      const fwd = beginCell().storeUint(0x11111111, 32).storeAddress(address)
        .storeCoins(toNano('0.05')).storeRef(body).endCell();
      return mock.sendRaw(owner.getSender(), toNano('0.1'), fwd);
    }
    return c.send(jwT, toNano('0.05'), body);
  };
  c.play = (via = player, stake = TOK, value = toNano('0.005'), game = 0, choice = 0, picks = 0n) =>
    c.send(via, value, beginCell().storeUint(OP.Play, 32).storeUint(game, 8)
      .storeUint(choice, 16).storeCoins(stake).storeUint(picks, 64)
      .storeUint(c.seed += 1n, 256).endCell());
  // Dice play with seed searched so the upcoming reveal loses (mult 0).
  c.playDiceLoss = async (stake) => {
    const nonce = (await c.num('nonce')) + 1n;
    const pending = Number(await c.num('pendingCount'));
    const reveal = c.chain.reveals[c.idx + pending];
    for (let seed = 1n; seed < 100000n; seed++) {
      const beta = betaFor({ reveal, playerSeed: seed, player: player.address, nonce, game: 0, choice: 0 });
      const rand = (counter, n) => Number(
        (BigInt('0x' + beginCell().storeUint(beta, 256).storeUint(counter, 32)
          .endCell().hash().toString('hex')) >> 192n) % BigInt(n));
      if (rand(0, 6) + 1 + rand(1, 6) + 1 >= 7) { // under-7 loses
        return c.send(player, toNano('0.005'), beginCell().storeUint(OP.Play, 32)
          .storeUint(0, 8).storeUint(0, 16).storeCoins(stake).storeUint(0, 64)
          .storeUint(seed, 256).endCell());
      }
    }
    throw new Error('no losing seed');
  };
  await c.send(owner, toNano('2'), beginCell().endCell());
  c.ok(await c.send(owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(token.address).endCell()));
  c.ok(await c.send(owner, toNano('0.05'),
    beginCell().storeUint(OP.SetWallet, 32).storeAddress(jwAddr).endCell()));
  c.ok(await c.send(owner, toNano('0.05'),
    beginCell().storeUint(OP.SetDead, 32).storeAddress(dead.address).endCell()));
  if (bank > 0n) c.ok(await c.notify(owner.address, bank, OP.TagFund));
  if (deposit > 0n) c.ok(await c.notify(player.address, deposit, OP.TagDeposit));
  c.ok(await c.send(owner, toNano('0.05'),
    beginCell().storeUint(OP.SetKeeper, 32).storeAddress(keeper.address).endCell()));
  c.chain = buildChain(chainLen); c.idx = 0;
  c.ok(await c.send(owner, toNano('0.05'), beginCell().storeUint(OP.Commit, 32)
    .storeUint(c.chain.commitment, 256).storeUint(chainLen, 32).endCell()));
  c.reveal = async (q) => {
    const r = await c.send(keeper, toNano('0.05'), beginCell()
      .storeUint(OP.Reveal, 32).storeUint(q, 64)
      .storeUint(c.chain.reveals[c.idx], 256).endCell());
    if (c.exit(r) === 0) c.idx++;
    return r;
  };
  return c;
}

test('bounce: withdraw/bank/dead/buyback recredit exactly; excesses accepted', async () => {
  const c = await setup({ mockWallet: true });
  // vault withdraw bounce -> vault restored (was: stranded forever)
  const v0 = await c.vault(c.player.address);
  c.ok(await c.send(c.player, toNano('0.02'),
    beginCell().storeUint(OP.Withdraw, 32).storeCoins(1000n * TOK).endCell()));
  assert.equal(await c.vault(c.player.address), v0);
  // owner bank withdraw bounce -> bank restored
  const bank0 = await c.num('bank');
  c.ok(await c.send(c.owner, toNano('0.02'),
    beginCell().storeUint(OP.OwnerBank, 32).storeCoins(5000n * TOK).endCell()));
  assert.equal(await c.num('bank'), bank0);
  // dead flush bounce -> deadPending restored, burned back to 0
  c.ok(await c.send(c.player, toNano('0.05'), beginCell()
    .storeUint(OP.LotteryEnter, 32).storeUint(100, 64).storeUint(1, 8).endCell()));
  assert.equal(await c.num('deadPending'), 100n * 10_000_000n);
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.FlushDead, 32).endCell()));
  assert.equal(await c.num('deadPending'), 100n * 10_000_000n);
  assert.equal(await c.num('burned'), 0n);
  // buyback withdraw bounce -> pot restored (accrue via a loss first)
  c.ok(await c.playDiceLoss(10_000n * TOK));
  c.ok(await c.reveal(await c.num('nonce')));
  const bb = await c.num('buybackBalance');
  assert.ok(bb > 0n);
  c.ok(await c.send(c.owner, toNano('0.02'),
    beginCell().storeUint(OP.OwnerBuyback, 32).storeCoins(bb).endCell()));
  assert.equal(await c.num('buybackBalance'), bb);
  // excesses from jetton wallet and from anyone: accepted, no state change
  const v1 = await c.vault(c.player.address);
  c.ok(await c.send(c.player, toNano('0.01'),
    beginCell().storeUint(OP.Excesses, 32).storeUint(0, 64).endCell()));
  assert.equal(await c.vault(c.player.address), v1);
});

test('min attach + lock bounds: spam ops refuse cheap attaches and dust locks', async () => {
  const c = await setup();
  const low = toNano('0.005');
  c.fails(await c.send(c.player, low,
    beginCell().storeUint(OP.Withdraw, 32).storeCoins(1n).endCell()), 110);
  c.fails(await c.send(c.player, toNano('0.05'),
    beginCell().storeUint(OP.Lock, 32).storeCoins(1n).storeUint(7, 16).endCell()), 114);
  c.fails(await c.send(c.player, low,
    beginCell().storeUint(OP.Lock, 32).storeCoins(TOK).storeUint(7, 16).endCell()), 110);
  c.fails(await c.send(c.player, low, beginCell()
    .storeUint(OP.LotteryEnter, 32).storeUint(1, 64).storeUint(0, 8).endCell()), 110);
  c.fails(await c.send(c.player, low,
    beginCell().storeUint(OP.Tithe, 32).storeUint(5, 64).endCell()), 110);
  c.fails(await c.send(c.player, low,
    beginCell().storeUint(OP.Claim, 32).endCell()), 110);
  c.fails(await c.send(c.player, low,
    beginCell().storeUint(OP.Distribute, 32).endCell()), 110);
  c.fails(await c.send(c.player, low,
    beginCell().storeUint(OP.Unlock, 32).storeUint(1, 64).endCell()), 110);
  c.fails(await c.send(c.player, low,
    beginCell().storeUint(OP.Timeout, 32).storeUint(1, 64).endCell()), 110);
  c.fails(await c.send(c.player, low, beginCell()
    .storeUint(OP.CloseAbandoned, 32).storeAddress(c.player.address).endCell()), 110);
  // per-owner lock cap
  for (let i = 0; i < 64; i++) {
    c.ok(await c.send(c.player, toNano('0.05'),
      beginCell().storeUint(OP.Lock, 32).storeCoins(TOK).storeUint(7, 16).endCell()));
  }
  c.fails(await c.send(c.player, toNano('0.05'),
    beginCell().storeUint(OP.Lock, 32).storeCoins(TOK).storeUint(7, 16).endCell()), 146);
});

test('queue cap: session action cannot flood past 512; reserved invariant holds', async () => {
  const c = await setup({ bank: 100_000_000n * TOK, deposit: 10_000_000n * TOK });
  c.ok(await c.send(c.player, toNano('0.005'), beginCell().storeUint(OP.Start, 32)
    .storeUint(7, 8).storeCoins(TOK).storeUint(12345n, 256).endCell())); // mines
  for (let i = 0; i < 512; i++) c.ok(await c.play());
  assert.equal(await c.num('pendingCount'), 512n);
  assert.ok((await c.num('bank')) >= (await c.num('reserved')), 'bank >= reserved');
  c.fails(await c.play(), 142);
  // the bypass: mines pick used to enqueue as #513
  c.fails(await c.send(c.player, toNano('0.005'), beginCell().storeUint(OP.Action, 32)
    .storeUint(5, 8).storeUint(0, 16).storeUint(999n, 256).endCell()), 142);
  assert.equal(await c.num('pendingCount'), 512n);
  // refund owed tracked for every pending entry (0.003 each at min attach)
  assert.equal(await c.num('refundOwed'), 512n * toNano('0.003'));
  // drain one by timeout, then the pick queues again
  c.bc.now += 10000;
  c.ok(await c.send(c.player, toNano('0.02'),
    beginCell().storeUint(OP.Timeout, 32).storeUint(1, 64).endCell()));
  assert.equal(await c.num('pendingCount'), 511n);
  c.ok(await c.send(c.player, toNano('0.005'), beginCell().storeUint(OP.Action, 32)
    .storeUint(5, 8).storeUint(0, 16).storeUint(999n, 256).endCell()));
  assert.equal(await c.num('pendingCount'), 512n);
  assert.ok((await c.num('bank')) >= (await c.num('reserved')));
});

test('refund owed: owner TON sweep cannot take pending attach refunds', async () => {
  const c = await setup();
  c.ok(await c.play(c.player, TOK, toNano('1')));
  assert.equal(await c.num('refundOwed'), toNano('0.998'));
  const bal = await c.bal();
  // leaving only the 0.1 reserve (old rule) must now fail
  c.fails(await c.send(c.owner, toNano('0.05'), beginCell().storeUint(OP.OwnerTon, 32)
    .storeCoins(bal + toNano('0.05') - toNano('0.1')).endCell()), 117);
  // leaving reserve + owed succeeds
  c.ok(await c.send(c.owner, toNano('0.05'), beginCell().storeUint(OP.OwnerTon, 32)
    .storeCoins(bal + toNano('0.05') - toNano('0.1') - toNano('0.998')).endCell()));
  c.bc.now += 10000;
  const res = await c.send(c.player, toNano('0.02'),
    beginCell().storeUint(OP.Timeout, 32).storeUint(1, 64).endCell());
  c.ok(res);
  const refund = res.transactions.find((t) => {
    const m = t.inMessage;
    return m?.info?.src?.equals(c.address)
      && m.info.dest.equals(c.player.address)
      && m.body.beginParse().remainingBits === 0;
  });
  assert.ok(refund, 'refund sent');
  // full owed refund minus the network forward fee on the refund msg
  assert.ok(refund.inMessage.info.value.coins >= toNano('0.997'),
    `refund ${refund.inMessage.info.value.coins}`);
  assert.equal(await c.num('refundOwed'), 0n);
});

test('dead wallet: cannot divert to owner/keeper/token/wallet; locks after accrual', async () => {
  const c = await setup();
  for (const bad of [c.owner.address, c.keeper.address, c.token.address, c.jwAddr, c.address]) {
    c.fails(await c.send(c.owner, toNano('0.05'),
      beginCell().storeUint(OP.SetDead, 32).storeAddress(bad).endCell()), 118);
  }
  const other = await c.bc.treasury('dead2');
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetDead, 32).storeAddress(other.address).endCell()));
  // accrue dead cut, then destination is locked
  c.ok(await c.send(c.player, toNano('0.05'), beginCell()
    .storeUint(OP.LotteryEnter, 32).storeUint(10, 64).storeUint(1, 8).endCell()));
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetDead, 32).storeAddress(c.dead.address).endCell()), 101);
});

test('buyback: owner can withdraw pot, nobody else, never more than pot', async () => {
  const c = await setup();
  c.ok(await c.playDiceLoss(10_000n * TOK));
  c.ok(await c.reveal(await c.num('nonce')));
  const bb = await c.num('buybackBalance');
  assert.equal(bb, 500n * TOK); // 5% of 10,000 loss
  const bank0 = await c.num('bank');
  c.fails(await c.send(c.player, toNano('0.05'),
    beginCell().storeUint(OP.OwnerBuyback, 32).storeCoins(1n).endCell()), 100);
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.OwnerBuyback, 32).storeCoins(bb + 1n).endCell()), 116);
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.OwnerBuyback, 32).storeCoins(bb).endCell()));
  assert.equal(await c.num('buybackBalance'), 0n);
  assert.equal(await c.num('bank'), bank0);
});

test('lottery: binary-search draw picks exact winner at 64 entries, cleanup prunes old', async () => {
  const c = await setup({ deposit: 0n });
  const players = [];
  let total = 0n;
  for (let i = 0; i < 64; i++) {
    const p = await c.bc.treasury('lot' + i);
    players.push(p);
    await c.notify(p.address, 100n * TOK, OP.TagDeposit);
    const scrolls = BigInt(i + 1);
    total += scrolls;
    c.ok(await c.send(p, toNano('0.05'), beginCell().storeUint(OP.LotteryEnter, 32)
      .storeUint(scrolls, 64).storeUint(0, 8).endCell()));
  }
  // second enter by player 0: own entry, myScrolls total still exact
  c.ok(await c.send(players[0], toNano('0.05'), beginCell()
    .storeUint(OP.LotteryEnter, 32).storeUint(5, 64).storeUint(0, 8).endCell()));
  total += 5n;
  const mine = await c.get('lotteryEntryOf', c.addrArg(players[0].address));
  assert.equal(mine.readBoolean(), true);
  mine.readBigNumber();
  assert.equal(mine.readBigNumber(), 6n); // 1 + 5
  const reveal = c.chain.reveals[c.idx + 0];
  const beta = lotteryBetaFor({ reveal, round: 1n, totalScrolls: total });
  const winning = Number((BigInt('0x' + beginCell().storeUint(beta, 256)
    .storeUint(0, 32).endCell().hash().toString('hex')) >> 192n) % total);
  // expected winner by prefix walk in JS
  let acc = 0, expected = null;
  for (let i = 0; i < 64; i++) { acc += i + 1; if (winning < acc) { expected = players[i]; break; } }
  if (!expected) expected = players[0]; // tail entry (5 scrolls)
  const vaultBefore = await c.vault(expected.address);
  const pot = total * 10_000_000n;
  c.ok(await c.send(c.owner, toNano('0.005'),
    beginCell().storeUint(OP.CloseLottery, 32).endCell()));
  const res = await c.reveal(await c.num('nonce'));
  c.ok(res);
  assert.ok(c.gas(res) < 120_000n, `lottery reveal gas ${c.gas(res)}`);
  const prize = pot * 90n / 100n;
  assert.equal(await c.vault(expected.address), vaultBefore + prize);
  // cleanup old-round entries; current-round entries untouched
  const p0 = await c.bc.treasury('lot-new');
  await c.notify(p0.address, 100n * TOK, OP.TagDeposit);
  c.ok(await c.send(p0, toNano('0.05'), beginCell().storeUint(OP.LotteryEnter, 32)
    .storeUint(3, 64).storeUint(0, 8).endCell()));
  c.ok(await c.send(c.player, toNano('0.05'), beginCell()
    .storeUint(OP.CleanupLottery, 32).storeUint(1, 64).storeUint(128, 16).endCell()));
  const gone = await c.get('lotteryEntry', [{ type: 'int', value: 1n }]);
  assert.equal(gone.readBoolean(), false);
  const cur = await c.get('lotteryEntryOf', c.addrArg(p0.address));
  assert.equal(cur.readBoolean(), true);
});

test('close-abandoned: no forfeit while paused; forfeits once player could act', async () => {
  const c = await setup();
  // blackjack session that survives the deal (retry players on natural)
  let sessPlayer = null;
  for (let i = 0; i < 12 && !sessPlayer; i++) {
    const p = i === 0 ? c.player : await c.bc.treasury('bj' + i);
    if (i > 0) await c.notify(p.address, 1000n * TOK, OP.TagDeposit);
    c.ok(await c.send(p, toNano('0.005'), beginCell().storeUint(OP.Start, 32)
      .storeUint(8, 8).storeCoins(10n * TOK).storeUint(BigInt(100 + i), 256).endCell()));
    c.ok(await c.reveal(await c.num('nonce')));
    const s = await c.get('sessionOf', c.addrArg(p.address));
    if (s.readBoolean()) sessPlayer = p;
  }
  assert.ok(sessPlayer, 'live blackjack session');
  c.bc.now += 3601;
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetPaused, 32).storeBit(true).endCell()));
  c.fails(await c.send(c.player, toNano('0.05'), beginCell()
    .storeUint(OP.CloseAbandoned, 32).storeAddress(sessPlayer.address).endCell()), 144);
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetPaused, 32).storeBit(false).endCell()));
  const v0 = await c.vault(sessPlayer.address);
  c.ok(await c.send(c.player, toNano('0.05'), beginCell()
    .storeUint(OP.CloseAbandoned, 32).storeAddress(sessPlayer.address).endCell()));
  assert.equal(await c.vault(sessPlayer.address), v0); // wager forfeited
  const s = await c.get('sessionOf', c.addrArg(sessPlayer.address));
  assert.equal(s.readBoolean(), false);
});

test('overflow/oversize rejects: lottery scrolls, tithe, keno cover, lock > vault', async () => {
  const c = await setup();
  c.fails(await c.send(c.player, toNano('0.05'), beginCell()
    .storeUint(OP.LotteryEnter, 32).storeUint(0xFFFFFFFFFFFFFFFFn, 64)
    .storeUint(0, 8).endCell()));
  c.fails(await c.send(c.player, toNano('0.05'),
    beginCell().storeUint(OP.Tithe, 32).storeUint(1_000_001, 64).endCell()), 139);
  // keno 10-pick max stake: reserve 10,000x needs bank cover
  const picks = 0b11111111110n; // numbers 1..10
  c.fails(await c.play(c.player, 10_000n * TOK, toNano('0.005'), 4, 10, picks), 106);
  c.fails(await c.send(c.player, toNano('0.05'), beginCell().storeUint(OP.Lock, 32)
    .storeCoins(2_000_000n * TOK).storeUint(7, 16).endCell()), 105);
  // fake jetton notification from non-wallet cannot credit vault
  const v0 = await c.vault(c.player.address);
  c.fails(await c.send(c.player, toNano('0.05'), beginCell().storeUint(OP.Notify, 32)
    .storeUint(0, 64).storeCoins(1000n * TOK).storeAddress(c.player.address)
    .storeUint(OP.TagDeposit, 32).endCell()), 104);
  assert.equal(await c.vault(c.player.address), v0);
});

test('staker pot: claims never exceed pot; late-locker capture is bounded by pot', async () => {
  const c = await setup();
  c.ok(await c.playDiceLoss(10_000n * TOK));
  c.ok(await c.reveal(await c.num('nonce')));
  assert.equal(await c.num('stakerUndistributed'), 1000n * TOK);
  const atk = await c.bc.treasury('attacker');
  await c.notify(atk.address, 100_000n * TOK, OP.TagDeposit);
  c.ok(await c.send(atk, toNano('0.05'), beginCell().storeUint(OP.Lock, 32)
    .storeCoins(100_000n * TOK).storeUint(7, 16).endCell()));
  c.ok(await c.send(atk, toNano('0.05'),
    beginCell().storeUint(OP.Distribute, 32).endCell()));
  const claimable = (await c.get('claimableOf', c.addrArg(atk.address))).readBigNumber();
  assert.ok(claimable <= 1000n * TOK, 'claim bounded by pot');
  c.ok(await c.send(atk, toNano('0.05'),
    beginCell().storeUint(OP.Claim, 32).endCell()));
  assert.ok((await c.num('stakerPot')) >= 0n);
  c.fails(await c.send(atk, toNano('0.05'),
    beginCell().storeUint(OP.Claim, 32).endCell()), 134); // double claim
});

test('accounting identity under mixed random ops; bank always covers reserved', async () => {
  const c = await setup({ bank: 1_000_000n * TOK, deposit: 0n });
  const players = [c.player, await c.bc.treasury('fz1'), await c.bc.treasury('fz2')];
  let externalIn = 1_000_000n * TOK; // bank fund
  let externalOut = 0n;
  for (const p of players) {
    c.ok(await c.notify(p.address, 200_000n * TOK, OP.TagDeposit));
    externalIn += 200_000n * TOK;
  }
  let rngState = 123456789;
  const rnd = (n) => { rngState = (rngState * 1103515245 + 12345) % 2147483648; return rngState % n; };
  const buckets = async () => {
    let sum = (await c.num('bank')) + (await c.num('stakerPot'))
      + (await c.num('buybackBalance')) + (await c.num('deadPending'))
      + (await c.num('lockedTotal'));
    const lot = await c.get('lotteryData');
    lot.readBigNumber(); lot.readNumber();
    sum += lot.readBigNumber(); // lotteryPot
    for (const p of [...players, c.owner, c.keeper]) sum += await c.vault(p.address);
    return sum;
  };
  for (let step = 0; step < 60; step++) {
    const p = players[rnd(3)];
    const action = rnd(8);
    if (action === 0) { // dice/keno play + reveal
      const game = rnd(2) === 0 ? 0 : 4;
      const r = game === 0
        ? await c.play(p, BigInt(1 + rnd(500)) * TOK)
        : await c.play(p, BigInt(1 + rnd(50)) * TOK, toNano('0.005'), 4, 3, 0b1110n);
      if (c.exit(r) === 0) c.ok(await c.reveal(await c.num('nonce')));
    } else if (action === 1) { // lock
      await c.send(p, toNano('0.05'), beginCell().storeUint(OP.Lock, 32)
        .storeCoins(BigInt(1 + rnd(1000)) * TOK).storeUint([7, 30, 90][rnd(3)], 16).endCell());
    } else if (action === 2) { // tithe + lottery enter
      await c.send(p, toNano('0.05'),
        beginCell().storeUint(OP.Tithe, 32).storeUint(5 + rnd(50), 64).endCell());
      await c.send(p, toNano('0.05'), beginCell().storeUint(OP.LotteryEnter, 32)
        .storeUint(1 + rnd(20), 64).storeUint(rnd(2), 8).endCell());
    } else if (action === 3) { // withdraw some vault
      const v = await c.vault(p.address);
      if (v > TOK) {
        const amt = v / 3n;
        const r = await c.send(p, toNano('0.05'),
          beginCell().storeUint(OP.Withdraw, 32).storeCoins(amt).endCell());
        if (c.exit(r) === 0) externalOut += amt;
      }
    } else if (action === 4) { // distribute + claim
      await c.send(p, toNano('0.05'), beginCell().storeUint(OP.Distribute, 32).endCell());
      await c.send(p, toNano('0.05'), beginCell().storeUint(OP.Claim, 32).endCell());
    } else if (action === 5) { // mines session pick/cashout or timeout
      const r = await c.send(p, toNano('0.005'), beginCell().storeUint(OP.Start, 32)
        .storeUint(7, 8).storeCoins(10n * TOK).storeUint(BigInt(step + 1), 256).endCell());
      if (c.exit(r) === 0) {
        const a = await c.send(p, toNano('0.005'), beginCell().storeUint(OP.Action, 32)
          .storeUint(5, 8).storeUint(rnd(25), 16).storeUint(BigInt(step + 99), 256).endCell());
        if (c.exit(a) === 0) c.ok(await c.reveal(await c.num('nonce')));
        await c.send(p, toNano('0.005'), beginCell().storeUint(OP.Action, 32)
          .storeUint(6, 8).storeUint(0, 16).storeUint(1n, 256).endCell());
      }
    } else if (action === 6) { // owner bank/buyback skim within rules
      const bb = await c.num('buybackBalance');
      if (bb > 0n) {
        const r = await c.send(c.owner, toNano('0.05'),
          beginCell().storeUint(OP.OwnerBuyback, 32).storeCoins(bb).endCell());
        if (c.exit(r) === 0) externalOut += bb;
      }
    } else { // deposit more
      c.ok(await c.notify(p.address, 1000n * TOK, OP.TagDeposit));
      externalIn += 1000n * TOK;
    }
    assert.ok((await c.num('bank')) >= (await c.num('reserved')),
      `bank>=reserved at step ${step}`);
    assert.equal(await buckets(), externalIn - externalOut,
      `accounting identity at step ${step} action ${action}`);
  }
  // close + draw lottery if entries exist; identity still holds
  const lot = await c.get('lotteryData');
  lot.readBigNumber(); lot.readNumber(); lot.readBigNumber(); lot.readBigNumber();
  if (lot.readBigNumber() > 0n) {
    c.ok(await c.send(c.owner, toNano('0.005'),
      beginCell().storeUint(OP.CloseLottery, 32).endCell()));
    c.ok(await c.reveal(await c.num('nonce')));
    assert.equal(await buckets(), externalIn - externalOut);
  }
});
