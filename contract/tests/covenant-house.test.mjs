// Sandbox tests for CovenantHouse.tolk (keeper hash-chain randomness;
// v5 RTP paytables — JS mirrors below are the RTP-v5-spec tables).
// Mocks: a treasury as keeper (commits chains, reveals links) and a
// treasury as houseJettonWallet (sends transfer notifications, receives
// JettonTransfer messages). No real jetton.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { Blockchain } from '@ton/sandbox';
import { Address, Cell, beginCell, contractAddress, toNano } from '@ton/core';
import { compileHouse } from '../scripts/compile.mjs';
import { houseInitData } from '../wrappers/init.mjs';
import { OP, GAME } from '../wrappers/opcodes.ts';
import { buildChain, chainHash, betaFor } from '../wrappers/chain.mjs';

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
  0: [537,202,106,96,48,96,106,202,537],
  1: [2017,336,168,34,25,34,168,336,2017],
  2: [2781,384,144,29,19,29,144,384,2781],
};
function jsMult(game, choice, picks, beta) {
  let counter = 0;
  const draw = (n) => rand(beta, counter++, n);
  if (game === 0) {
    const sum = draw(6) + 1 + draw(6) + 1;
    if (choice === 0) return sum < 7 ? 228 : 0;
    if (choice === 1) return sum > 7 ? 228 : 0;
    if (choice === 2) return sum === 7 ? 570 : 0;
    const ways = [0,0,1,2,3,4,5,6,5,4,3,2,1][sum];
    return sum === choice - 1 ? 3420 / ways : 0;
  }
  if (game === 1) {
    const pocket = draw(37);
    if (choice <= 36) return pocket === choice ? 3500 : 0;
    if (pocket === 0) return 0;
    if (choice === 37) return REDS.has(pocket) ? 195 : 0;
    if (choice === 38) return REDS.has(pocket) ? 0 : 195;
    if (choice === 39) return pocket % 2 === 0 ? 195 : 0;
    if (choice === 40) return pocket % 2 === 1 ? 195 : 0;
    if (choice === 41) return pocket <= 12 ? 293 : 0;
    if (choice === 42) return pocket >= 13 && pocket <= 24 ? 293 : 0;
    if (choice === 43) return pocket >= 25 ? 293 : 0;
    if (choice === 44) return pocket % 3 === 1 ? 293 : 0;
    if (choice === 45) return pocket % 3 === 2 ? 293 : 0;
    return pocket % 3 === 0 ? 293 : 0;
  }
  if (game === 2) {
    // 20-stop weighted strip: STAR5 CHY4 BELL4 GEM3 BAR2 SEVEN2
    const sym = (stop) => stop < 5 ? 0 : stop < 9 ? 1 : stop < 13 ? 2
      : stop < 16 ? 3 : stop < 18 ? 4 : 5;
    const [a, b, c] = [sym(draw(20)), sym(draw(20)), sym(draw(20))];
    if (a === b && b === c) return [400,600,800,1000,1500,6000][a];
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
    // partial-hit tiers x100, top capped at 10,000x
    const KENO = {
      1: {1:380}, 2: {1:30,2:1450}, 3: {2:215,3:5400},
      4: {2:130,3:785,4:15700}, 5: {3:485,4:4350,5:38800},
      6: {3:215,4:860,5:21500,6:86200},
      7: {3:165,4:550,5:4400,6:38500,7:275000},
      8: {4:495,5:2480,6:14900,7:148700,8:495800},
      9: {5:2000,6:10000,7:59900,8:399200,9:1000000},
      10: {5:1010,6:5050,7:25300,8:126300,9:1000000,10:1000000},
    };
    return KENO[choice][hits] ?? 0;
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
    if (choice === 2) return winner === 2 ? 1010 : 0;
    if (winner === 2) return 100;
    return winner === choice ? (choice === 1 ? 186 : 191) : 0;
  }
  // hilo
  const used = new Set();
  const r1 = drawCard(used) % 13, r2 = drawCard(used) % 13;
  if (r2 === r1) return 100;
  return (choice === 0 ? r2 > r1 : r2 < r1) ? 190 : 0;
}
// ---------- harness ----------
// Keeper hash-chain flow: setup commits a chain (keeper = separate
// treasury unless keeperIsOwner), Play carries a playerSeed, Reveal
// settles the oldest pending round. playFor() searches a playerSeed that
// makes the upcoming reveal produce a wanted multiplier, so win/loss
// cases stay deterministic without touching the chain.
async function setup({
  configure = true, dead = true, fundBank = 10_000_000n * TOK,
  deposit = 1_000_000n * TOK, chainLength = 1000, commit = true,
  keeperIsOwner = false, tailSecret = null,
} = {}) {
  const blockchain = await Blockchain.create();
  blockchain.now = 1_700_000_000;
  const owner = await blockchain.treasury('owner');
  const player = await blockchain.treasury('player');
  const keeper = await blockchain.treasury('keeper');
  const jettonWallet = await blockchain.treasury('jetton-wallet'); // mock house jetton wallet
  const deadWallet = await blockchain.treasury('dead');
  const tokenMaster = await blockchain.treasury('token-master');
  const data = houseInitData({ owner: owner.address }); // keeper = owner at deploy
  const address = contractAddress(0, { code, data });
  class House {
    constructor(addr, init) { this.address = addr; this.init = init; }
    async sendRaw(provider, via, value, body) {
      await provider.internal(via, { value, body });
    }
    async getStack(provider, name, args) { return provider.get(name, args); }
  }
  const house = blockchain.openContract(new House(address, { code, data }));
  const ctx = {
    blockchain, owner, player, keeper, jettonWallet, deadWallet,
    tokenMaster, address, house, chain: null, seedCounter: 1000n,
  };

  ctx.send = (via, value, body) => house.sendRaw(via.getSender(), value, body);
  ctx.houseTx = (res) => res.transactions.find(
    (t) => t.inMessage?.info?.dest?.equals(address) && t.description?.type === 'generic');
  ctx.exitCode = (res) => ctx.houseTx(res)?.description.computePhase?.exitCode;
  ctx.ok = (res) => {
    assert.ok(ctx.houseTx(res), 'house tx present');
    assert.equal(ctx.exitCode(res), 0, 'house tx exit 0');
    return res;
  };
  ctx.fails = (res, codeWanted) => {
    assert.ok(ctx.houseTx(res), 'house tx present');
    assert.notEqual(ctx.exitCode(res), 0, 'house tx must fail');
    if (codeWanted !== undefined) assert.equal(ctx.exitCode(res), codeWanted);
    return res;
  };
  ctx.get = async (name, args = []) => (await house.getStack(name, args)).stack;
  ctx.num = async (name) => (await ctx.get(name)).readBigNumber();
  ctx.addrArg = (who) => [{ type: 'slice', cell: beginCell().storeAddress(who).endCell() }];
  ctx.vaultOf = async (who) => (await ctx.get('vaultOf', ctx.addrArg(who))).readBigNumber();
  ctx.pendingOf = async (q) => {
    const s = await ctx.get('pendingOf', [{ type: 'int', value: BigInt(q) }]);
    return {
      found: s.readBoolean(), player: s.readAddressOpt(), stake: s.readBigNumber(),
      game: s.readNumber(), choice: s.readNumber(), deadline: s.readBigNumber(),
      playerSeed: s.readBigNumber(), attached: s.readBigNumber(),
      maxPayout: s.readBigNumber(), linkIndex: s.readNumber(),
    };
  };
  ctx.lastOf = async (who) => {
    const s = await ctx.get('lastOf', ctx.addrArg(who));
    return {
      found: s.readBoolean(), queryId: s.readBigNumber(), beta: s.readBigNumber(),
      reveal: s.readBigNumber(), playerSeed: s.readBigNumber(),
      game: s.readNumber(), choice: s.readNumber(), stake: s.readBigNumber(),
      payout: s.readBigNumber(), multX100: s.readNumber(), timedOut: s.readBoolean(),
    };
  };
  ctx.chainData = async () => {
    const s = await ctx.get('chainData');
    return {
      active: s.readBoolean(), commitment: s.readBigNumber(),
      revealsLeft: s.readNumber(), totalReveals: s.readNumber(),
      nextSet: s.readBoolean(), nextCommitment: s.readBigNumber(),
      nextReveals: s.readNumber(), pendingCount: s.readNumber(),
      headNonce: s.readBigNumber(), paused: s.readBoolean(),
    };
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
  ctx.play = (game, choice, stake, picks = 0n, via = player,
    value = toNano('0.005'), seed = undefined) => {
    const playerSeed = seed ?? (ctx.seedCounter += 1n);
    ctx.lastSeed = playerSeed;
    return ctx.send(via, value, beginCell().storeUint(OP.Play, 32)
      .storeUint(game, 8).storeUint(choice, 16).storeCoins(stake)
      .storeUint(picks, 64).storeUint(playerSeed, 256).endCell());
  };
  // Play with a playerSeed chosen so the link reserved for this round
  // settles at a wanted multiplier. Returns {seed, beta, nonce, reveal, mult}.
  ctx.playFor = async (game, choice, stake, picks, want, via = player, value = toNano('0.005')) => {
    const nonce = (await ctx.num('nonce')) + 1n;
    const pending = Number(await ctx.num('pendingCount'));
    const reveal = ctx.chain.reveals[ctx.chain.idx + pending];
    for (let seed = 1n; seed < 1000000n; seed++) {
      const beta = betaFor({ reveal, playerSeed: seed, player: via.address, nonce, game, choice });
      const mult = jsMult(game, choice, picks, beta);
      if (want(mult)) {
        ctx.ok(await ctx.play(game, choice, stake, picks, via, value, seed));
        return { seed, beta, nonce, reveal, mult };
      }
    }
    throw new Error('no seed found');
  };
  ctx.commitRaw = (commitment, reveals, via = owner, force = undefined) => {
    const b = beginCell().storeUint(OP.CommitChain, 32)
      .storeUint(commitment, 256).storeUint(reveals, 32);
    if (force !== undefined) b.storeBit(force);
    return ctx.send(via, toNano('0.05'), b.endCell());
  };
  ctx.commitChain = async (chainObj, via = owner, force = undefined) => {
    const res = await ctx.commitRaw(chainObj.commitment, chainObj.reveals.length, via, force);
    if (ctx.exitCode(res) === 0 && !ctx.chain) ctx.chain = { ...chainObj, idx: 0 };
    return res;
  };
  ctx.revealRaw = (queryId, revealValue, via = keeper, value = toNano('0.01')) =>
    ctx.send(via, value, beginCell().storeUint(OP.Reveal, 32)
      .storeUint(queryId, 64).storeUint(revealValue, 256).endCell());
  ctx.reveal = async (queryId, via = keeper, value = toNano('0.01')) => {
    const res = await ctx.revealRaw(queryId, ctx.chain.reveals[ctx.chain.idx], via, value);
    if (ctx.exitCode(res) === 0) ctx.chain.idx += 1;
    return res;
  };
  ctx.timeout = (queryId, via = player, op = OP.TimeoutSettle, value = toNano('0.01')) =>
    ctx.send(via, value, beginCell().storeUint(op, 32).storeUint(queryId, 64).endCell());
  ctx.outbound = (res, dest, op) => res.transactions.find((t) => {
    const m = t.inMessage;
    if (!m || m.info.type !== 'internal') return false;
    if (!m.info.src.equals(address) || !m.info.dest.equals(dest)) return false;
    const s = m.body.beginParse();
    return s.remainingBits >= 32 && s.loadUint(32) === op;
  });
  // Plain TON message house -> dest (attach refund); returns its value.
  ctx.refundTo = (res, dest) => {
    const tx = res.transactions.find((t) => {
      const m = t.inMessage;
      return m && m.info.type === 'internal' && m.info.src.equals(address)
        && m.info.dest.equals(dest) && m.body.beginParse().remainingBits === 0;
    });
    return tx ? tx.inMessage.info.value.coins : null;
  };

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
    if (!keeperIsOwner) ctx.ok(await ctx.send(owner, toNano('0.05'),
      beginCell().storeUint(OP.SetKeeper, 32).storeAddress(keeper.address).endCell()));
    if (commit) {
      const chainObj = buildChain(chainLength, tailSecret);
      ctx.ok(await ctx.commitChain(chainObj, owner));
    }
  }
  return ctx;
}

