// Sandbox tests for CovenantHouse.tolk.
// Mocks: a treasury pinned as Fortuna (sends VrfCallback directly, receives
// RequestRandomness) and a treasury as houseJettonWallet (sends transfer
// notifications, receives JettonTransfer messages). No real jetton/Fortuna.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { Blockchain } from '@ton/sandbox';
import { Address, Cell, beginCell, contractAddress, toNano } from '@ton/core';
import { compileHouse } from '../scripts/compile.mjs';
import { houseInitData } from '../wrappers/init.mjs';
import { OP, GAME } from '../wrappers/opcodes.ts';

const TOK = 1_000_000_000n; // 1 token, 9 decimals
let code;
before(async () => {
  const res = await compileHouse();
  code = Cell.fromBase64(res.codeBoc64);
});

// ---------- independent beta-stream / game math (mirrors README spec) ----------
function rand(beta, counter, n) {
  const h = beginCell().storeUint(beta, 256).storeUint(counter, 32).endCell().hash();
  return Number((BigInt('0x' + h.toString('hex')) >> 192n) % BigInt(n));
}
const REDS = new Set([1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36]);
const PLINKO = {
  0: [560,210,110,100,50,100,110,210,560],
  1: [1300,300,130,70,40,70,130,300,1300],
  2: [2900,400,150,30,20,30,150,400,2900],
};
function jsMult(game, choice, picks, beta) {
  let counter = 0;
  const draw = (n) => rand(beta, counter++, n);
  if (game === 0) {
    const sum = draw(6) + 1 + draw(6) + 1;
    if (choice === 0) return sum < 7 ? 230 : 0;
    if (choice === 1) return sum > 7 ? 230 : 0;
    if (choice === 2) return sum === 7 ? 576 : 0;
    const ways = [0,0,1,2,3,4,5,6,5,4,3,2,1][sum];
    return sum === choice - 1 ? Math.floor(3456 / ways) : 0;
  }
  if (game === 1) {
    const pocket = draw(37);
    if (choice <= 36) return pocket === choice ? 3600 : 0;
    if (pocket === 0) return 0;
    if (choice === 37) return REDS.has(pocket) ? 200 : 0;
    if (choice === 38) return REDS.has(pocket) ? 0 : 200;
    if (choice === 39) return pocket % 2 === 0 ? 200 : 0;
    if (choice === 40) return pocket % 2 === 1 ? 200 : 0;
    if (choice === 41) return pocket <= 12 ? 300 : 0;
    if (choice === 42) return pocket >= 13 && pocket <= 24 ? 300 : 0;
    return pocket >= 25 ? 300 : 0;
  }
  if (game === 2) {
    const [a, b, c] = [draw(6), draw(6), draw(6)];
    if (a === b && b === c) return a === 0 ? 2500 : a === 1 ? 1000 : (a === 2 || a === 3) ? 500 : 200;
    return (a === b || b === c || a === c) ? 150 : 0;
  }
  if (game === 3) {
    let rights = 0;
    for (let i = 0; i < 8; i++) if (draw(2) === 1) rights++;
    return PLINKO[choice][rights];
  }
  if (game === 4) {
    const drawn = new Set();
    while (drawn.size < 10) drawn.add(draw(40) + 1);
    let hits = 0;
    for (const n of drawn) if ((picks >> BigInt(n)) & 1n) hits++;
    return hits === choice ? 8000 : 0;
  }
  const drawCard = (used) => {
    for (;;) { const card = draw(52); if (!used.has(card)) { used.add(card); return card; } }
  };
  if (game === 5) {
    const used = new Set();
    const pip = (card) => { const r = card % 13; return r === 0 ? 1 : r >= 9 ? 0 : r + 1; };
    const p1 = drawCard(used), b1 = drawCard(used), p2 = drawCard(used), b2 = drawCard(used);
    let pt = (pip(p1) + pip(p2)) % 10, bt = (pip(b1) + pip(b2)) % 10;
    if (pt < 8 && bt < 8) {
      let third = null;
      if (pt <= 5) { third = drawCard(used); pt = (pt + pip(third)) % 10; }
      const tp = third === null ? null : pip(third);
      const bankerDraw = tp === null ? bt <= 5
        : bt <= 2 ? true : bt === 3 ? tp !== 8 : bt === 4 ? (tp >= 2 && tp <= 7)
        : bt === 5 ? (tp >= 4 && tp <= 7) : bt === 6 ? (tp === 6 || tp === 7) : false;
      if (bankerDraw) bt = (bt + pip(drawCard(used))) % 10;
    }
    const winner = pt > bt ? 0 : bt > pt ? 1 : 2;
    if (choice === 2) return winner === 2 ? 900 : 0;
    if (winner === 2) return 100;
    return winner === choice ? 200 : 0;
  }
  // hilo
  const used = new Set();
  const r1 = drawCard(used) % 13, r2 = drawCard(used) % 13;
  if (r2 === r1) return 100;
  return (choice === 0 ? r2 > r1 : r2 < r1) ? 190 : 0;
}
function findBeta(game, choice, picks, want) {
  for (let beta = 1n; beta < 100000n; beta++) {
    if (want(jsMult(game, choice, picks, beta))) return beta;
  }
  throw new Error('no beta found');
}