test('setToken/setHouseJettonWallet: owner-only, token first, locked after wallet', async () => {
  const c = await setup({ configure: false });
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetHouseJettonWallet, 32).storeAddress(c.jettonWallet.address).endCell()));
  c.fails(await c.send(c.player, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(c.tokenMaster.address).endCell()));
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(c.tokenMaster.address).endCell()));
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetHouseJettonWallet, 32).storeAddress(c.jettonWallet.address).endCell()));
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(c.deadWallet.address).endCell()));
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetHouseJettonWallet, 32).storeAddress(c.deadWallet.address).endCell()));
  const s = await c.get('token');
  assert.equal(s.readBoolean(), true);
  assert.ok(s.readAddressOpt().equals(c.tokenMaster.address));
  const hd = await c.get('houseData');
  assert.ok(hd.readAddressOpt().equals(c.owner.address)); // 0 owner
  assert.ok(hd.readAddressOpt().equals(c.owner.address)); // 1 keeper = owner at deploy
  assert.ok((await c.get('keeper')).readAddressOpt().equals(c.owner.address));
});

test('guardrails: token/wallet reject owner, house, keeper, token itself', async () => {
  const c = await setup({ configure: false });
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetKeeper, 32).storeAddress(c.keeper.address).endCell()));
  for (const bad of [c.owner.address, c.address, c.keeper.address]) {
    c.fails(await c.send(c.owner, toNano('0.05'),
      beginCell().storeUint(OP.SetToken, 32).storeAddress(bad).endCell()), 118);
  }
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(c.tokenMaster.address).endCell()));
  for (const bad of [c.owner.address, c.address, c.keeper.address, c.tokenMaster.address]) {
    c.fails(await c.send(c.owner, toNano('0.05'),
      beginCell().storeUint(OP.SetHouseJettonWallet, 32).storeAddress(bad).endCell()), 118);
  }
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetHouseJettonWallet, 32).storeAddress(c.jettonWallet.address).endCell()));
});