// ---------- harness ----------
async function setup({ configure = true, dead = true, fundBank = 10_000_000n * TOK, deposit = 1_000_000n * TOK } = {}) {
  const blockchain = await Blockchain.create();
  const owner = await blockchain.treasury('owner');
  const player = await blockchain.treasury('player');
  const fortuna = await blockchain.treasury('fortuna'); // mock Fortuna
  const jettonWallet = await blockchain.treasury('jetton-wallet'); // mock house jetton wallet
  const deadWallet = await blockchain.treasury('dead');
  const tokenMaster = await blockchain.treasury('token-master');
  const data = houseInitData({ owner: owner.address, fortuna: fortuna.address });
  const address = contractAddress(0, { code, data });
  // Sandbox openContract wraps send*/get* methods: send* returns the
  // SendMessageResult (transactions), get* passes through.
  class House {
    constructor(addr, init) { this.address = addr; this.init = init; }
    async sendRaw(provider, via, value, body) {
      await provider.internal(via, { value, body });
    }
    async getStack(provider, name, args) { return provider.get(name, args); }
  }
  const house = blockchain.openContract(new House(address, { code, data }));
  const ctx = { blockchain, owner, player, fortuna, jettonWallet, deadWallet, tokenMaster, address, house };

  ctx.send = (via, value, body) => house.sendRaw(via.getSender(), value, body);
  ctx.houseTx = (res) => res.transactions.find(
    (t) => t.inMessage?.info?.dest?.equals(address) && t.description?.type === 'generic');
  ctx.ok = (res) => {
    const tx = ctx.houseTx(res);
    assert.ok(tx, 'house tx present');
    assert.equal(tx.description.computePhase?.exitCode, 0, 'house tx exit 0');
    return tx;
  };
  ctx.fails = (res) => {
    const tx = ctx.houseTx(res);
    assert.ok(tx, 'house tx present');
    assert.notEqual(tx.description.computePhase?.exitCode, 0, 'house tx must fail');
    return tx;
  };
  ctx.get = async (name, args = []) => (await house.getStack(name, args)).stack;
  ctx.num = async (name) => (await ctx.get(name)).readBigNumber();
  ctx.vaultOf = async (who) => (await ctx.get('vaultOf',
    [{ type: 'slice', cell: beginCell().storeAddress(who).endCell() }])).readBigNumber();
  ctx.pendingOf = async (q) => {
    const s = await ctx.get('pendingOf', [{ type: 'int', value: BigInt(q) }]);
    return { found: s.readBoolean(), player: s.readAddressOpt(), stake: s.readBigNumber(),
      game: s.readNumber(), choice: s.readNumber(), deadline: s.readBigNumber() };
  };
  ctx.lastOf = async (who) => {
    const s = await ctx.get('lastOf',
      [{ type: 'slice', cell: beginCell().storeAddress(who).endCell() }]);
    return { found: s.readBoolean(), queryId: s.readBigNumber(), beta: s.readBigNumber(),
      game: s.readNumber(), choice: s.readNumber(), stake: s.readBigNumber(),
      payout: s.readBigNumber(), multX100: s.readNumber() };
  };
  ctx.notify = (from, amount, tag, style = 'raw', via = jettonWallet) => {
    const b = beginCell().storeUint(OP.JettonTransferNotification, 32)
      .storeUint(0, 64).storeCoins(amount).storeAddress(from);
    if (tag !== null) {
      if (style === 'raw') b.storeUint(tag, 32);
      else if (style === 'either-inline') b.storeBit(false).storeUint(tag, 32);
      else if (style === 'either-ref') b.storeBit(true).storeRef(beginCell().storeUint(tag, 32).endCell());
    }
    return ctx.send(via, toNano('0.05'), b.endCell());
  };
  ctx.play = (game, choice, stake, picks = 0n, via = player, value = toNano('0.3')) =>
    ctx.send(via, value, beginCell().storeUint(OP.Play, 32).storeUint(game, 8)
      .storeUint(choice, 16).storeCoins(stake).storeUint(picks, 64).endCell());
  ctx.callback = (queryId, beta, via = fortuna) =>
    ctx.send(via, toNano('0.05'), beginCell().storeUint(OP.VrfCallback, 32)
      .storeUint(queryId, 64).storeUint(beta, 256).endCell());
  ctx.outbound = (res, dest, op) => res.transactions.find((t) => {
    const m = t.inMessage;
    if (!m || m.info.type !== 'internal') return false;
    if (!m.info.src.equals(address) || !m.info.dest.equals(dest)) return false;
    const s = m.body.beginParse();
    return s.remainingBits >= 32 && s.loadUint(32) === op;
  });

  ctx.ok(await ctx.send(owner, toNano('2'), beginCell().endCell())); // deploy
  if (configure) {
    ctx.ok(await ctx.send(owner, toNano('0.05'),
      beginCell().storeUint(OP.SetToken, 32).storeAddress(tokenMaster.address).endCell()));
    ctx.ok(await ctx.send(owner, toNano('0.05'),
      beginCell().storeUint(OP.SetHouseJettonWallet, 32).storeAddress(jettonWallet.address).endCell()));
    if (dead) ctx.ok(await ctx.send(owner, toNano('0.05'),
      beginCell().storeUint(OP.SetDeadWallet, 32).storeAddress(deadWallet.address).endCell()));
    if (fundBank > 0n) ctx.ok(await ctx.notify(owner.address, fundBank, OP.TagFundBank));
    if (deposit > 0n) ctx.ok(await ctx.notify(player.address, deposit, OP.TagDeposit));
  }
  return ctx;
}

test('setToken/setHouseJettonWallet: owner-only, token first, locked after wallet', async () => {
  const c = await setup({ configure: false });
  // wallet before token -> fail
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetHouseJettonWallet, 32).storeAddress(c.jettonWallet.address).endCell()));
  // non-owner setToken -> fail
  c.fails(await c.send(c.player, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(c.tokenMaster.address).endCell()));
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(c.tokenMaster.address).endCell()));
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetHouseJettonWallet, 32).storeAddress(c.jettonWallet.address).endCell()));
  // wallet set => token locked forever, wallet once-only
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(c.deadWallet.address).endCell()));
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetHouseJettonWallet, 32).storeAddress(c.deadWallet.address).endCell()));
  const s = await c.get('token');
  assert.equal(s.readBoolean(), true);
  assert.ok(s.readAddressOpt().equals(c.tokenMaster.address));
  const hd = await c.get('houseData');
  assert.ok(hd.readAddressOpt().equals(c.owner.address));
  assert.ok(hd.readAddressOpt().equals(c.fortuna.address));
});

test('v2 guardrails: token/wallet reject owner, house, fortuna, token itself', async () => {
  const c = await setup({ configure: false });
  for (const bad of [c.owner.address, c.address, c.fortuna.address]) {
    const res = await c.send(c.owner, toNano('0.05'),
      beginCell().storeUint(OP.SetToken, 32).storeAddress(bad).endCell());
    assert.equal(c.houseTx(res).description.computePhase.exitCode, 118, 'E_BAD_ADDRESS');
  }
  // the v1 accident (owner address as token) can no longer happen;
  // a real token still sets fine afterwards
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(c.tokenMaster.address).endCell()));
  for (const bad of [c.owner.address, c.address, c.fortuna.address, c.tokenMaster.address]) {
    const res = await c.send(c.owner, toNano('0.05'),
      beginCell().storeUint(OP.SetHouseJettonWallet, 32).storeAddress(bad).endCell());
    assert.equal(c.houseTx(res).description.computePhase.exitCode, 118, 'E_BAD_ADDRESS');
  }
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetHouseJettonWallet, 32).storeAddress(c.jettonWallet.address).endCell()));
});