test('correction: wrong token fixable before wallet set, not after', async () => {
  const c = await setup({ configure: false });
  const wrong = c.deadWallet.address;
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(wrong).endCell()));
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(c.tokenMaster.address).endCell()));
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(wrong).endCell()));
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(c.tokenMaster.address).endCell()));
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetHouseJettonWallet, 32).storeAddress(c.jettonWallet.address).endCell()));
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(wrong).endCell()));
  const s = await c.get('token');
  assert.equal(s.readBoolean(), true);
  assert.ok(s.readAddressOpt().equals(c.tokenMaster.address));
});

test('deposit via notification: raw/either tags, unknown payload, spoof rejected', async () => {
  const c = await setup({ fundBank: 0n, deposit: 0n });
  c.ok(await c.notify(c.player.address, 100n * TOK, OP.TagDeposit, 'raw'));
  c.ok(await c.notify(c.player.address, 50n * TOK, OP.TagDeposit, 'either-inline'));
  c.ok(await c.notify(c.player.address, 25n * TOK, OP.TagDeposit, 'either-ref'));
  c.ok(await c.notify(c.player.address, 10n * TOK, null));
  c.ok(await c.notify(c.player.address, 5n * TOK, 0xdeadbeef));
  assert.equal(await c.vaultOf(c.player.address), 190n * TOK);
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

test('withdraw sends jetton transfer (0.02 TON) and deducts vault', async () => {
  const c = await setup();
  const before = await c.vaultOf(c.player.address);
  const res = await c.send(c.player, toNano('0.05'),
    beginCell().storeUint(OP.Withdraw, 32).storeCoins(123n * TOK).endCell());
  c.ok(res);
  assert.equal(await c.vaultOf(c.player.address), before - 123n * TOK);
  const tx = c.outbound(res, c.jettonWallet.address, OP.JettonTransfer);
  assert.ok(tx, 'jetton transfer to house jetton wallet');
  assert.ok(tx.inMessage.info.value.coins <= toNano('0.02')
    && tx.inMessage.info.value.coins > toNano('0.019'), 'jetton msg attaches 0.02 TON');
  const s = tx.inMessage.body.beginParse();
  s.loadUint(32);
  assert.equal(s.loadUintBig(64) >> 56n, 1n); // OUT_VAULT kind (bounce recredit)
  assert.equal(s.loadCoins(), 123n * TOK);
  assert.ok(s.loadAddress().equals(c.player.address));
  assert.ok(s.loadAddress().equals(c.address));
  c.fails(await c.send(c.player, toNano('0.05'),
    beginCell().storeUint(OP.Withdraw, 32).storeCoins(before).endCell()));
});

test('play escrows stake, reserves max payout + one chain link, stores seed/attach/deadline', async () => {
  const c = await setup();
  const bank0 = await c.num('bank');
  const vault0 = await c.vaultOf(c.player.address);
  const now = c.blockchain.now;
  c.ok(await c.play(GAME.Dice, 0, 100n * TOK, 0n, c.player, toNano('0.005'), 424242n));
  assert.equal(await c.vaultOf(c.player.address), vault0 - 100n * TOK);
  assert.equal(await c.num('bank'), bank0 + 100n * TOK);
  assert.equal(await c.num('reserved'), 228n * TOK);
  assert.equal(await c.num('nonce'), 1n);
  assert.equal(await c.num('pendingCount'), 1n);
  const p = await c.pendingOf(1);
  assert.equal(p.found, true);
  assert.ok(p.player.equals(c.player.address));
  assert.equal(p.stake, 100n * TOK);
  assert.equal(p.deadline, BigInt(now + 600));
  assert.equal(p.playerSeed, 424242n);
  assert.equal(p.attached, toNano('0.005'));
  assert.equal(p.maxPayout, 228n * TOK);
  assert.equal(p.linkIndex, 0);
  // link reserved, not consumed: commitment/revealsLeft unchanged
  const cd = await c.chainData();
  assert.equal(cd.active, true);
  assert.equal(cd.revealsLeft, 1000);
  assert.equal(cd.commitment, chainHash(c.chain.reveals[0]));
  assert.equal(cd.headNonce, 1n);
});

test('reveal win pays vault, refunds attach excess, records proof, advances chain', async () => {
  const c = await setup();
  const bank0 = await c.num('bank');
  const vault0 = await c.vaultOf(c.player.address);
  const played = await c.playFor(GAME.Dice, 0, 100n * TOK, 0n, (m) => m === 228);
  const res = await c.reveal(1);
  c.ok(res);
  assert.equal(await c.vaultOf(c.player.address), vault0 - 100n * TOK + 228n * TOK);
  assert.equal(await c.num('bank'), bank0 + 100n * TOK - 228n * TOK);
  assert.equal(await c.num('reserved'), 0n);
  assert.equal(await c.num('pendingCount'), 0n);
  assert.equal((await c.pendingOf(1)).found, false);
  const refund = c.refundTo(res, c.player.address);
  assert.ok(refund !== null && refund <= toNano('0.003') && refund > toNano('0.0029'),
    `refund 0.005-0.002=0.003, got ${refund}`);
  const last = await c.lastOf(c.player.address);
  assert.equal(last.found, true);
  assert.equal(last.queryId, 1n);
  assert.equal(last.beta, played.beta);
  assert.equal(last.reveal, played.reveal);
  assert.equal(last.playerSeed, played.seed);
  assert.equal(last.multX100, 228);
  assert.equal(last.payout, 228n * TOK);
  assert.equal(last.timedOut, false);
  // beta recomputes from the documented cell layout
  assert.equal(last.beta, betaFor({
    reveal: last.reveal, playerSeed: last.playerSeed,
    player: c.player.address, nonce: last.queryId, game: last.game, choice: last.choice,
  }));
  const cd = await c.chainData();
  assert.equal(cd.commitment, played.reveal); // commitment advanced to the link
  assert.equal(cd.revealsLeft, 999);
  assert.equal(cd.headNonce, 0n);
});

test('reveal loss splits 70/15/10/5, dead cut accrues in deadPending (batched)', async () => {
  const c = await setup();
  const bank0 = await c.num('bank');
  await c.playFor(GAME.Dice, 0, 100n * TOK, 0n, (m) => m === 0);
  const res = await c.reveal(1);
  c.ok(res);
  assert.equal(await c.num('deadPending'), 15n * TOK); // below 10,000 batch threshold
  assert.equal(await c.num('burned'), 0n);
  assert.equal(await c.num('stakerPot'), 10n * TOK);
  assert.equal(await c.num('buybackBalance'), 5n * TOK);
  assert.equal(await c.num('bank'), bank0 + 70n * TOK);
  assert.equal(c.outbound(res, c.jettonWallet.address, OP.JettonTransfer), undefined,
    'no burn transfer below the batch threshold');
});

test('reveal loss without dead wallet keeps 15% in bank', async () => {
  const c = await setup({ dead: false });
  const bank0 = await c.num('bank');
  await c.playFor(GAME.Dice, 0, 100n * TOK, 0n, (m) => m === 0);
  c.ok(await c.reveal(1));
  assert.equal(await c.num('burned'), 0n);
  assert.equal(await c.num('deadPending'), 0n);
  assert.equal(await c.num('stakerPot'), 10n * TOK);
  assert.equal(await c.num('buybackBalance'), 5n * TOK);
  assert.equal(await c.num('bank'), bank0 + 85n * TOK);
});

test('reveal is keeper-only; wrong reveal and non-head queryId rejected, state intact', async () => {
  const c = await setup();
  const vault0 = await c.vaultOf(c.player.address);
  const played = await c.playFor(GAME.Dice, 0, 100n * TOK, 0n, (m) => m === 228);
  c.fails(await c.revealRaw(1, played.reveal, c.player), 119); // not keeper
  c.fails(await c.revealRaw(1, played.reveal, c.owner), 119); // owner is not keeper
  c.fails(await c.revealRaw(1, 12345n), 121); // H(reveal) != commitment
  c.fails(await c.revealRaw(999, played.reveal), 124); // not the oldest pending
  assert.equal((await c.pendingOf(1)).found, true);
  assert.equal(await c.vaultOf(c.player.address), vault0 - 100n * TOK);
  assert.equal((await c.chainData()).revealsLeft, 1000);
  c.ok(await c.reveal(1)); // real reveal still settles
  assert.equal(await c.vaultOf(c.player.address), vault0 + 128n * TOK);
  // reveal with nothing pending
  c.fails(await c.revealRaw(2, c.chain.reveals[c.chain.idx]), 111);
});

test('timeout pays max payout, no loss split, refund, link NOT consumed and reusable', async () => {
  const c = await setup();
  const bank0 = await c.num('bank');
  const vault0 = await c.vaultOf(c.player.address);
  c.ok(await c.play(GAME.Dice, 0, 100n * TOK));
  const cd0 = await c.chainData();
  c.fails(await c.timeout(1), 113); // too early
  const p = await c.pendingOf(1);
  c.blockchain.now = Number(p.deadline) + 1;
  const res = await c.timeout(1, c.owner); // anyone may settle a timeout
  c.ok(res);
  assert.equal(await c.vaultOf(c.player.address), vault0 - 100n * TOK + 228n * TOK);
  assert.equal(await c.num('bank'), bank0 + 100n * TOK - 228n * TOK);
  assert.equal(await c.num('reserved'), 0n);
  assert.equal(await c.num('stakerPot'), 0n); // house fault: no split
  assert.equal(await c.num('buybackBalance'), 0n);
  assert.equal(await c.num('deadPending'), 0n);
  assert.equal(await c.num('burned'), 0n);
  const refund = c.refundTo(res, c.player.address);
  assert.ok(refund !== null && refund <= toNano('0.003') && refund > toNano('0.0029'));
  const last = await c.lastOf(c.player.address);
  assert.equal(last.timedOut, true);
  assert.equal(last.payout, 228n * TOK);
  assert.equal(last.beta, 0n);
  assert.equal(last.reveal, 0n);
  const cd1 = await c.chainData();
  assert.equal(cd1.commitment, cd0.commitment); // link not consumed
  assert.equal(cd1.revealsLeft, cd0.revealsLeft);
  // next round reveals against the same link
  const played = await c.playFor(GAME.Dice, 0, 100n * TOK, 0n, (m) => m === 228);
  assert.equal(played.reveal, c.chain.reveals[0]);
  c.ok(await c.reveal(2));
  assert.equal((await c.lastOf(c.player.address)).timedOut, false);
});

test('play rejected when bank cannot cover max payout (incl. concurrent reserved)', async () => {
  const c = await setup({ fundBank: 10n * TOK, deposit: 1000n * TOK });
  c.fails(await c.play(GAME.Roulette, 7, 100n * TOK));
  assert.equal(await c.vaultOf(c.player.address), 1000n * TOK);
  const c2 = await setup({ fundBank: 150n * TOK, deposit: 1000n * TOK });
  c2.ok(await c2.play(GAME.Dice, 0, 100n * TOK));
  c2.fails(await c2.play(GAME.Dice, 0, 100n * TOK));
});

test('play validation: bad game/choice/stake/TON rejected', async () => {
  const c = await setup();
  c.fails(await c.play(7, 0, 100n * TOK));
  c.fails(await c.play(GAME.Dice, 14, 100n * TOK));
  c.fails(await c.play(GAME.Roulette, 47, 100n * TOK)); // 44/45/46 are columns now
  c.fails(await c.play(GAME.Keno, 3, 100n * TOK, (1n << 1n) | (1n << 2n)));
  c.fails(await c.play(GAME.Dice, 0, TOK / 2n));
  c.fails(await c.play(GAME.Keno, 1, 10001n * TOK, 1n << 5n));
  c.fails(await c.play(GAME.Dice, 0, 100n * TOK, 0n, c.player, toNano('0.004')), 110);
  assert.equal(await c.num('pendingCount'), 0n);
});

test('each game settles at the independently computed multiplier', async () => {
  const c = await setup();
  const cases = [
    { game: GAME.Dice, choice: 8, picks: 0n, want: (m) => m === 570 },
    { game: GAME.Dice, choice: 3, picks: 0n, want: (m) => m === 3420 }, // exact 2: 34.2x
    { game: GAME.Roulette, choice: 7, picks: 0n, want: (m) => m === 3500 },
    { game: GAME.Roulette, choice: 44, picks: 0n, want: (m) => m === 293 }, // column 1
    { game: GAME.Roulette, choice: 37, picks: 0n, want: (m) => m === 195 },
    { game: GAME.Slots, choice: 0, picks: 0n, want: (m) => m >= 150 },
    { game: GAME.Plinko, choice: 2, picks: 0n, want: (m) => m > 0 },
    { game: GAME.Keno, choice: 1, picks: 1n << 5n, want: (m) => m === 380 },
    { game: GAME.Keno, choice: 3, picks: (1n << 1n) | (1n << 2n) | (1n << 3n), want: (m) => m === 5400 },
    // partial hit: 5-pick with exactly 3 hits pays 4.85x
    { game: GAME.Keno, choice: 5, picks: (1n << 1n) | (1n << 2n) | (1n << 3n) | (1n << 4n) | (1n << 5n), want: (m) => m === 485 },
    { game: GAME.Baccarat, choice: 0, picks: 0n, want: (m) => m === 191 },
    { game: GAME.Baccarat, choice: 1, picks: 0n, want: (m) => m === 186 },
    { game: GAME.Baccarat, choice: 2, picks: 0n, want: (m) => m === 1010 },
    { game: GAME.HiLo, choice: 0, picks: 0n, want: (m) => m === 190 },
  ];
  let q = 0;
  for (const { game, choice, picks, want } of cases) {
    q += 1;
    const stake = 10n * TOK;
    const vault0 = await c.vaultOf(c.player.address);
    const played = await c.playFor(game, choice, stake, picks, want);
    const payout = (stake * BigInt(played.mult)) / 100n; // exact, no cap
    c.ok(await c.reveal(q));
    const last = await c.lastOf(c.player.address);
    assert.equal(last.game, game);
    assert.equal(last.beta, played.beta, `game ${game} beta`);
    assert.equal(last.multX100, played.mult, `game ${game} mult`);
    assert.equal(last.payout, payout, `game ${game} payout`);
    assert.equal(await c.vaultOf(c.player.address), vault0 - stake + payout, `game ${game} vault`);
    assert.equal(await c.num('reserved'), 0n);
  }
});

test('partial payout splits only the net loss; keno partial tiers; baccarat tie push', async () => {
  const c = await setup();
  const bank0 = await c.num('bank');
  // plinko low centre bucket pays 0.48x: net loss 52 splits 15/10/5%
  await c.playFor(GAME.Plinko, 0, 100n * TOK, 0n, (m) => m === 48);
  c.ok(await c.reveal(1));
  assert.equal(await c.num('deadPending'), 7n * TOK + (8n * TOK) / 10n);
  assert.equal(await c.num('stakerPot'), 5n * TOK + (2n * TOK) / 10n);
  assert.equal(await c.num('buybackBalance'), 2n * TOK + (6n * TOK) / 10n);
  assert.equal(await c.num('bank'),
    bank0 + 100n * TOK - 48n * TOK - (156n * TOK) / 10n);

  // Keno max stake, 3-pick full card 54x: reserved and payout are
  // stake * mult exactly (540,000) — no absolute payout cap.
  const picks = (1n << 1n) | (1n << 2n) | (1n << 3n);
  await c.playFor(GAME.Keno, 3, 10000n * TOK, picks, (m) => m === 5400);
  assert.equal(await c.num('reserved'), 540000n * TOK);
  c.ok(await c.reveal(2));
  const last = await c.lastOf(c.player.address);
  assert.equal(last.multX100, 5400);
  assert.equal(last.payout, 540000n * TOK);

  const staker0 = await c.num('stakerPot');
  await c.playFor(GAME.Baccarat, 0, 100n * TOK, 0n, (m) => m === 100);
  c.ok(await c.reveal(3));
  assert.equal((await c.lastOf(c.player.address)).payout, 100n * TOK);
  assert.equal(await c.num('stakerPot'), staker0);
});

test('economics: keno partial tiers, reserve = stake * top tier (<=10,000x); baccarat reserves', async () => {
  const c = await setup({ fundBank: 1_000_000_000n * TOK });
  const mask = (n) => { let m = 0n; for (let i = 1; i <= n; i++) m |= 1n << BigInt(i); return m; };
  // reserve = stake * top-tier mult per pick count, exact
  const cases = [
    [1, 100n, 380n], [2, 100n, 1450n], [5, 3n, 1164n], // 3 * 388
    [6, 1n, 862n], [9, 1n, 10000n], [10, 1n, 10000n], // 10,000x cap
    [1, 10000n, 38000n], // max stake; cap rejects 10,001 (validation)
  ];
  let q = 0;
  for (const [pick, stake, reserve] of cases) {
    q += 1;
    c.ok(await c.play(GAME.Keno, pick, stake * TOK, mask(pick)));
    assert.equal((await c.pendingOf(q)).maxPayout, reserve * TOK, `pick ${pick}`);
    assert.equal(await c.num('reserved'), reserve * TOK);
    c.ok(await c.reveal(q));
  }
  assert.equal(await c.num('reserved'), 0n);
  // partial hits pay their tier: 2-pick 1 hit = 0.30x; below-tier = 0
  q += 1;
  await c.playFor(GAME.Keno, 2, 10n * TOK, mask(2), (m) => m === 30);
  c.ok(await c.reveal(q));
  assert.equal((await c.lastOf(c.player.address)).payout, 3n * TOK);
  q += 1;
  await c.playFor(GAME.Keno, 3, 10n * TOK, mask(3), (m) => m === 0);
  c.ok(await c.reveal(q));
  assert.equal((await c.lastOf(c.player.address)).payout, 0n);
  // baccarat reserves: banker 1.86x, player 1.91x, tie 10.10x
  for (const [choice, reserve] of [[1, 186n], [0, 191n], [2, 1010n]]) {
    q += 1;
    c.ok(await c.play(GAME.Baccarat, choice, 100n * TOK));
    assert.equal((await c.pendingOf(q)).maxPayout, reserve * TOK);
    c.ok(await c.reveal(q));
  }
  // Bank-cover check is the house protection: with 10,000 bank a
  // 10-pick 1-token play (10,000 reserve; needs bank+stake >=
  // reserved, i.e. exactly covered) passes, but 2 tokens (20,000
  // reserve) and a 6-pick 100-token play (86,200 reserve) reject.
  const small = await setup({ fundBank: 10000n * TOK, deposit: 1000n * TOK });
  small.fails(await small.play(GAME.Keno, 10, 2n * TOK, mask(10)));
  small.fails(await small.play(GAME.Keno, 6, 100n * TOK, mask(6)));
  assert.equal(await small.num('pendingCount'), 0n);
  assert.equal(await small.num('reserved'), 0n);
});

test('owner withdraw bank: happy path sends jettons to owner, deducts bank', async () => {
  const c = await setup({ fundBank: 1000n * TOK, deposit: 0n });
  const res = await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawBank, 32).storeCoins(400n * TOK).endCell());
  c.ok(res);
  assert.equal(await c.num('bank'), 600n * TOK);
  const tx = c.outbound(res, c.jettonWallet.address, OP.JettonTransfer);
  assert.ok(tx);
  assert.ok(tx.inMessage.info.value.coins <= toNano('0.02')
    && tx.inMessage.info.value.coins > toNano('0.019'), 'jetton msg attaches 0.02 TON');
  const s = tx.inMessage.body.beginParse();
  s.loadUint(32);
  assert.equal(s.loadUintBig(64) >> 56n, 2n); // OUT_BANK kind
  assert.equal(s.loadCoins(), 400n * TOK);
  assert.ok(s.loadAddress().equals(c.owner.address));
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawBank, 32).storeCoins(0).endCell()));
});