test('v2 correction: wrong token fixable before wallet set, not after money moves', async () => {
  const c = await setup({ configure: false });
  const wrong = c.deadWallet.address; // some non-jetton address, set by mistake
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(wrong).endCell()));
  // correct it while wallet unset, bank 0, nonce 0
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(c.tokenMaster.address).endCell()));
  let s = await c.get('token');
  assert.equal(s.readBoolean(), true);
  assert.ok(s.readAddressOpt().equals(c.tokenMaster.address));
  // correct again (still in the window), then set wallet => locked
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(wrong).endCell()));
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(c.tokenMaster.address).endCell()));
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetHouseJettonWallet, 32).storeAddress(c.jettonWallet.address).endCell()));
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(wrong).endCell()));
  s = await c.get('token');
  s.readBoolean();
  assert.ok(s.readAddressOpt().equals(c.tokenMaster.address));
});

test('deposit via notification: raw/either tags, unknown payload, spoof rejected', async () => {
  const c = await setup({ fundBank: 0n, deposit: 0n });
  c.ok(await c.notify(c.player.address, 100n * TOK, OP.TagDeposit, 'raw'));
  c.ok(await c.notify(c.player.address, 50n * TOK, OP.TagDeposit, 'either-inline'));
  c.ok(await c.notify(c.player.address, 25n * TOK, OP.TagDeposit, 'either-ref'));
  c.ok(await c.notify(c.player.address, 10n * TOK, null)); // no payload -> deposit
  c.ok(await c.notify(c.player.address, 5n * TOK, 0xdeadbeef)); // unknown -> deposit
  assert.equal(await c.vaultOf(c.player.address), 190n * TOK);
  // spoofed notification straight from player -> rejected, no credit
  c.fails(await c.notify(c.player.address, 999n * TOK, OP.TagDeposit, 'raw', c.player));
  assert.equal(await c.vaultOf(c.player.address), 190n * TOK);
});

test('fund bank: owner tag funds bank, non-owner tag credits vault instead', async () => {
  const c = await setup({ fundBank: 0n, deposit: 0n });
  c.ok(await c.notify(c.owner.address, 1000n * TOK, OP.TagFundBank));
  assert.equal(await c.num('bank'), 1000n * TOK);
  c.ok(await c.notify(c.player.address, 500n * TOK, OP.TagFundBank));
  assert.equal(await c.num('bank'), 1000n * TOK);
  assert.equal(await c.vaultOf(c.player.address), 500n * TOK);
});

test('withdraw sends jetton transfer and deducts vault', async () => {
  const c = await setup();
  const before = await c.vaultOf(c.player.address);
  const res = await c.send(c.player, toNano('0.05'),
    beginCell().storeUint(OP.Withdraw, 32).storeCoins(123n * TOK).endCell());
  c.ok(res);
  assert.equal(await c.vaultOf(c.player.address), before - 123n * TOK);
  const tx = c.outbound(res, c.jettonWallet.address, OP.JettonTransfer);
  assert.ok(tx, 'jetton transfer to house jetton wallet');
  const s = tx.inMessage.body.beginParse();
  s.loadUint(32); s.loadUint(64);
  assert.equal(s.loadCoins(), 123n * TOK);
  assert.ok(s.loadAddress().equals(c.player.address));
  assert.ok(s.loadAddress().equals(c.address)); // responseDestination = house
  // overdraw fails
  c.fails(await c.send(c.player, toNano('0.05'),
    beginCell().storeUint(OP.Withdraw, 32).storeCoins(before).endCell()));
});

test('play escrows stake, reserves max payout, requests Fortuna VRF', async () => {
  const c = await setup();
  const bank0 = await c.num('bank');
  const vault0 = await c.vaultOf(c.player.address);
  const res = await c.play(GAME.Dice, 0, 100n * TOK);
  c.ok(res);
  assert.equal(await c.vaultOf(c.player.address), vault0 - 100n * TOK);
  assert.equal(await c.num('bank'), bank0 + 100n * TOK);
  assert.equal(await c.num('reserved'), 230n * TOK);
  assert.equal(await c.num('nonce'), 1n);
  const p = await c.pendingOf(1);
  assert.equal(p.found, true);
  assert.ok(p.player.equals(c.player.address));
  assert.equal(p.stake, 100n * TOK);
  const req = c.outbound(res, c.fortuna.address, OP.RequestRandomness);
  assert.ok(req, 'RequestRandomness to pinned Fortuna');
  assert.ok(req.inMessage.info.value.coins >= toNano('0.24'), 'request value covers fees+callbackGas');
  const s = req.inMessage.body.beginParse();
  s.loadUint(32);
  assert.equal(s.loadUint(64), 1); // queryId = nonce
  s.loadUintBig(256);
  assert.equal(s.loadCoins(), toNano('0.05')); // callbackGas
});

test('callback win pays vault, clears pending/reserved, records last', async () => {
  const c = await setup();
  const bank0 = await c.num('bank');
  const vault0 = await c.vaultOf(c.player.address);
  c.ok(await c.play(GAME.Dice, 0, 100n * TOK));
  const beta = findBeta(0, 0, 0n, (m) => m === 230);
  c.ok(await c.callback(1, beta));
  assert.equal(await c.vaultOf(c.player.address), vault0 - 100n * TOK + 230n * TOK);
  assert.equal(await c.num('bank'), bank0 + 100n * TOK - 230n * TOK);
  assert.equal(await c.num('reserved'), 0n);
  assert.equal((await c.pendingOf(1)).found, false);
  const last = await c.lastOf(c.player.address);
  assert.equal(last.found, true);
  assert.equal(last.beta, beta);
  assert.equal(last.multX100, 230);
  assert.equal(last.payout, 230n * TOK);
});