test('owner withdraw bank: non-owner rejected, reserved part untouchable', async () => {
  const c = await setup({ fundBank: 1000n * TOK, deposit: 1000n * TOK });
  c.fails(await c.send(c.player, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawBank, 32).storeCoins(1n * TOK).endCell()));
  c.ok(await c.play(GAME.Dice, 0, 100n * TOK));
  assert.equal(await c.num('bank'), 1100n * TOK);
  assert.equal(await c.num('reserved'), 228n * TOK);
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawBank, 32).storeCoins(873n * TOK).endCell()));
  assert.equal(await c.num('bank'), 1100n * TOK);
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawBank, 32).storeCoins(872n * TOK).endCell()));
  assert.equal(await c.num('bank'), 228n * TOK);
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawBank, 32).storeCoins(1n).endCell()));
});

test('owner withdraw TON: sweep above reserve, floor enforced, non-owner rejected', async () => {
  const c = await setup({ configure: false });
  c.ok(await c.send(c.owner, toNano('1'), beginCell().endCell()));
  const balBefore = (await c.blockchain.getContract(c.address)).balance;
  assert.ok(balBefore > toNano('2.5'));
  c.fails(await c.send(c.player, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawTon, 32).storeCoins(toNano('0.5')).endCell()));
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawTon, 32).storeCoins(balBefore).endCell()));
  const ownerBefore = (await c.blockchain.getContract(c.owner.address)).balance;
  const res = await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.OwnerWithdrawTon, 32).storeCoins(toNano('1')).endCell());
  c.ok(res);
  const houseAfter = (await c.blockchain.getContract(c.address)).balance;
  assert.ok(houseAfter >= toNano('0.1'), 'reserve floor kept');
  assert.ok(houseAfter < balBefore - toNano('0.9'));
  const ownerAfter = (await c.blockchain.getContract(c.owner.address)).balance;
  assert.ok(ownerAfter > ownerBefore);
});

// ---------- v3 new behaviour ----------

test('FIFO: reveals settle oldest first, commitment advances link by link', async () => {
  const c = await setup();
  c.ok(await c.play(GAME.Dice, 0, 10n * TOK));
  c.ok(await c.play(GAME.Roulette, 37, 10n * TOK));
  c.ok(await c.play(GAME.Slots, 0, 10n * TOK));
  assert.equal((await c.pendingOf(2)).linkIndex, 1);
  assert.equal((await c.pendingOf(3)).linkIndex, 2);
  // correct link but wrong (non-head) round -> rejected
  c.fails(await c.revealRaw(2, c.chain.reveals[0]), 124);
  c.fails(await c.revealRaw(3, c.chain.reveals[0]), 124);
  for (const q of [1, 2, 3]) {
    const link = c.chain.reveals[c.chain.idx];
    c.ok(await c.reveal(q));
    const cd = await c.chainData();
    assert.equal(cd.commitment, link);
    assert.equal(cd.revealsLeft, 1000 - q);
    assert.equal(cd.pendingCount, 3 - q);
    assert.equal(cd.headNonce, q < 3 ? BigInt(q + 1) : 0n);
  }
  assert.equal(await c.num('reserved'), 0n);
});

test('replayed reveal rejected after the commitment advances', async () => {
  const c = await setup();
  c.ok(await c.play(GAME.Dice, 0, 10n * TOK));
  const link1 = c.chain.reveals[0];
  c.ok(await c.reveal(1));
  c.ok(await c.play(GAME.Dice, 0, 10n * TOK));
  c.fails(await c.revealRaw(2, link1), 121); // replay: H(link1) != link1 commitment
  c.fails(await c.revealRaw(1, c.chain.reveals[1]), 124); // settled round is not head
  c.ok(await c.reveal(2));
});