test('callback loss splits 70/15/10/5 with dead wallet burn transfer', async () => {
  const c = await setup();
  const bank0 = await c.num('bank');
  c.ok(await c.play(GAME.Dice, 0, 100n * TOK));
  const beta = findBeta(0, 0, 0n, (m) => m === 0);
  const res = await c.callback(1, beta);
  c.ok(res);
  assert.equal(await c.num('burned'), 15n * TOK);
  assert.equal(await c.num('stakerPot'), 10n * TOK);
  assert.equal(await c.num('buybackBalance'), 5n * TOK);
  // bank: +stake escrow, -15 dead -10 staker -5 buyback (70 stays)
  assert.equal(await c.num('bank'), bank0 + 70n * TOK);
  const tx = c.outbound(res, c.jettonWallet.address, OP.JettonTransfer);
  assert.ok(tx, 'burn jetton transfer sent');
  const s = tx.inMessage.body.beginParse();
  s.loadUint(32); s.loadUint(64);
  assert.equal(s.loadCoins(), 15n * TOK);
  assert.ok(s.loadAddress().equals(c.deadWallet.address));
});

test('callback loss without dead wallet keeps 15% in bank', async () => {
  const c = await setup({ dead: false });
  const bank0 = await c.num('bank');
  c.ok(await c.play(GAME.Dice, 0, 100n * TOK));
  c.ok(await c.callback(1, findBeta(0, 0, 0n, (m) => m === 0)));
  assert.equal(await c.num('burned'), 0n);
  assert.equal(await c.num('stakerPot'), 10n * TOK);
  assert.equal(await c.num('buybackBalance'), 5n * TOK);
  assert.equal(await c.num('bank'), bank0 + 85n * TOK);
});

test('spoofed callback ignored; unknown queryId callback does not throw', async () => {
  const c = await setup();
  const vault0 = await c.vaultOf(c.player.address);
  c.ok(await c.play(GAME.Dice, 0, 100n * TOK));
  const beta = findBeta(0, 0, 0n, (m) => m === 230);
  c.ok(await c.callback(1, beta, c.player)); // spoof: ignored, no throw
  assert.equal((await c.pendingOf(1)).found, true);
  assert.equal(await c.vaultOf(c.player.address), vault0 - 100n * TOK);
  c.ok(await c.callback(999, beta)); // unknown queryId from Fortuna: no throw
  c.ok(await c.callback(1, beta)); // real settlement still works
  assert.equal(await c.vaultOf(c.player.address), vault0 + 130n * TOK);
});

test('reclaim after deadline refunds stake; early/non-player rejected', async () => {
  const c = await setup();
  const bank0 = await c.num('bank');
  const vault0 = await c.vaultOf(c.player.address);
  c.ok(await c.play(GAME.Dice, 0, 100n * TOK));
  const reclaim = (via) => c.send(via, toNano('0.05'),
    beginCell().storeUint(OP.Reclaim, 32).storeUint(1, 64).endCell());
  c.fails(await reclaim(c.player)); // too early
  const p = await c.pendingOf(1);
  c.blockchain.now = Number(p.deadline) + 1;
  c.fails(await reclaim(c.owner)); // not the player
  c.ok(await reclaim(c.player));
  assert.equal(await c.vaultOf(c.player.address), vault0);
  assert.equal(await c.num('bank'), bank0);
  assert.equal(await c.num('reserved'), 0n);
  assert.equal((await c.pendingOf(1)).found, false);
});

test('play rejected when bank cannot cover max payout (incl. concurrent reserved)', async () => {
  const c = await setup({ fundBank: 10n * TOK, deposit: 1000n * TOK });
  // roulette straight: max payout 3600 > bank 10 + stake 100
  c.fails(await c.play(GAME.Roulette, 7, 100n * TOK));
  assert.equal(await c.vaultOf(c.player.address), 1000n * TOK);

  const c2 = await setup({ fundBank: 150n * TOK, deposit: 1000n * TOK });
  c2.ok(await c2.play(GAME.Dice, 0, 100n * TOK)); // bank 250 >= reserved 230
  // second identical play: bank 350 < reserved 230 + max 230 -> rejected
  c2.fails(await c2.play(GAME.Dice, 0, 100n * TOK));
});