test('playerSeed mixing changes beta for the same reveal', async () => {
  // unit: same reveal, different seed -> different beta
  const a = await setup({ tailSecret: 777n });
  const b = await setup({ tailSecret: 777n });
  assert.equal(a.chain.reveals[0], b.chain.reveals[0]); // identical chains
  const betaA = betaFor({ reveal: a.chain.reveals[0], playerSeed: 1n, player: a.player.address, nonce: 1, game: 0, choice: 0 });
  const betaB = betaFor({ reveal: a.chain.reveals[0], playerSeed: 2n, player: a.player.address, nonce: 1, game: 0, choice: 0 });
  assert.notEqual(betaA, betaB);
  // on-chain: same link, different seeds -> different settled betas,
  // each exactly betaFor(reveal, seed, player, nonce, game, choice)
  a.ok(await a.play(GAME.Dice, 0, 10n * TOK, 0n, a.player, toNano('0.005'), 1n));
  b.ok(await b.play(GAME.Dice, 0, 10n * TOK, 0n, b.player, toNano('0.005'), 2n));
  a.ok(await a.reveal(1));
  b.ok(await b.reveal(1));
  const lastA = await a.lastOf(a.player.address);
  const lastB = await b.lastOf(b.player.address);
  assert.equal(lastA.reveal, lastB.reveal);
  assert.notEqual(lastA.beta, lastB.beta);
  assert.equal(lastA.beta, betaFor({ reveal: lastA.reveal, playerSeed: 1n, player: a.player.address, nonce: 1, game: 0, choice: 0 }));
  assert.equal(lastB.beta, betaFor({ reveal: lastB.reveal, playerSeed: 2n, player: b.player.address, nonce: 1, game: 0, choice: 0 }));
});

test('rotation: pre-commit next while active, auto-activate on exhaustion', async () => {
  const c = await setup({ chainLength: 2 });
  const next = buildChain(3);
  c.ok(await c.commitRaw(next.commitment, 3, c.owner));
  let cd = await c.chainData();
  assert.equal(cd.nextSet, true);
  assert.equal(cd.nextCommitment, next.commitment);
  assert.equal(cd.nextReveals, 3);
  assert.equal(cd.revealsLeft, 2); // old chain still active
  assert.equal(await c.num('revealsLeft'), 2n);
  assert.equal((await c.get('nextChainSet')).readBoolean(), true);
  // a second pre-commit is rejected, not silently overwritten
  const third = buildChain(5);
  c.fails(await c.commitRaw(third.commitment, 5, c.owner), 123);
  // exhaust the old chain
  c.ok(await c.play(GAME.Dice, 0, 10n * TOK));
  c.ok(await c.reveal(1));
  cd = await c.chainData();
  assert.equal(cd.revealsLeft, 1);
  assert.equal(cd.nextSet, true); // not yet: old chain still has a link
  c.ok(await c.play(GAME.Dice, 0, 10n * TOK));
  c.ok(await c.reveal(2));
  cd = await c.chainData();
  assert.equal(cd.active, true);
  assert.equal(cd.commitment, next.commitment); // next chain activated
  assert.equal(cd.revealsLeft, 3);
  assert.equal(cd.totalReveals, 3);
  assert.equal(cd.nextSet, false);
  // play continues on the new chain
  c.chain = { ...next, idx: 0 };
  c.ok(await c.play(GAME.Dice, 0, 10n * TOK));
  assert.equal((await c.pendingOf(3)).linkIndex, 0);
  c.ok(await c.reveal(3));
});