test('play validation: bad game/choice/stake/TON rejected', async () => {
  const c = await setup();
  c.fails(await c.play(7, 0, 100n * TOK)); // holdem etc. not on-chain
  c.fails(await c.play(GAME.Dice, 14, 100n * TOK));
  c.fails(await c.play(GAME.Roulette, 44, 100n * TOK));
  c.fails(await c.play(GAME.Keno, 3, 100n * TOK, (1n << 1n) | (1n << 2n))); // popcount != choice
  c.fails(await c.play(GAME.Dice, 0, TOK / 2n)); // below min stake
  c.fails(await c.play(GAME.Keno, 1, 10001n * TOK, 1n << 5n)); // keno cap
  c.fails(await c.play(GAME.Dice, 0, 100n * TOK, 0n, c.player, toNano('0.1'))); // too little TON
});

test('each game settles at the independently computed multiplier for a fixed beta', async () => {
  const c = await setup();
  const cases = [
    { game: GAME.Dice, choice: 8, picks: 0n, want: (m) => m === 576 }, // exact sum 7 via 1+7
    { game: GAME.Roulette, choice: 7, picks: 0n, want: (m) => m === 3600 },
    { game: GAME.Slots, choice: 0, picks: 0n, want: (m) => m >= 150 },
    { game: GAME.Plinko, choice: 2, picks: 0n, want: (m) => m > 0 },
    { game: GAME.Keno, choice: 3, picks: (1n << 1n) | (1n << 2n) | (1n << 3n), want: (m) => m === 8000 },
    { game: GAME.Baccarat, choice: 2, picks: 0n, want: (m) => m === 900 },
    { game: GAME.HiLo, choice: 0, picks: 0n, want: (m) => m === 190 },
  ];
  let q = 0;
  for (const { game, choice, picks, want } of cases) {
    q += 1;
    const stake = 10n * TOK;
    const vault0 = await c.vaultOf(c.player.address);
    c.ok(await c.play(game, choice, stake, picks));
    const beta = findBeta(game, choice, picks, want);
    const mult = jsMult(game, choice, picks, beta);
    let payout = (stake * BigInt(mult)) / 100n;
    if (game === GAME.Keno && payout > 10000n * TOK) payout = 10000n * TOK;
    c.ok(await c.callback(q, beta));
    const last = await c.lastOf(c.player.address);
    assert.equal(last.game, game);
    assert.equal(last.multX100, mult, `game ${game} mult`);
    assert.equal(last.payout, payout, `game ${game} payout`);
    assert.equal(await c.vaultOf(c.player.address), vault0 - stake + payout, `game ${game} vault`);
    assert.equal(await c.num('reserved'), 0n);
  }
});

test('partial payout splits only the net loss; keno cap; baccarat tie push', async () => {
  const c = await setup();
  // Plinko low, bucket 4 => 0.5x: stake 100, payout 50, netLoss 50 split.
  const bank0 = await c.num('bank');
  c.ok(await c.play(GAME.Plinko, 0, 100n * TOK));
  c.ok(await c.callback(1, findBeta(3, 0, 0n, (m) => m === 50)));
  assert.equal(await c.num('burned'), 7n * TOK + TOK / 2n); // 15% of 50 = 7.5
  assert.equal(await c.num('stakerPot'), 5n * TOK);
  assert.equal(await c.num('buybackBalance'), 2n * TOK + TOK / 2n);
  assert.equal(await c.num('bank'), bank0 + 100n * TOK - 50n * TOK - 15n * TOK);

  // Keno full card at max stake: 80x would be 800,000, capped at 10,000.
  const picks = (1n << 1n) | (1n << 2n) | (1n << 3n);
  c.ok(await c.play(GAME.Keno, 3, 10000n * TOK, picks));
  assert.equal(await c.num('reserved'), 10000n * TOK); // capped max, not 800k
  c.ok(await c.callback(2, findBeta(4, 3, picks, (m) => m === 8000)));
  const last = await c.lastOf(c.player.address);
  assert.equal(last.multX100, 8000);
  assert.equal(last.payout, 10000n * TOK);

  // Baccarat Player bet on a tie returns the stake (1x push, no split).
  const staker0 = await c.num('stakerPot');
  c.ok(await c.play(GAME.Baccarat, 0, 100n * TOK));
  c.ok(await c.callback(3, findBeta(5, 0, 0n, (m) => m === 100)));
  assert.equal((await c.lastOf(c.player.address)).payout, 100n * TOK);
  assert.equal(await c.num('stakerPot'), staker0);
});