test('refund amount: attach 0.02 refunds 0.018; minimum attach refunds 0.003', async () => {
  const c = await setup();
  await c.playFor(GAME.Dice, 0, 10n * TOK, 0n, () => true, c.player, toNano('0.02'));
  const res = await c.reveal(1);
  c.ok(res);
  const refund = c.refundTo(res, c.player.address);
  assert.ok(refund !== null && refund <= toNano('0.018') && refund > toNano('0.0179'),
    `refund 0.02-0.002=0.018, got ${refund}`);
  await c.playFor(GAME.Dice, 0, 10n * TOK, 0n, () => true);
  const res2 = await c.reveal(2);
  c.ok(res2);
  const refund2 = c.refundTo(res2, c.player.address);
  assert.ok(refund2 !== null && refund2 <= toNano('0.003') && refund2 > toNano('0.0029'));
});

test('SetKeeper: owner-only, old keeper loses reveal rights, bad address rejected', async () => {
  const c = await setup({ keeperIsOwner: true }); // keeper = owner, chain committed by owner
  c.ok(await c.play(GAME.Dice, 0, 10n * TOK));
  c.fails(await c.revealRaw(1, c.chain.reveals[0], c.keeper), 119);
  c.fails(await c.send(c.player, toNano('0.05'),
    beginCell().storeUint(OP.SetKeeper, 32).storeAddress(c.keeper.address).endCell()), 100);
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetKeeper, 32).storeAddress(c.address).endCell()), 118);
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetKeeper, 32).storeAddress(c.jettonWallet.address).endCell()), 118);
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetKeeper, 32).storeAddress(c.keeper.address).endCell()));
  assert.ok((await c.get('keeper')).readAddressOpt().equals(c.keeper.address));
  c.fails(await c.revealRaw(1, c.chain.reveals[0], c.owner), 119); // owner no longer keeper
  c.ok(await c.reveal(1)); // new keeper settles
});

test('play rejected with no chain or no unreserved link; commit activates when idle', async () => {
  const c = await setup({ commit: false });
  assert.equal((await c.chainData()).active, false);
  c.fails(await c.play(GAME.Dice, 0, 10n * TOK), 120); // no chain at all
  const one = buildChain(1);
  c.ok(await c.commitChain(one, c.owner)); // owner-only; activates immediately
  assert.equal((await c.chainData()).active, true);
  c.ok(await c.play(GAME.Dice, 0, 10n * TOK));
  c.fails(await c.play(GAME.Dice, 0, 10n * TOK), 120); // revealsLeft 1 !> pending 1
  c.ok(await c.reveal(1)); // chain exhausted, no next pre-committed
  assert.equal((await c.chainData()).revealsLeft, 0);
  c.fails(await c.play(GAME.Dice, 0, 10n * TOK), 120);
  const two = buildChain(2);
  c.chain = null;
  c.fails(await c.commitChain(two, c.keeper), 100); // keeper key cannot author a chain
  c.ok(await c.commitChain(two, c.owner)); // exhausted + no pending -> active
  c.ok(await c.play(GAME.Dice, 0, 10n * TOK));
  c.ok(await c.reveal(2));
});

test('CommitChain: owner only (keeper cannot author a known chain), zero rejected, force rules', async () => {
  const c = await setup({ chainLength: 10 });
  const next = buildChain(4);
  c.fails(await c.commitRaw(next.commitment, 4, c.player), 100);
  c.fails(await c.commitRaw(next.commitment, 4, c.keeper), 100); // hot key cannot commit its own known chain
  c.fails(await c.commitRaw(0n, 4, c.owner), 122);
  c.fails(await c.commitRaw(next.commitment, 0, c.owner), 122);
  // force is owner-only and needs no pending rounds
  c.ok(await c.play(GAME.Dice, 0, 10n * TOK));
  c.fails(await c.commitRaw(next.commitment, 4, c.owner, true), 116); // pending exists
  c.fails(await c.commitRaw(next.commitment, 4, c.keeper, true), 100); // keeper cannot force
  c.ok(await c.reveal(1));
  c.ok(await c.commitRaw(next.commitment, 4, c.owner, true)); // replaces active chain
  const cd = await c.chainData();
  assert.equal(cd.commitment, next.commitment);
  assert.equal(cd.revealsLeft, 4);
  assert.equal(cd.totalReveals, 4);
  c.chain = { ...next, idx: 0 };
  c.ok(await c.play(GAME.Dice, 0, 10n * TOK));
  c.ok(await c.reveal(2));
});

test('dead batch: >=10,000 RISER auto-flushes with 0.01 TON msg; FlushDead forces small accrual', async () => {
  const c = await setup();
  // dice loss on 100,000 stake -> dead cut 15,000 >= 10,000 threshold
  await c.playFor(GAME.Dice, 0, 100_000n * TOK, 0n, (m) => m === 0);
  const res = await c.reveal(1);
  c.ok(res);
  assert.equal(await c.num('burned'), 15_000n * TOK);
  assert.equal(await c.num('deadPending'), 0n);
  const tx = c.outbound(res, c.jettonWallet.address, OP.JettonTransfer);
  assert.ok(tx, 'burn transfer sent on auto-flush');
  assert.ok(tx.inMessage.info.value.coins <= toNano('0.01')
    && tx.inMessage.info.value.coins > toNano('0.009'), 'dead msg attaches 0.01 TON');
  const s = tx.inMessage.body.beginParse();
  s.loadUint(32);
  assert.equal(s.loadUintBig(64) >> 56n, 3n); // OUT_DEAD kind
  assert.equal(s.loadCoins(), 15_000n * TOK);
  assert.ok(s.loadAddress().equals(c.deadWallet.address));

  // small accrual: owner FlushDead sends it; non-owner and empty flush fail
  await c.playFor(GAME.Dice, 0, 100n * TOK, 0n, (m) => m === 0);
  c.ok(await c.reveal(2));
  assert.equal(await c.num('deadPending'), 15n * TOK);
  c.fails(await c.send(c.player, toNano('0.05'),
    beginCell().storeUint(OP.FlushDead, 32).endCell()), 100);
  const res2 = await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.FlushDead, 32).endCell());
  c.ok(res2);
  assert.equal(await c.num('deadPending'), 0n);
  assert.equal(await c.num('burned'), 15_015n * TOK);
  const tx2 = c.outbound(res2, c.jettonWallet.address, OP.JettonTransfer);
  assert.ok(tx2);
  const s2 = tx2.inMessage.body.beginParse();
  s2.loadUint(32);
  assert.equal(s2.loadUintBig(64) >> 56n, 3n); // OUT_DEAD kind
  assert.equal(s2.loadCoins(), 15n * TOK);
  assert.ok(s2.loadAddress().equals(c.deadWallet.address));
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.FlushDead, 32).endCell()), 114); // nothing accrued
});