test('owner withdraw bank: happy path sends jettons to owner, deducts bank', async () => {
  const c = await setup({ fundBank: 1000n * TOK, deposit: 0n });
  const res = await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawBank, 32).storeCoins(400n * TOK).endCell());
  c.ok(res);
  assert.equal(await c.num('bank'), 600n * TOK);
  const tx = c.outbound(res, c.jettonWallet.address, OP.JettonTransfer);
  assert.ok(tx, 'jetton transfer to house jetton wallet');
  const s = tx.inMessage.body.beginParse();
  s.loadUint(32); s.loadUint(64);
  assert.equal(s.loadCoins(), 400n * TOK);
  assert.ok(s.loadAddress().equals(c.owner.address));
  // zero amount rejected
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawBank, 32).storeCoins(0).endCell()));
});

test('owner withdraw bank: non-owner rejected, reserved part untouchable', async () => {
  const c = await setup({ fundBank: 1000n * TOK, deposit: 1000n * TOK });
  // non-owner cannot touch the bank at all
  c.fails(await c.send(c.player, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawBank, 32).storeCoins(1n * TOK).endCell()));
  // pending dice game: bank 1100, reserved 230 -> withdrawable 870
  c.ok(await c.play(GAME.Dice, 0, 100n * TOK));
  assert.equal(await c.num('bank'), 1100n * TOK);
  assert.equal(await c.num('reserved'), 230n * TOK);
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawBank, 32).storeCoins(871n * TOK).endCell()));
  assert.equal(await c.num('bank'), 1100n * TOK);
  // exactly bank - reserved works and leaves bank == reserved
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawBank, 32).storeCoins(870n * TOK).endCell()));
  assert.equal(await c.num('bank'), 230n * TOK);
  assert.equal(await c.num('reserved'), 230n * TOK);
  // nothing more can leave while the game is pending
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawBank, 32).storeCoins(1n).endCell()));
});

test('owner withdraw TON: sweep above reserve, floor enforced, non-owner rejected', async () => {
  const c = await setup({ configure: false });
  // house deployed with 2 TON in setup; top up to a known-ish level
  c.ok(await c.send(c.owner, toNano('1'), beginCell().endCell()));
  const balBefore = (await c.blockchain.getContract(c.address)).balance;
  assert.ok(balBefore > toNano('2.5'), 'house holds deploy + top-up TON');
  // non-owner rejected
  c.fails(await c.send(c.player, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawTon, 32).storeCoins(toNano('0.5')).endCell()));
  // sweeping everything (dipping into the 0.1 reserve) rejected
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawTon, 32).storeCoins(balBefore).endCell()));
  // happy sweep: 1 TON to owner
  const ownerBefore = (await c.blockchain.getContract(c.owner.address)).balance;
  const res = await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawTon, 32).storeCoins(toNano('1')).endCell());
  c.ok(res);
  const houseAfter = (await c.blockchain.getContract(c.address)).balance;
  assert.ok(houseAfter >= toNano('0.1'), 'reserve floor kept');
  assert.ok(houseAfter < balBefore - toNano('0.9'), 'TON left the house');
  const ownerAfter = (await c.blockchain.getContract(c.owner.address)).balance;
  assert.ok(ownerAfter > ownerBefore, 'owner received the sweep (net of gas)');
});