test('houseData stack order is exactly as documented (23 fields)', async () => {
  const c = await setup();
  await c.playFor(GAME.Dice, 0, 100n * TOK, 0n, (m) => m === 0);
  const s = await c.get('houseData');
  assert.ok(s.readAddressOpt().equals(c.owner.address)); // 0 owner
  assert.ok(s.readAddressOpt().equals(c.keeper.address)); // 1 keeper
  assert.equal(s.readBoolean(), true); // 2 tokenSet
  assert.ok(s.readAddressOpt().equals(c.tokenMaster.address)); // 3 token
  assert.equal(s.readBoolean(), true); // 4 walletSet
  assert.ok(s.readAddressOpt().equals(c.jettonWallet.address)); // 5 houseJettonWallet
  assert.equal(s.readBoolean(), true); // 6 deadSet
  assert.ok(s.readAddressOpt().equals(c.deadWallet.address)); // 7 deadWallet
  assert.equal(s.readBigNumber(), 10_000_100n * TOK); // 8 bank (funded + escrowed stake)
  assert.equal(s.readBigNumber(), 0n); // 9 burned
  assert.equal(s.readBigNumber(), 1n); // 10 nonce
  assert.equal(s.readBigNumber(), 0n); // 11 stakerPot
  assert.equal(s.readBigNumber(), 0n); // 12 buybackBalance
  assert.equal(s.readBigNumber(), 228n * TOK); // 13 reserved
  assert.equal(s.readBigNumber(), 0n); // 14 deadPending
  assert.equal(s.readBoolean(), true); // 15 chainActive
  assert.equal(s.readBigNumber(), chainHash(c.chain.reveals[0])); // 16 chainCommitment
  assert.equal(s.readNumber(), 1000); // 17 revealsLeft
  assert.equal(s.readBoolean(), false); // 18 nextChainSet
  assert.equal(s.readBigNumber(), 0n); // 19 nextCommitment
  assert.equal(s.readNumber(), 0); // 20 nextReveals
  assert.equal(s.readNumber(), 1); // 21 pendingCount
  assert.equal(s.readBigNumber(), 1n); // 22 headNonce
});

test('Reclaim opcode is a TimeoutSettle alias (pays max, not just stake)', async () => {
  const c = await setup();
  const vault0 = await c.vaultOf(c.player.address);
  c.ok(await c.play(GAME.Dice, 0, 100n * TOK));
  const p = await c.pendingOf(1);
  c.blockchain.now = Number(p.deadline) + 1;
  c.ok(await c.timeout(1, c.player, OP.Reclaim));
  assert.equal(await c.vaultOf(c.player.address), vault0 + 128n * TOK);
  assert.equal((await c.lastOf(c.player.address)).timedOut, true);
});

test('timeout of a non-head round unlinks it; FIFO reveal continues', async () => {
  const c = await setup();
  c.ok(await c.play(GAME.Dice, 0, 10n * TOK));
  c.ok(await c.play(GAME.Dice, 0, 10n * TOK));
  c.ok(await c.play(GAME.Dice, 0, 10n * TOK));
  const p3 = await c.pendingOf(3);
  c.blockchain.now = Number(p3.deadline) + 1; // all deadlines passed
  c.ok(await c.timeout(2, c.owner)); // middle round times out first
  assert.equal(await c.num('pendingCount'), 2n);
  assert.equal((await c.chainData()).headNonce, 1n);
  c.ok(await c.reveal(1)); // late reveal of the head still works
  assert.equal((await c.chainData()).headNonce, 3n);
  c.ok(await c.reveal(3)); // next link, FIFO preserved
  assert.equal(await c.num('pendingCount'), 0n);
  assert.equal(await c.num('reserved'), 0n);
});

test('chain wrapper: buildChain links hash forward, betaFor is deterministic', () => {
  const { commitment, reveals } = buildChain(5, 999n);
  assert.equal(chainHash(reveals[0]), commitment);
  for (let i = 0; i + 1 < reveals.length; i++) {
    assert.equal(chainHash(reveals[i + 1]), reveals[i]);
  }
  const player = Address.parse('0QCV3K0pACeXF2KtrPRxVJ21ZHG2-zrCHWr51WpFdOZI7jK3');
  const args = { reveal: reveals[0], playerSeed: 42n, player, nonce: 1, game: 0, choice: 0 };
  assert.equal(betaFor(args), betaFor({ ...args })); // deterministic
  assert.notEqual(betaFor(args), betaFor({ ...args, nonce: 2 })); // nonce is bound in
});

test('pause: owner blocks new entries, reveal/timeout still drain, unpause reopens', async () => {
  const c = await setup({ chainLength: 10 });
  c.ok(await c.play(GAME.Dice, 0, 10n * TOK)); // pending before pause
  const setPaused = (via, v) => c.send(via, toNano('0.05'),
    beginCell().storeUint(OP.SetPaused, 32).storeBit(v).endCell());
  c.fails(await setPaused(c.keeper, true), 100); // owner only
  c.ok(await setPaused(c.owner, true));
  assert.equal((await c.chainData()).paused, true);
  c.fails(await c.play(GAME.Dice, 0, 10n * TOK), 144); // no new entries on a leaked chain
  c.ok(await c.reveal(1)); // pending still drains at committed outcome
  c.ok(await setPaused(c.owner, false));
  c.ok(await c.play(GAME.Dice, 0, 10n * TOK));
  c.ok(await c.reveal(2));
});

test('force-rotate drops queued next chain (leaked/garbage next cannot activate later)', async () => {
  const c = await setup({ chainLength: 10 });
  const queued = buildChain(4);
  c.ok(await c.commitChain(queued, c.owner)); // queued as next
  let cd = await c.chainData();
  assert.equal(cd.nextSet, true);
  assert.equal(cd.nextCommitment, queued.commitment);
  const fresh = buildChain(6);
  c.ok(await c.commitRaw(fresh.commitment, 6, c.owner, true)); // force, no pending
  cd = await c.chainData();
  assert.equal(cd.commitment, fresh.commitment);
  assert.equal(cd.nextSet, false); // queued chain dropped, not kept
  assert.equal(cd.nextCommitment, 0n);
  c.chain = { ...fresh, idx: 0 };
  c.ok(await c.play(GAME.Dice, 0, 10n * TOK));
  c.ok(await c.reveal(1));
});
