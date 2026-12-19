// Sandbox tests for CovenantHouse sessions (mines/blackjack/hold'em/
// heads-up/two-seat + v5 hi-lo streak & variable mines), locks,
// pilgrimage/faith,
// staker-pot claims, tithe + holy lottery. Deterministic outcomes are
// found by searching a fresh playerSeed whose step beta (computed with
// the exact documented layout) produces the wanted cards/tiles, using
// independent JS mirrors of the contract's draw/payout math.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { Blockchain } from '@ton/sandbox';
import { Cell, beginCell, contractAddress, toNano } from '@ton/core';
import { compileHouse } from '../scripts/compile.mjs';
import { houseInitData } from '../wrappers/init.mjs';
import { OP, GAME, ACTION } from '../wrappers/opcodes.ts';
import { buildChain, betaFor, sessionBetaFor, lotteryBetaFor } from '../wrappers/chain.mjs';

const TOK = 1_000_000_000n;
let code;
before(async () => { code = Cell.fromBase64((await compileHouse()).codeBoc64); });

// ---------- JS mirrors ----------
function rand(beta, counter, n) {
  const h = beginCell().storeUint(beta, 256).storeUint(counter, 32).endCell().hash();
  return Number((BigInt('0x' + h.toString('hex')) >> 192n) % BigInt(n));
}
function unpack(packed) {
  const n = Number(packed & 15n);
  const cards = [];
  for (let i = 0; i < n; i++) cards.push(Number((packed >> BigInt(4 + 6 * i)) & 63n));
  return cards;
}
function drawRemaining(beta, counter, mask) {
  const dealt = [...Array(52).keys()].filter((c) => (mask >> BigInt(c)) & 1n).length;
  let k = rand(beta, counter, 52 - dealt);
  for (let card = 0; card < 52; card++) {
    if ((mask >> BigInt(card)) & 1n) continue;
    if (k === 0) return [card, counter + 1, mask | (1n << BigInt(card))];
    k--;
  }
  throw new Error('no card');
}
function drawN(beta, counter, mask, n) {
  const cards = [];
  for (let i = 0; i < n; i++) {
    const [c, k, m] = drawRemaining(beta, counter, mask);
    cards.push(c); counter = k; mask = m;
  }
  return [cards, counter, mask];
}
function bjTotal(cards) {
  let total = 0, aces = 0;
  for (const card of cards) {
    const rank = card % 13;
    if (rank === 0) { aces++; total += 11; }
    else if (rank >= 9) total += 10;
    else total += rank + 1;
  }
  while (total > 21 && aces > 0) { total -= 10; aces--; }
  return total;
}
const isNatural = (cards) => cards.length === 2 && bjTotal(cards) === 21;
function dealerPlay(beta, counter, mask, dealer) {
  const hand = [...dealer];
  while (hand.length < 2 || bjTotal(hand) < 17) {
    const [c, k, m] = drawRemaining(beta, counter, mask);
    hand.push(c); counter = k; mask = m;
  }
  return hand;
}
function bjPayout(stake, player, dealer, doubled, winX100 = 188n) {
  const wager = doubled ? stake * 2n : stake;
  const you = bjTotal(player), house = bjTotal(dealer);
  const youNat = isNatural(player) && !doubled, houseNat = isNatural(dealer);
  if (you > 21) return 0n;
  if (youNat && houseNat) return wager;
  if (youNat) return (stake * 250n) / 100n;
  if (house > 21 || you > house) return (wager * winX100) / 100n;
  if (you === house) return wager;
  return 0n;
}
const rankValue = (card) => (card % 13 === 0 ? 14 : (card % 13) + 1);
function eval5(cards) {
  const ranks = cards.map(rankValue).sort((a, b) => b - a);
  const flush = cards.every((c) => Math.floor(c / 13) === Math.floor(cards[0] / 13));
  const unique = [...new Set(ranks)];
  let straightHigh = 0;
  if (unique.length === 5 && unique[0] - unique[4] === 4) straightHigh = unique[0];
  if (unique.join() === '14,5,4,3,2') straightHigh = 5;
  const counts = new Map();
  for (const r of ranks) counts.set(r, (counts.get(r) ?? 0) + 1);
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const kick = groups.map(([r]) => r);
  let cat = 0;
  if (straightHigh && flush) cat = 8;
  else if (groups[0][1] === 4) cat = 7;
  else if (groups[0][1] === 3 && groups[1]?.[1] === 2) cat = 6;
  else if (flush) cat = 5;
  else if (straightHigh) cat = 4;
  else if (groups[0][1] === 3) cat = 3;
  else if (groups[0][1] === 2 && groups[1]?.[1] === 2) cat = 2;
  else if (groups[0][1] === 2) cat = 1;
  const high = straightHigh || kick[0];
  return cat * 1e10 + high * 1e8 + kick.reduce((s, r, i) => s + r * 15 ** (4 - i), 0);
}
function bestHand(cards) {
  let best = 0;
  for (let a = 0; a < 7; a++) for (let b = a + 1; b < 7; b++)
    for (let c = b + 1; c < 7; c++) for (let d = c + 1; d < 7; d++)
      for (let e = d + 1; e < 7; e++)
        best = Math.max(best, eval5([cards[a], cards[b], cards[c], cards[d], cards[e]]));
  return best;
}
function qualifies(seven) {
  const counts = new Map();
  for (const c of seven) counts.set(rankValue(c), (counts.get(rankValue(c)) ?? 0) + 1);
  for (const [r, n] of counts) if (n >= 2 && r >= 4) return true;
  return bestHand(seven) >= 2e10;
}
function minesPayout(stake, safe, mineCount = 3) {
  // exact rational floor(stake * 95 * C(25,safe) / (100 * C(25-m,safe))),
  // capped at 1000x stake
  if (safe === 0) return 0n;
  let num = 1n, den = 1n;
  for (let i = 0; i < safe; i++) {
    num *= BigInt(25 - i);
    den *= BigInt(25 - mineCount - i);
  }
  const payout = (stake * 95n * num) / (100n * den);
  return payout > stake * 1000n ? stake * 1000n : payout;
}

// ---------- harness ----------
async function setup({ fundBank = 100_000_000n * TOK, deposit = 10_000_000n * TOK } = {}) {
  const blockchain = await Blockchain.create();
  blockchain.now = 1_700_000_000;
  const owner = await blockchain.treasury('owner');
  const player = await blockchain.treasury('player');
  const player2 = await blockchain.treasury('player2');
  const keeper = await blockchain.treasury('keeper');
  const jettonWallet = await blockchain.treasury('jetton-wallet');
  const deadWallet = await blockchain.treasury('dead');
  const tokenMaster = await blockchain.treasury('token-master');
  const data = houseInitData({ owner: owner.address });
  const address = contractAddress(0, { code, data });
  class House {
    constructor(addr, init) { this.address = addr; this.init = init; }
    async sendRaw(provider, via, value, body) { await provider.internal(via, { value, body }); }
    async getStack(provider, name, args) { return provider.get(name, args); }
  }
  const house = blockchain.openContract(new House(address, { code, data }));
  const ctx = {
    blockchain, owner, player, player2, keeper, jettonWallet, deadWallet,
    tokenMaster, address, house, chain: null, nextSessionId: 1n, seed: 5000n,
  };
  ctx.send = (via, value, body) => house.sendRaw(via.getSender(), value, body);
  ctx.houseTx = (res) => res.transactions.find(
    (t) => t.inMessage?.info?.dest?.equals(address) && t.description?.type === 'generic');
  ctx.exitCode = (res) => ctx.houseTx(res)?.description.computePhase?.exitCode;
  ctx.ok = (res) => { assert.equal(ctx.exitCode(res), 0, 'house tx exit 0'); return res; };
  ctx.fails = (res, wanted) => {
    assert.notEqual(ctx.exitCode(res), 0, 'house tx must fail');
    if (wanted !== undefined) assert.equal(ctx.exitCode(res), wanted);
    return res;
  };
  ctx.get = async (name, args = []) => (await house.getStack(name, args)).stack;
  ctx.num = async (name) => (await ctx.get(name)).readBigNumber();
  ctx.addrArg = (who) => [{ type: 'slice', cell: beginCell().storeAddress(who).endCell() }];
  ctx.numOf = async (name, who) => (await ctx.get(name, ctx.addrArg(who))).readBigNumber();
  ctx.vaultOf = (who) => ctx.numOf('vaultOf', who);
  ctx.notify = (from, amount, tag) => ctx.send(jettonWallet, toNano('0.05'),
    beginCell().storeUint(OP.JettonTransferNotification, 32).storeUint(0, 64)
      .storeCoins(amount).storeAddress(from).storeUint(tag, 32).endCell());
  ctx.sessionOf = async (who) => {
    const s = await ctx.get('sessionOf', ctx.addrArg(who));
    return {
      found: s.readBoolean(), id: s.readBigNumber(), game: s.readNumber(),
      phase: s.readNumber(), stake: s.readBigNumber(), wagered: s.readBigNumber(),
      reservedAmt: s.readBigNumber(), step: s.readNumber(),
      deadline: s.readBigNumber(), pendingQueryId: s.readBigNumber(),
      dealtMask: s.readBigNumber(), cardsA: unpack(s.readBigNumber()),
      cardsB: unpack(s.readBigNumber()), dealer: unpack(s.readBigNumber()),
      board: unpack(s.readBigNumber()), flags: s.readNumber(),
      openedMask: s.readNumber(), safeCount: s.readNumber(),
      playerSeed: s.readBigNumber(), lastBeta: s.readBigNumber(),
      lastReveal: s.readBigNumber(), mineCount: s.readNumber(),
      hiloMultScaled: s.readBigNumber(), hiloHits: s.readNumber(),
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
      headNonce: s.readBigNumber(),
    };
  };
  ctx.upcomingReveal = async () => {
    const pending = (await ctx.chainData()).pendingCount;
    return ctx.chain.reveals[ctx.chain.idx + pending];
  };
  // beta the next queued step will settle with, for a candidate seed
  // Searches always run with an empty reveal queue, so the next step
  // settles against chain.reveals[idx] (no getter round-trip per seed).
  ctx.stepBeta = async ({ seed, who = player, sessionId, step, game, action, arg = 0 }) =>
    sessionBetaFor({
      reveal: ctx.chain.reveals[ctx.chain.idx], playerSeed: seed, player: who.address,
      sessionId, step, game, action, arg,
    });
  ctx.searchSeed = async (want, limit = 2_000_000n) => {
    for (let seed = 1n; seed < limit; seed++) if (await want(seed)) return seed;
    throw new Error('no seed found');
  };
  ctx.start = async (game, stake, seed, via = player, value = toNano('0.005'), arg = undefined) => {
    const body = beginCell().storeUint(OP.StartSession, 32)
      .storeUint(game, 8).storeCoins(stake)
      .storeUint(seed ?? (ctx.seed += 1n), 256);
    if (arg !== undefined) body.storeUint(arg, 16);
    const res = await ctx.send(via, value, body.endCell());
    if (ctx.exitCode(res) === 0) ctx.nextSessionId += 1n;
    return res;
  };
  ctx.act = (action, arg = 0, seed, via = player, value = toNano('0.005')) =>
    ctx.send(via, value, beginCell().storeUint(OP.SessionAction, 32)
      .storeUint(action, 8).storeUint(arg, 16)
      .storeUint(seed ?? (ctx.seed += 1n), 256).endCell());
  ctx.revealNext = async () => {
    const cd = await ctx.chainData();
    assert.ok(cd.headNonce > 0n, 'a reveal is queued');
    const res = await ctx.send(keeper, toNano('0.02'), // poker showdowns need >0.013 TON gas
      beginCell().storeUint(OP.Reveal, 32).storeUint(cd.headNonce, 64)
        .storeUint(ctx.chain.reveals[ctx.chain.idx], 256).endCell());
    if (ctx.exitCode(res) === 0) ctx.chain.idx += 1;
    return res;
  };
  ctx.playSingle = (game, choice, stake, seed, via = player) =>
    ctx.send(via, toNano('0.005'), beginCell().storeUint(OP.Play, 32)
      .storeUint(game, 8).storeUint(choice, 16).storeCoins(stake)
      .storeUint(0n, 64).storeUint(seed, 256).endCell());
  // single dice-under-7 loss by player (for loss-split / staker tests)
  ctx.diceLoss = async (stake, via = player) => {
    const nonce = (await ctx.num('nonce')) + 1n;
    const reveal = await ctx.upcomingReveal();
    for (let seed = 1n; seed < 100000n; seed++) {
      const beta = betaFor({ reveal, playerSeed: seed, player: via.address, nonce, game: 0, choice: 0 });
      const sum = rand(beta, 0, 6) + 1 + rand(beta, 1, 6) + 1;
      if (sum >= 7) {
        ctx.ok(await ctx.playSingle(0, 0, stake, seed, via));
        ctx.ok(await ctx.revealNext());
        return;
      }
    }
    throw new Error('no losing seed');
  };
  ctx.lock = (amount, days, via = player, op = OP.Lock) =>
    ctx.send(via, toNano('0.05'), beginCell().storeUint(op, 32)
      .storeCoins(amount).storeUint(days, 16).endCell());
  ctx.locksOf = async (who) => {
    const s = await ctx.get('locksOf', ctx.addrArg(who));
    return { count: s.readNumber(), head: s.readBigNumber(), tail: s.readBigNumber(), totalLocked: s.readBigNumber() };
  };
  ctx.lockOf = async (id) => {
    const s = await ctx.get('lockOf', [{ type: 'int', value: BigInt(id) }]);
    return {
      found: s.readBoolean(), owner: s.readAddressOpt(), amount: s.readBigNumber(),
      kind: s.readNumber(), days: s.readNumber(), weightX100: s.readNumber(),
      faith: s.readBigNumber(), start: s.readBigNumber(), unlock: s.readBigNumber(),
      prev: s.readBigNumber(), next: s.readBigNumber(),
    };
  };
  ctx.lotteryData = async () => {
    const s = await ctx.get('lotteryData');
    return {
      round: s.readBigNumber(), state: s.readNumber(), pot: s.readBigNumber(),
      carry: s.readBigNumber(), totalScrolls: s.readBigNumber(),
      entryCount: s.readNumber(), head: s.readBigNumber(), tail: s.readBigNumber(),
      closeTime: s.readBigNumber(), lastWinnerEntryId: s.readBigNumber(),
      lastPrize: s.readBigNumber(),
    };
  };
  ctx.lotteryEnter = (scrolls, mode, via = player) =>
    ctx.send(via, toNano('0.05'), beginCell().storeUint(OP.LotteryEnter, 32)
      .storeUint(scrolls, 64).storeUint(mode, 8).endCell());
  ctx.closeLottery = (via = owner) =>
    ctx.send(via, toNano('0.005'), beginCell().storeUint(OP.CloseLottery, 32).endCell());
  ctx.timeoutHead = async (via = player) => {
    const cd = await ctx.chainData();
    return ctx.send(via, toNano('0.01'), beginCell().storeUint(OP.TimeoutSettle, 32)
      .storeUint(cd.headNonce, 64).endCell());
  };

  ctx.ok(await ctx.send(owner, toNano('5'), beginCell().endCell()));
  ctx.ok(await ctx.send(owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(tokenMaster.address).endCell()));
  ctx.ok(await ctx.send(owner, toNano('0.05'),
    beginCell().storeUint(OP.SetHouseJettonWallet, 32).storeAddress(jettonWallet.address).endCell()));
  ctx.ok(await ctx.send(owner, toNano('0.05'),
    beginCell().storeUint(OP.SetDeadWallet, 32).storeAddress(deadWallet.address).endCell()));
  ctx.ok(await ctx.notify(owner.address, fundBank, OP.TagFundBank));
  ctx.ok(await ctx.notify(player.address, deposit, OP.TagDeposit));
  ctx.ok(await ctx.notify(player2.address, deposit, OP.TagDeposit));
  ctx.ok(await ctx.send(owner, toNano('0.05'),
    beginCell().storeUint(OP.SetKeeper, 32).storeAddress(keeper.address).endCell()));
  const chainObj = buildChain(500, 123456789n); // fixed tail: deterministic seed searches
  ctx.chain = { ...chainObj, idx: 0 };
  ctx.ok(await ctx.send(owner, toNano('0.05'), beginCell().storeUint(OP.CommitChain, 32)
    .storeUint(chainObj.commitment, 256).storeUint(chainObj.reveals.length, 32).endCell()));
  return ctx;
}

// ---------- mines ----------
test('mines: safe picks accumulate multiplier, cashout pays exact formula', async () => {
  const c = await setup();
  const stake = 100n * TOK;
  const vault0 = await c.vaultOf(c.player.address);
  c.ok(await c.start(GAME.Mines, stake));
  let sess = await c.sessionOf(c.player.address);
  assert.equal(sess.found, true);
  assert.equal(sess.phase, 1); // awaiting player, no deal reveal
  assert.equal(sess.mineCount, 3); // absent arg defaults to 3
  assert.equal(sess.reservedAmt, stake * 1000n); // 1,000x cap reserve
  assert.equal(await c.num('reserved'), stake * 1000n);
  assert.equal(await c.num('activeSessionCount'), 1n);
  c.fails(await c.act(ACTION.Cashout), 127); // no safe pick yet
  for (let pick = 0; pick < 3; pick++) {
    sess = await c.sessionOf(c.player.address);
    const seed = await c.searchSeed(async (s) => {
      const beta = await c.stepBeta({ seed: s, sessionId: sess.id, step: sess.step + 1, game: GAME.Mines, action: ACTION.Pick, arg: pick });
      return rand(beta, 0, 25 - sess.safeCount) >= 3;
    });
    c.ok(await c.act(ACTION.Pick, pick, seed));
    c.ok(await c.revealNext());
    sess = await c.sessionOf(c.player.address);
    assert.equal(sess.safeCount, pick + 1);
    assert.equal(sess.phase, 1);
  }
  c.fails(await c.act(ACTION.Pick, 0), 127); // tile already open
  const payout = minesPayout(stake, 3, 3); // 0.95*C(25,3)/C(22,3) = 1.4188x
  c.ok(await c.act(ACTION.Cashout));
  assert.equal((await c.sessionOf(c.player.address)).found, false);
  assert.equal(await c.vaultOf(c.player.address), vault0 - stake + payout);
  assert.equal(await c.num('reserved'), 0n);
  const last = await c.lastOf(c.player.address);
  assert.equal(last.game, GAME.Mines);
  assert.equal(last.payout, payout);
});

test('mines: hitting a mine loses stake with loss split', async () => {
  const c = await setup();
  const stake = 100n * TOK;
  const vault0 = await c.vaultOf(c.player.address);
  c.ok(await c.start(GAME.Mines, stake));
  const sess = await c.sessionOf(c.player.address);
  const seed = await c.searchSeed(async (s) => {
    const beta = await c.stepBeta({ seed: s, sessionId: sess.id, step: 1, game: GAME.Mines, action: ACTION.Pick, arg: 7 });
    return rand(beta, 0, 25) < 3;
  });
  c.ok(await c.act(ACTION.Pick, 7, seed));
  c.ok(await c.revealNext());
  assert.equal((await c.sessionOf(c.player.address)).found, false);
  assert.equal(await c.vaultOf(c.player.address), vault0 - stake);
  assert.equal(await c.num('stakerPot'), 10n * TOK);
  assert.equal(await c.num('deadPending'), 15n * TOK);
  assert.equal(await c.num('reserved'), 0n);
});

test('session guards: one active session, no action while awaiting reveal, stake ranges', async () => {
  const c = await setup();
  c.fails(await c.start(GAME.HeadsUp, 19n * TOK), 107); // below 20 min
  c.fails(await c.start(GAME.CasinoHoldem, 5001n * TOK), 107); // ante cap
  c.fails(await c.start(12, 100n * TOK), 108);
  c.ok(await c.start(GAME.Blackjack, 100n * TOK));
  c.fails(await c.start(GAME.Mines, 100n * TOK), 125); // already active
  c.fails(await c.act(ACTION.Hit), 128); // deal reveal still queued
  c.fails(await c.act(ACTION.Hit, 0, undefined, c.player2), 126); // no session
  c.ok(await c.revealNext());
  const sess = await c.sessionOf(c.player.address);
  if (sess.found) { // not settled by a natural
    assert.equal(sess.phase, 1);
    assert.equal(sess.cardsA.length, 2);
    assert.equal(sess.dealer.length, 1); // hole card not dealt yet
  }
});

// ---------- blackjack ----------
async function startBlackjack(c, stake, wantDeal) {
  const sessionId = c.nextSessionId;
  const seed = await c.searchSeed(async (s) => {
    const beta = await c.stepBeta({ seed: s, sessionId, step: 1, game: GAME.Blackjack, action: ACTION.Deal });
    const [cards, counter, mask] = drawN(beta, 0, 0n, 3);
    return wantDeal(cards.slice(0, 2), cards[2], beta, counter, mask);
  });
  c.ok(await c.start(GAME.Blackjack, stake, seed));
  c.ok(await c.revealNext());
  return c.sessionOf(c.player.address);
}
async function standFor(c, sess, wantDealer) {
  const seed = await c.searchSeed(async (s) => {
    const beta = await c.stepBeta({ seed: s, sessionId: sess.id, step: sess.step + 1, game: GAME.Blackjack, action: ACTION.Stand });
    const dealer = dealerPlay(beta, 0, sess.dealtMask, sess.dealer);
    return wantDealer(dealer);
  });
  c.ok(await c.act(ACTION.Stand, 0, seed));
  c.ok(await c.revealNext());
}

test('blackjack: natural pays 2.5x at deal; stand win 1.88x, lose 0, push stake back', async () => {
  // natural
  let c = await setup();
  let vault0 = await c.vaultOf(c.player.address);
  let sess = await startBlackjack(c, 100n * TOK, (p, dup, beta, counter, mask) => {
    if (!isNatural(p)) return false;
    const dealer = dealerPlay(beta, counter, mask, [dup]);
    return !isNatural(dealer);
  });
  assert.equal(sess.found, false);
  assert.equal(await c.vaultOf(c.player.address), vault0 + 150n * TOK);
  assert.equal((await c.lastOf(c.player.address)).payout, 250n * TOK);

  // stand win with 20
  c = await setup();
  vault0 = await c.vaultOf(c.player.address);
  sess = await startBlackjack(c, 100n * TOK, (p) => bjTotal(p) === 20);
  await standFor(c, sess, (d) => bjTotal(d) < 20 || bjTotal(d) > 21);
  assert.equal(await c.vaultOf(c.player.address), vault0 + 88n * TOK); // 1.88x win

  // stand lose with 16 vs dealer 17..21
  c = await setup();
  vault0 = await c.vaultOf(c.player.address);
  sess = await startBlackjack(c, 100n * TOK, (p) => bjTotal(p) === 16);
  await standFor(c, sess, (d) => bjTotal(d) >= 17 && bjTotal(d) <= 21);
  assert.equal(await c.vaultOf(c.player.address), vault0 - 100n * TOK);
  assert.equal(await c.num('stakerPot'), 10n * TOK);

  // push 19 vs 19
  c = await setup();
  vault0 = await c.vaultOf(c.player.address);
  sess = await startBlackjack(c, 100n * TOK, (p) => bjTotal(p) === 19);
  await standFor(c, sess, (d) => bjTotal(d) === 19);
  assert.equal(await c.vaultOf(c.player.address), vault0);
});

test('blackjack: hit to 21 settles vs dealer; bust loses; double hard 11 wins 3.76x stake', async () => {
  // hit bust
  let c = await setup();
  let vault0 = await c.vaultOf(c.player.address);
  let sess = await startBlackjack(c, 100n * TOK, (p) => bjTotal(p) === 16);
  let seed = await c.searchSeed(async (s) => {
    const beta = await c.stepBeta({ seed: s, sessionId: sess.id, step: sess.step + 1, game: GAME.Blackjack, action: ACTION.Hit });
    const [card] = drawRemaining(beta, 0, sess.dealtMask);
    return bjTotal([...sess.cardsA, card]) > 21;
  });
  c.ok(await c.act(ACTION.Hit, 0, seed));
  c.ok(await c.revealNext());
  assert.equal((await c.sessionOf(c.player.address)).found, false);
  assert.equal(await c.vaultOf(c.player.address), vault0 - 100n * TOK);

  // double hard 11 -> 21, dealer below
  c = await setup();
  vault0 = await c.vaultOf(c.player.address);
  sess = await startBlackjack(c, 100n * TOK, (p) => {
    const hard = p.reduce((t, card) => t + (card % 13 === 0 ? 1 : card % 13 >= 9 ? 10 : (card % 13) + 1), 0);
    return hard === 11 && !isNatural(p);
  });
  c.fails(await c.act(ACTION.Split), 127); // not a pair (hard 11 pair would be... 11 is not a pair total of equal ranks except none)
  seed = await c.searchSeed(async (s) => {
    const beta = await c.stepBeta({ seed: s, sessionId: sess.id, step: sess.step + 1, game: GAME.Blackjack, action: ACTION.Double });
    const [card, counter, mask] = drawRemaining(beta, 0, sess.dealtMask);
    if (bjTotal([...sess.cardsA, card]) !== 21) return false;
    const dealer = dealerPlay(beta, counter, mask, sess.dealer);
    return bjTotal(dealer) < 21;
  });
  c.ok(await c.act(ACTION.Double, 0, seed));
  assert.equal((await c.sessionOf(c.player.address)).wagered, 200n * TOK);
  c.ok(await c.revealNext());
  assert.equal(await c.vaultOf(c.player.address), vault0 - 200n * TOK + 376n * TOK); // 2 wagered * 1.88
  assert.equal(await c.num('reserved'), 0n);

  // double not allowed on 20
  c = await setup();
  sess = await startBlackjack(c, 100n * TOK, (p) => bjTotal(p) === 20);
  c.fails(await c.act(ACTION.Double), 127);
});

test('blackjack: split pair plays two hands, payout matches JS mirror', async () => {
  const c = await setup();
  const stake = 100n * TOK;
  const vault0 = await c.vaultOf(c.player.address);
  let sess = await startBlackjack(c, stake, (p) =>
    p[0] % 13 === p[1] % 13 && p[0] % 13 !== 0 && bjTotal(p) === 16);
  const seed = await c.searchSeed(async (s) => {
    const beta = await c.stepBeta({ seed: s, sessionId: sess.id, step: sess.step + 1, game: GAME.Blackjack, action: ACTION.Split });
    const [cards] = drawN(beta, 0, sess.dealtMask, 2);
    const a = [sess.cardsA[0], cards[0]], b = [sess.cardsA[1], cards[1]];
    return bjTotal(a) >= 18 && bjTotal(b) >= 18;
  });
  c.ok(await c.act(ACTION.Split, 0, seed));
  c.ok(await c.revealNext());
  sess = await c.sessionOf(c.player.address);
  assert.equal(sess.wagered, 200n * TOK);
  assert.equal(sess.cardsA.length, 2);
  assert.equal(sess.cardsB.length, 2);
  assert.equal(sess.flags & 4, 0); // hand A active
  c.ok(await c.act(ACTION.Stand)); // advance to hand B, no reveal
  sess = await c.sessionOf(c.player.address);
  assert.equal(sess.flags & 4, 4);
  // final stand: predict dealer + payout exactly
  const standSeed = await c.searchSeed(async () => true);
  const beta = await c.stepBeta({ seed: standSeed, sessionId: sess.id, step: sess.step + 1, game: GAME.Blackjack, action: ACTION.Stand });
  const dealer = dealerPlay(beta, 0, sess.dealtMask, sess.dealer);
  const expected = bjPayout(stake, sess.cardsA, dealer, false)
    + bjPayout(stake, sess.cardsB, dealer, false);
  c.ok(await c.act(ACTION.Stand, 0, standSeed));
  c.ok(await c.revealNext());
  assert.equal((await c.lastOf(c.player.address)).payout, expected);
  assert.equal(await c.vaultOf(c.player.address), vault0 - 200n * TOK + expected);
  assert.equal(await c.num('reserved'), 0n);
});

test('blackjack: split aces take one card each and settle immediately', async () => {
  const c = await setup();
  const stake = 100n * TOK;
  const vault0 = await c.vaultOf(c.player.address);
  const sess = await startBlackjack(c, stake, (p) => p[0] % 13 === 0 && p[1] % 13 === 0);
  const seed = 424242n;
  const beta = await c.stepBeta({ seed, sessionId: sess.id, step: sess.step + 1, game: GAME.Blackjack, action: ACTION.Split });
  const [cards, counter, mask] = drawN(beta, 0, sess.dealtMask, 2);
  const a = [sess.cardsA[0], cards[0]], b = [sess.cardsA[1], cards[1]];
  const dealer = dealerPlay(beta, counter, mask, sess.dealer);
  const expected = bjPayout(stake, a, dealer, false) + bjPayout(stake, b, dealer, false);
  c.ok(await c.act(ACTION.Split, 0, seed));
  c.ok(await c.revealNext());
  assert.equal((await c.sessionOf(c.player.address)).found, false);
  assert.equal((await c.lastOf(c.player.address)).payout, expected);
  assert.equal(await c.vaultOf(c.player.address), vault0 - 200n * TOK + expected);
});

// ---------- casino hold'em ----------
async function startHoldem(c, ante) {
  c.ok(await c.start(GAME.CasinoHoldem, ante));
  c.ok(await c.revealNext());
  const sess = await c.sessionOf(c.player.address);
  assert.equal(sess.cardsA.length, 2);
  assert.equal(sess.board.length, 3); // flop
  assert.equal(sess.dealer.length, 0); // dealer hole not dealt before call
  return sess;
}
function holdemOutcome(sess, beta) {
  const [cards] = drawN(beta, 0, sess.dealtMask, 4);
  const board = [...sess.board, cards[0], cards[1]];
  const dealerHole = [cards[2], cards[3]];
  const you = bestHand([...sess.cardsA, ...board]);
  const house = bestHand([...dealerHole, ...board]);
  if (!qualifies([...dealerHole, ...board])) return 'noqualify';
  if (you > house) return you >= 8e10 + 14e8 ? 'royal' : 'win';
  if (you === house) return 'push';
  return 'lose';
}
test('casino holdem: fold loses ante; call win 5.96x, no-qualify 3.96x, push 3x, lose 0', async () => {
  const ante = 100n * TOK;
  // fold
  let c = await setup();
  let vault0 = await c.vaultOf(c.player.address);
  await startHoldem(c, ante);
  assert.equal(await c.num('reserved'), ante * 105n);
  c.ok(await c.act(ACTION.Fold));
  assert.equal(await c.vaultOf(c.player.address), vault0 - ante);
  assert.equal(await c.num('reserved'), 0n);

  for (const [want, payoutX100] of [['win', 596n], ['noqualify', 396n], ['push', 300n], ['lose', 0n]]) {
    c = await setup();
    vault0 = await c.vaultOf(c.player.address);
    const sess = await startHoldem(c, ante);
    const seed = await c.searchSeed(async (s) => {
      const beta = await c.stepBeta({ seed: s, sessionId: sess.id, step: sess.step + 1, game: GAME.CasinoHoldem, action: ACTION.Call });
      return holdemOutcome(sess, beta) === want;
    }, 500000n);
    c.ok(await c.act(ACTION.Call, 0, seed));
    assert.equal((await c.sessionOf(c.player.address)).wagered, ante * 3n);
    c.ok(await c.revealNext());
    assert.equal((await c.lastOf(c.player.address)).payout, (ante * payoutX100) / 100n, want);
    assert.equal(await c.vaultOf(c.player.address), vault0 - ante * 3n + (ante * payoutX100) / 100n, want);
    assert.equal(await c.num('reserved'), 0n);
  }
});

// ---------- heads-up ----------
test('heads-up: streets reveal in order, fold loses, showdown win 1.90x / push / lose', async () => {
  const stake = 100n * TOK;
  // fold after flop
  let c = await setup();
  let vault0 = await c.vaultOf(c.player.address);
  c.ok(await c.start(GAME.HeadsUp, stake));
  c.ok(await c.revealNext());
  let sess = await c.sessionOf(c.player.address);
  assert.equal(sess.cardsA.length, 2);
  assert.equal(sess.board.length, 0);
  assert.equal(sess.dealer.length, 0); // seat hole hidden until showdown
  assert.equal(sess.reservedAmt, (stake * 190n) / 100n);
  c.ok(await c.act(ACTION.Check));
  c.ok(await c.revealNext());
  sess = await c.sessionOf(c.player.address);
  assert.equal(sess.board.length, 3);
  c.ok(await c.act(ACTION.Fold));
  assert.equal(await c.vaultOf(c.player.address), vault0 - stake);

  for (const [want, payout] of [['win', (stake * 190n) / 100n], ['push', stake], ['lose', 0n]]) {
    c = await setup();
    vault0 = await c.vaultOf(c.player.address);
    c.ok(await c.start(GAME.HeadsUp, stake));
    c.ok(await c.revealNext());
    c.ok(await c.act(ACTION.Call)); c.ok(await c.revealNext()); // flop
    c.ok(await c.act(ACTION.Check)); c.ok(await c.revealNext()); // turn
    sess = await c.sessionOf(c.player.address);
    assert.equal(sess.board.length, 4);
    const seed = await c.searchSeed(async (s) => {
      const beta = await c.stepBeta({ seed: s, sessionId: sess.id, step: sess.step + 1, game: GAME.HeadsUp, action: ACTION.Call });
      const [cards] = drawN(beta, 0, sess.dealtMask, 3);
      const board = [...sess.board, cards[0]];
      const you = bestHand([...sess.cardsA, ...board]);
      const seat = bestHand([[cards[1], cards[2]], ...board].flat());
      return (you > seat ? 'win' : you === seat ? 'push' : 'lose') === want;
    }, 500000n);
    c.ok(await c.act(ACTION.Call, 0, seed)); // river + showdown
    c.ok(await c.revealNext());
    assert.equal((await c.lastOf(c.player.address)).payout, payout, want);
    assert.equal(await c.vaultOf(c.player.address), vault0 - stake + payout, want);
    assert.equal(await c.num('reserved'), 0n);
  }
});

// ---------- two-seat ----------
test('two-seat: both seats wager, hit/stand per seat, win/push/lose vs dealer', async () => {
  const stake = 100n * TOK;
  for (const want of ['win', 'push', 'lose']) {
    const c = await setup();
    const vault0 = await c.vaultOf(c.player.address);
    const sessionId = c.nextSessionId;
    const seed = await c.searchSeed(async (s) => {
      const beta = await c.stepBeta({ seed: s, sessionId, step: 1, game: GAME.TwoSeat, action: ACTION.Deal });
      const [cards] = drawN(beta, 0, 0n, 5);
      const a = cards.slice(0, 2), b = cards.slice(2, 4);
      return bjTotal(a) === 20 && bjTotal(b) === 20; // dealer 20 pushes both
    });
    c.ok(await c.start(GAME.TwoSeat, stake, seed));
    c.ok(await c.revealNext());
    let sess = await c.sessionOf(c.player.address);
    assert.equal(sess.wagered, stake * 2n);
    assert.equal(sess.reservedAmt, stake * 5n);
    assert.equal(sess.dealer.length, 1);
    c.ok(await c.act(ACTION.Stand)); // seat A stands, advance to B
    sess = await c.sessionOf(c.player.address);
    assert.equal(sess.flags & 4, 4);
    const standSeed = await c.searchSeed(async (s) => {
      const beta = await c.stepBeta({ seed: s, sessionId: sess.id, step: sess.step + 1, game: GAME.TwoSeat, action: ACTION.Stand });
      const dealer = dealerPlay(beta, 0, sess.dealtMask, sess.dealer);
      const payout = bjPayout(stake, sess.cardsA, dealer, false, 193n)
        + bjPayout(stake, sess.cardsB, dealer, false, 193n);
      return want === 'win' ? payout > stake * 2n
        : want === 'push' ? payout === stake * 2n : payout < stake * 2n;
    });
    const beta = await c.stepBeta({ seed: standSeed, sessionId: sess.id, step: sess.step + 1, game: GAME.TwoSeat, action: ACTION.Stand });
    const dealer = dealerPlay(beta, 0, sess.dealtMask, sess.dealer);
    const expected = bjPayout(stake, sess.cardsA, dealer, false, 193n)
      + bjPayout(stake, sess.cardsB, dealer, false, 193n);
    c.ok(await c.act(ACTION.Stand, 0, standSeed));
    c.ok(await c.revealNext());
    assert.equal((await c.lastOf(c.player.address)).payout, expected, want);
    assert.equal(await c.vaultOf(c.player.address), vault0 - stake * 2n + expected, want);
    assert.equal(await c.num('reserved'), 0n);
  }
  // hit seat A to bust advances to seat B
  const c = await setup();
  const sessionId = c.nextSessionId;
  const seed = await c.searchSeed(async (s) => {
    const beta = await c.stepBeta({ seed: s, sessionId, step: 1, game: GAME.TwoSeat, action: ACTION.Deal });
    const [cards] = drawN(beta, 0, 0n, 5);
    return bjTotal(cards.slice(0, 2)) === 16 && !isNatural(cards.slice(2, 4));
  });
  c.ok(await c.start(GAME.TwoSeat, stake, seed));
  c.ok(await c.revealNext());
  let sess = await c.sessionOf(c.player.address);
  const hitSeed = await c.searchSeed(async (s) => {
    const beta = await c.stepBeta({ seed: s, sessionId: sess.id, step: sess.step + 1, game: GAME.TwoSeat, action: ACTION.Hit });
    const [card] = drawRemaining(beta, 0, sess.dealtMask);
    return bjTotal([...sess.cardsA, card]) > 21;
  });
  c.ok(await c.act(ACTION.Hit, 0, hitSeed));
  c.ok(await c.revealNext());
  sess = await c.sessionOf(c.player.address);
  assert.equal(sess.found, true);
  assert.equal(sess.flags & 4, 4); // now seat B
  c.fails(await c.act(ACTION.Double), 127); // no double at two-seat
  c.fails(await c.act(ACTION.Split), 127);
});

// ---------- timeouts both sides ----------
test('keeper timeout on session step pays reserved max, no split, link reusable', async () => {
  const c = await setup();
  const stake = 100n * TOK;
  const vault0 = await c.vaultOf(c.player.address);
  c.ok(await c.start(GAME.Blackjack, stake));
  const cd0 = await c.chainData();
  c.fails(await c.timeoutHead(), 113); // too early
  c.blockchain.now += 601;
  c.ok(await c.timeoutHead(c.owner)); // anyone
  assert.equal(await c.vaultOf(c.player.address), vault0 - stake + stake * 5n);
  assert.equal(await c.num('stakerPot'), 0n);
  assert.equal(await c.num('reserved'), 0n);
  assert.equal((await c.sessionOf(c.player.address)).found, false);
  const last = await c.lastOf(c.player.address);
  assert.equal(last.timedOut, true);
  assert.equal(last.payout, stake * 5n);
  const cd1 = await c.chainData();
  assert.equal(cd1.revealsLeft, cd0.revealsLeft); // link not consumed
  assert.equal(cd1.commitment, cd0.commitment);
  // next session reveals against the same link
  c.ok(await c.start(GAME.Mines, 10n * TOK));
  c.ok(await c.act(ACTION.Pick, 0));
  c.ok(await c.revealNext()); // same link settles the pick
});

test('player abandonment: blackjack forfeits after 3600s, mines pays accrued cashout', async () => {
  const c = await setup();
  const stake = 100n * TOK;
  const vault0 = await c.vaultOf(c.player.address);
  const sess = await startBlackjack(c, stake, (p) => bjTotal(p) === 20);
  const close = (via) => c.send(via, toNano('0.01'), beginCell()
    .storeUint(OP.CloseAbandoned, 32).storeAddress(c.player.address).endCell());
  c.fails(await close(c.owner), 141); // too early
  c.blockchain.now = Number(sess.deadline) + 1;
  c.ok(await close(c.owner)); // anyone
  assert.equal(await c.vaultOf(c.player.address), vault0 - stake);
  assert.equal(await c.num('stakerPot'), 10n * TOK); // loss split on forfeit
  assert.equal(await c.num('reserved'), 0n);

  // mines abandonment pays cash-out value
  const c2 = await setup();
  const vault02 = await c2.vaultOf(c2.player.address);
  c2.ok(await c2.start(GAME.Mines, stake));
  let sess2 = await c2.sessionOf(c2.player.address);
  const seed = await c2.searchSeed(async (s) => {
    const beta = await c2.stepBeta({ seed: s, sessionId: sess2.id, step: 1, game: GAME.Mines, action: ACTION.Pick, arg: 3 });
    return rand(beta, 0, 25) >= 3;
  });
  c2.ok(await c2.act(ACTION.Pick, 3, seed));
  c2.ok(await c2.revealNext());
  sess2 = await c2.sessionOf(c2.player.address);
  c2.blockchain.now = Number(sess2.deadline) + 1;
  c2.ok(await c2.send(c2.owner, toNano('0.01'), beginCell()
    .storeUint(OP.CloseAbandoned, 32).storeAddress(c2.player.address).endCell()));
  const payout = minesPayout(stake, 1, 3); // 0.95*25/22 = 1.0795x
  assert.equal(await c2.vaultOf(c2.player.address), vault02 - stake + payout);
  assert.equal(await c2.num('reserved'), 0n);
});

test('reserved invariant across concurrent single round + sessions; owner cannot touch reserved', async () => {
  const c = await setup({ fundBank: 1000n * TOK, deposit: 10000n * TOK });
  // blackjack 100 (reserve 500), holdem ante 1 reserve 105 by player2, dice 10 reserve 22.8
  c.ok(await c.start(GAME.Blackjack, 100n * TOK));
  c.ok(await c.start(GAME.CasinoHoldem, 1n * TOK, undefined, c.player2));
  c.ok(await c.playSingle(GAME.Dice, 0, 10n * TOK, 777n));
  const reserved = await c.num('reserved');
  assert.equal(reserved, 500n * TOK + 105n * TOK + (228n * TOK) / 10n);
  const bank = await c.num('bank');
  assert.ok(bank >= reserved);
  // owner withdraw beyond bank-reserved fails, exactly bank-reserved works
  c.fails(await c.send(c.owner, toNano('0.05'), beginCell()
    .storeUint(OP.OwnerWithdrawBank, 32).storeCoins(bank - reserved + 1n).endCell()), 116);
  c.ok(await c.send(c.owner, toNano('0.05'), beginCell()
    .storeUint(OP.OwnerWithdrawBank, 32).storeCoins(bank - reserved).endCell()));
  assert.equal(await c.num('bank'), reserved);
  // reveal FIFO: blackjack deal, holdem deal, dice settle
  c.ok(await c.revealNext());
  c.ok(await c.revealNext());
  c.ok(await c.revealNext());
  assert.ok((await c.num('bank')) >= (await c.num('reserved')));
});


// ---------- v5: variable mines + hi-lo streak ----------
test('mines v5: variable mine count arg, reserves, invalid counts rejected', async () => {
  const c = await setup();
  const stake = 100n * TOK;
  c.fails(await c.start(GAME.Mines, stake, undefined, c.player, toNano('0.005'), 4), 109);
  c.fails(await c.start(GAME.Blackjack, stake, undefined, c.player, toNano('0.005'), 10), 109);
  // 10 mines: reserve 1000x cap, first safe step pays 0.95*25/15
  const vault0 = await c.vaultOf(c.player.address);
  c.ok(await c.start(GAME.Mines, stake, undefined, c.player, toNano('0.005'), 10));
  let sess = await c.sessionOf(c.player.address);
  assert.equal(sess.mineCount, 10);
  assert.equal(sess.reservedAmt, stake * 1000n);
  const seed = await c.searchSeed(async (sd) => {
    const beta = await c.stepBeta({ seed: sd, sessionId: sess.id, step: 1, game: GAME.Mines, action: ACTION.Pick, arg: 0 });
    return rand(beta, 0, 25) >= 10;
  });
  c.ok(await c.act(ACTION.Pick, 0, seed));
  c.ok(await c.revealNext());
  c.ok(await c.act(ACTION.Cashout));
  assert.equal((await c.lastOf(c.player.address)).payout, minesPayout(stake, 1, 10));
  assert.equal(await c.vaultOf(c.player.address), vault0 - stake + minesPayout(stake, 1, 10));
  // 24 mines: reserve is the only step's 23.75x; one safe pick auto-cashes
  c.ok(await c.start(GAME.Mines, stake, undefined, c.player, toNano('0.005'), 24));
  sess = await c.sessionOf(c.player.address);
  assert.equal(sess.mineCount, 24);
  assert.equal(sess.reservedAmt, (stake * 2375n) / 100n);
  const seed24 = await c.searchSeed(async (sd) => {
    const beta = await c.stepBeta({ seed: sd, sessionId: sess.id, step: sess.step + 1, game: GAME.Mines, action: ACTION.Pick, arg: 5 });
    return rand(beta, 0, 25) >= 24;
  });
  c.ok(await c.act(ACTION.Pick, 5, seed24));
  c.ok(await c.revealNext());
  assert.equal((await c.sessionOf(c.player.address)).found, false);
  assert.equal((await c.lastOf(c.player.address)).payout, (stake * 2375n) / 100n);
  assert.equal(await c.num('reserved'), 0n);
});

test('mines v5: 3-mine full clear auto-cashes at the 1000x cap', async () => {
  const c = await setup();
  const stake = 10n * TOK;
  const vault0 = await c.vaultOf(c.player.address);
  c.ok(await c.start(GAME.Mines, stake)); // default 3 mines
  for (let pick = 0; pick < 22; pick++) {
    const sess = await c.sessionOf(c.player.address);
    assert.equal(sess.found, true, `pick ${pick}`);
    const seed = await c.searchSeed(async (sd) => {
      const beta = await c.stepBeta({ seed: sd, sessionId: sess.id, step: sess.step + 1, game: GAME.Mines, action: ACTION.Pick, arg: pick });
      return rand(beta, 0, 25 - sess.safeCount) >= 3;
    });
    c.ok(await c.act(ACTION.Pick, pick, seed));
    c.ok(await c.revealNext());
  }
  assert.equal((await c.sessionOf(c.player.address)).found, false);
  // uncapped formula would be 2185x; cap pays exactly 1000x
  assert.equal((await c.lastOf(c.player.address)).payout, stake * 1000n);
  assert.equal(await c.vaultOf(c.player.address), vault0 - stake + stake * 1000n);
  assert.equal(await c.num('reserved'), 0n);
});

async function startHilo(c, stake, wantRank = null) {
  const sessionId = c.nextSessionId;
  let seed;
  if (wantRank !== null) {
    seed = await c.searchSeed(async (sd) => {
      const beta = await c.stepBeta({ seed: sd, sessionId, step: 1, game: GAME.HiLo, action: ACTION.Deal });
      const [card] = drawRemaining(beta, 0, 0n);
      return card % 13 === wantRank;
    });
  }
  c.ok(await c.start(GAME.HiLo, stake, seed));
  c.ok(await c.revealNext());
  return c.sessionOf(c.player.address);
}
// Search a seed whose next hi-lo draw satisfies want(card), act + reveal.
async function hiloStep(c, sess, action, want) {
  const seed = await c.searchSeed(async (sd) => {
    const beta = await c.stepBeta({ seed: sd, sessionId: sess.id, step: sess.step + 1, game: GAME.HiLo, action });
    const [card] = drawRemaining(beta, 0, sess.dealtMask);
    return want(card);
  });
  c.ok(await c.act(action, 0, seed));
  c.ok(await c.revealNext());
  return c.sessionOf(c.player.address);
}
function hiloCounts(sess, action) {
  const cur = sess.cardsA[0] % 13;
  let remaining = 0, match = 0, winning = 0;
  for (let card = 0; card < 52; card++) {
    if ((sess.dealtMask >> BigInt(card)) & 1n) continue;
    remaining++;
    const r = card % 13;
    if (r === cur) match++;
    else if (action === ACTION.Higher ? r > cur : r < cur) winning++;
  }
  return { remaining, match, winning };
}

test('hi-lo streak: deal shows card, hit scales M by (remaining-match)/winning, cashout pays', async () => {
  const c = await setup();
  const stake = 100n * TOK;
  const vault0 = await c.vaultOf(c.player.address);
  let sess = await startHilo(c, stake);
  assert.equal(sess.game, GAME.HiLo);
  assert.equal(sess.phase, 1);
  assert.equal(sess.cardsA.length, 1); // first card shown
  assert.equal(sess.reservedAmt, stake * 20n); // 20x cap reserve
  assert.equal(sess.hiloMultScaled, 950000000000000000n); // M0 = 0.95
  assert.equal(sess.hiloHits, 0);
  c.fails(await c.act(ACTION.Cashout), 127); // no hit yet
  const rank = sess.cardsA[0] % 13;
  const action = rank <= 6 ? ACTION.Higher : ACTION.Lower;
  const { remaining, match, winning } = hiloCounts(sess, action);
  const wantMult = (950000000000000000n * BigInt(remaining - match)) / BigInt(winning);
  sess = await hiloStep(c, sess, action,
    (card) => action === ACTION.Higher ? card % 13 > rank : card % 13 < rank);
  assert.equal(sess.found, true);
  assert.equal(sess.hiloHits, 1);
  assert.equal(sess.hiloMultScaled, wantMult);
  const payout = (stake * wantMult) / 1000000000000000000n;
  c.ok(await c.act(ACTION.Cashout));
  assert.equal((await c.sessionOf(c.player.address)).found, false);
  assert.equal((await c.lastOf(c.player.address)).payout, payout);
  assert.equal(await c.vaultOf(c.player.address), vault0 - stake + payout);
  assert.equal(await c.num('reserved'), 0n);
});

test('hi-lo streak: match pushes and continues, miss loses stake', async () => {
  const c = await setup();
  const stake = 100n * TOK;
  const vault0 = await c.vaultOf(c.player.address);
  let sess = await startHilo(c, stake, 6); // first card rank 7 (index 6)
  // call higher, draw a matching 7: M/hits unchanged, card consumed
  sess = await hiloStep(c, sess, ACTION.Higher, (card) => card % 13 === 6);
  assert.equal(sess.found, true);
  assert.equal(sess.hiloHits, 0);
  assert.equal(sess.hiloMultScaled, 950000000000000000n);
  assert.equal(sess.cardsA[0] % 13, 6);
  // call higher again, draw lower: miss, stake lost with split
  sess = await hiloStep(c, sess, ACTION.Higher, (card) => card % 13 < 6);
  assert.equal(sess.found, false);
  assert.equal((await c.lastOf(c.player.address)).payout, 0n);
  assert.equal(await c.vaultOf(c.player.address), vault0 - stake);
  assert.equal(await c.num('stakerPot'), 10n * TOK);
  assert.equal(await c.num('reserved'), 0n);
});

test('hi-lo streak: crossing 20x auto-cashes at exactly 20x; keeper timeout pays 20x reserve', async () => {
  const c = await setup();
  const stake = 100n * TOK;
  const vault0 = await c.vaultOf(c.player.address);
  // Q (rank 11) -> higher K: M = 0.95*48/4 = 11.4
  let sess = await startHilo(c, stake, 11);
  sess = await hiloStep(c, sess, ACTION.Higher, (card) => card % 13 === 12);
  assert.equal(sess.hiloMultScaled, 11400000000000000000n);
  // K -> lower Q: factor (50-3)/47 = 1, M unchanged
  sess = await hiloStep(c, sess, ACTION.Lower, (card) => card % 13 === 11);
  assert.equal(sess.hiloMultScaled, 11400000000000000000n);
  assert.equal(sess.hiloHits, 2);
  // Q -> higher K again: factor 47/3, M would be 178.6 -> auto-cash 20x
  sess = await hiloStep(c, sess, ACTION.Higher, (card) => card % 13 === 12);
  assert.equal(sess.found, false);
  assert.equal((await c.lastOf(c.player.address)).payout, stake * 20n);
  assert.equal(await c.vaultOf(c.player.address), vault0 - stake + stake * 20n);
  assert.equal(await c.num('reserved'), 0n);

  // keeper timeout on the deal step pays the 20x reserve, no split
  const c2 = await setup();
  const vault02 = await c2.vaultOf(c2.player.address);
  c2.ok(await c2.start(GAME.HiLo, stake));
  c2.blockchain.now += 601;
  c2.ok(await c2.timeoutHead(c2.owner));
  assert.equal(await c2.vaultOf(c2.player.address), vault02 - stake + stake * 20n);
  assert.equal(await c2.num('stakerPot'), 0n);
  assert.equal(await c2.num('reserved'), 0n);
});

// ---------- locks / pilgrimage / faith ----------
test('locks: lifecycle, weights, multiple locks list, no early unlock', async () => {
  const c = await setup();
  const vault0 = await c.vaultOf(c.player.address);
  c.fails(await c.lock(100n * TOK, 14), 129); // bad term
  c.ok(await c.lock(1000n * TOK, 7));
  c.ok(await c.lock(2000n * TOK, 30));
  c.ok(await c.lock(3000n * TOK, 90));
  assert.equal(await c.vaultOf(c.player.address), vault0 - 6000n * TOK);
  assert.equal(await c.num('lockedTotal'), 6000n * TOK);
  // weighted: 1000*1 + 2000*1.5 + 3000*2 = 10000
  assert.equal(await c.num('totalWeighted'), 10000n * TOK);
  const head = await c.locksOf(c.player.address);
  assert.equal(head.count, 3);
  assert.equal(head.totalLocked, 6000n * TOK);
  const ids = [];
  let id = head.head;
  while (id !== 0n) {
    const lock = await c.lockOf(id);
    assert.equal(lock.found, true);
    ids.push([id, lock.days, lock.weightX100]);
    id = lock.next;
  }
  assert.deepEqual(ids.map((x) => x[1]), [7, 30, 90]);
  assert.deepEqual(ids.map((x) => x[2]), [100, 150, 200]);
  const unlock = (lockId, via = c.player) => c.send(via, toNano('0.05'),
    beginCell().storeUint(OP.Unlock, 32).storeUint(lockId, 64).endCell());
  c.fails(await unlock(ids[0][0]), 131); // early
  c.fails(await unlock(ids[0][0], c.player2), 132); // not owner
  c.fails(await unlock(9999n), 130);
  c.blockchain.now += 7 * 86400;
  c.ok(await unlock(ids[0][0]));
  assert.equal(await c.vaultOf(c.player.address), vault0 - 5000n * TOK);
  assert.equal(await c.num('totalWeighted'), 9000n * TOK);
  assert.equal((await c.locksOf(c.player.address)).count, 2);
  c.blockchain.now += 83 * 86400; // day 90
  c.ok(await unlock(ids[1][0]));
  c.ok(await unlock(ids[2][0]));
  assert.equal(await c.vaultOf(c.player.address), vault0);
  assert.equal(await c.num('lockedTotal'), 0n);
  assert.equal((await c.locksOf(c.player.address)).count, 0);
});

test('pilgrimage: minimum, faith 20/60/150 per million at start, principal returns', async () => {
  const c = await setup();
  const vault0 = await c.vaultOf(c.player.address);
  c.fails(await c.lock(999_999n * TOK, 7, c.player, OP.Pilgrimage), 133);
  c.ok(await c.lock(1_000_000n * TOK, 7, c.player, OP.Pilgrimage));
  assert.equal(await c.numOf('faithOf', c.player.address), 20n);
  c.ok(await c.lock(2_000_000n * TOK, 30, c.player, OP.Pilgrimage));
  assert.equal(await c.numOf('faithOf', c.player.address), 20n + 120n);
  c.ok(await c.lock(1_500_000n * TOK, 90, c.player, OP.Pilgrimage));
  assert.equal(await c.numOf('faithOf', c.player.address), 140n + 225n);
  assert.equal(await c.num('totalWeighted'), 0n); // pilgrimage weighs 0
  const head = await c.locksOf(c.player.address);
  assert.equal(head.count, 3);
  const first = await c.lockOf(head.head);
  assert.equal(first.kind, 1);
  assert.equal(first.faith, 20n);
  c.blockchain.now += 90 * 86400;
  let id = head.head;
  while (id !== 0n) {
    const lock = await c.lockOf(id);
    const next = lock.next;
    c.ok(await c.send(c.player, toNano('0.05'),
      beginCell().storeUint(OP.Unlock, 32).storeUint(id, 64).endCell()));
    id = next;
  }
  assert.equal(await c.vaultOf(c.player.address), vault0);
  assert.equal(await c.numOf('faithOf', c.player.address), 365n); // faith stays recorded
});

// ---------- staker claims ----------
test('staker claims: weighted split of loss share, claim to vault, double-claim reverts', async () => {
  const c = await setup();
  c.ok(await c.lock(1000n * TOK, 7, c.player)); // weight 1000
  c.ok(await c.lock(1000n * TOK, 90, c.player2)); // weight 2000
  await c.diceLoss(100n * TOK, c.player); // staker share 10
  const claimable1 = await c.numOf('claimableOf', c.player.address);
  const claimable2 = await c.numOf('claimableOf', c.player2.address);
  assert.ok(claimable1 > 3n * TOK && claimable1 < 4n * TOK, `claimable1 ${claimable1}`);
  assert.ok(claimable2 > 6n * TOK && claimable2 < 7n * TOK, `claimable2 ${claimable2}`);
  assert.ok(claimable1 + claimable2 <= 10n * TOK);
  assert.ok(claimable1 + claimable2 > 10n * TOK - 1000n); // only rounding dust left
  const vault1 = await c.vaultOf(c.player.address);
  const claim = (via) => c.send(via, toNano('0.05'),
    beginCell().storeUint(OP.ClaimStakerRewards, 32).endCell());
  c.ok(await claim(c.player));
  assert.equal(await c.vaultOf(c.player.address), vault1 + claimable1);
  assert.equal(await c.numOf('claimableOf', c.player.address), 0n);
  c.fails(await claim(c.player), 134); // double claim
  c.ok(await claim(c.player2));
  assert.ok((await c.num('stakerPot')) < 1000n); // dust only
  // new loss after unlock: no stakers -> undistributed, then distribute
  c.blockchain.now += 90 * 86400;
  const head1 = await c.locksOf(c.player.address);
  c.ok(await c.send(c.player, toNano('0.05'),
    beginCell().storeUint(OP.Unlock, 32).storeUint(head1.head, 64).endCell()));
  const head2 = await c.locksOf(c.player2.address);
  c.ok(await c.send(c.player2, toNano('0.05'),
    beginCell().storeUint(OP.Unlock, 32).storeUint(head2.head, 64).endCell()));
  await c.diceLoss(100n * TOK, c.player);
  assert.equal(await c.num('stakerUndistributed'), 10n * TOK);
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.DistributeStakerPot, 32).endCell()), 134); // no stakers yet
  c.ok(await c.lock(500n * TOK, 7, c.player2));
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.DistributeStakerPot, 32).endCell()));
  assert.equal(await c.num('stakerUndistributed'), 0n);
  const claimable = await c.numOf('claimableOf', c.player2.address);
  assert.ok(claimable > 9n * TOK && claimable <= 10n * TOK);
  c.ok(await claim(c.player2));
});

// ---------- chapel ----------
test('tithe: 5->6 and 500->1100 scrolls, pot funded, tithe tag deposit', async () => {
  const c = await setup();
  const vault0 = await c.vaultOf(c.player.address);
  const tithe = (paid, via = c.player) => c.send(via, toNano('0.05'),
    beginCell().storeUint(OP.Tithe, 32).storeUint(paid, 64).endCell());
  c.fails(await tithe(4), 139);
  c.ok(await tithe(5));
  assert.equal(await c.numOf('scrollsOf', c.player.address), 6n);
  assert.equal((await c.lotteryData()).pot, 5n * 10_000_000n);
  assert.equal(await c.vaultOf(c.player.address), vault0 - 5n * 10_000_000n);
  c.ok(await tithe(500, c.player2));
  assert.equal(await c.numOf('scrollsOf', c.player2.address), 1100n);
  // jetton tithe tag: 0.07 RISER = 7 paid scrolls -> 7*1.2+7*2/495 = 8 scrolls, remainder 0
  c.ok(await c.notify(c.player.address, 70_000_000n, OP.TagTithe));
  assert.equal(await c.numOf('scrollsOf', c.player.address), 6n + 8n);
  assert.equal((await c.lotteryData()).pot, (5n + 500n + 7n) * 10_000_000n);
});

test('holy lottery: all entry modes, close, draw pays 90% and carries 10%', async () => {
  const c = await setup();
  // faith for player via pilgrimage
  c.ok(await c.lock(1_000_000n * TOK, 7, c.player, OP.Pilgrimage));
  assert.equal(await c.numOf('faithOf', c.player.address), 20n);
  // tithe scrolls for player2
  c.ok(await c.send(c.player2, toNano('0.05'),
    beginCell().storeUint(OP.Tithe, 32).storeUint(5, 64).endCell()));
  const vault1 = await c.vaultOf(c.player.address);
  const vault2 = await c.vaultOf(c.player2.address);
  c.fails(await c.lotteryEnter(21, 2), 135); // not enough faith
  c.ok(await c.lotteryEnter(10, 0)); // pay: pot += 0.1
  c.ok(await c.lotteryEnter(5, 1)); // burn: deadPending += 0.05, still counts
  c.ok(await c.lotteryEnter(5, 2)); // faith: pot unchanged
  assert.equal(await c.numOf('faithOf', c.player.address), 15n);
  c.ok(await c.lotteryEnter(6, 3, c.player2)); // tithe scrolls
  assert.equal(await c.numOf('scrollsOf', c.player2.address), 0n);
  let lot = await c.lotteryData();
  assert.equal(lot.totalScrolls, 26n);
  assert.equal(lot.entryCount, 4); // entries no longer merge (binary-search draw)
  assert.equal(lot.pot, 5n * 10_000_000n + 10n * 10_000_000n); // tithe + pay only
  assert.equal(await c.num('deadPending'), 5n * 10_000_000n);
  c.fails(await c.closeLottery(c.player), 100); // owner only
  c.fails(await c.closeLottery(c.keeper), 100); // keeper knows the draw link: barred from closing
  // predict winner from documented draw beta
  const reveal = await c.upcomingReveal();
  const beta = lotteryBetaFor({ reveal, round: lot.round, totalScrolls: lot.totalScrolls });
  const winning = rand(beta, 0, Number(lot.totalScrolls));
  const winnerIsPlayer = winning < 20; // player entered first with 20 scrolls
  c.ok(await c.closeLottery());
  lot = await c.lotteryData();
  assert.equal(lot.state, 1);
  c.fails(await c.lotteryEnter(1, 0), 137); // closed
  c.ok(await c.revealNext());
  lot = await c.lotteryData();
  assert.equal(lot.round, 2n);
  assert.equal(lot.state, 0);
  assert.equal(lot.totalScrolls, 0n);
  const prize = (15n * 10_000_000n * 90n) / 100n;
  assert.equal(lot.lastPrize, prize);
  assert.equal(lot.pot, 15n * 10_000_000n - prize); // 10% carries
  assert.equal(lot.carry, lot.pot);
  const expected1 = vault1 - 15n * 10_000_000n + (winnerIsPlayer ? prize : 0n);
  const expected2 = vault2 + (winnerIsPlayer ? 0n : prize);
  assert.equal(await c.vaultOf(c.player.address), expected1);
  assert.equal(await c.vaultOf(c.player2.address), expected2);
});

test('lottery draw timeout reopens round; empty close reverts', async () => {
  const c = await setup();
  c.fails(await c.closeLottery(), 138); // no entries
  c.ok(await c.lotteryEnter(10, 0));
  c.ok(await c.closeLottery());
  c.blockchain.now += 601;
  c.ok(await c.timeoutHead(c.owner));
  let lot = await c.lotteryData();
  assert.equal(lot.state, 0); // reopened
  assert.equal(lot.totalScrolls, 10n);
  assert.equal(lot.pot, 10n * 10_000_000n);
  c.ok(await c.lotteryEnter(10, 0, c.player2)); // entries again
  c.ok(await c.closeLottery());
  c.ok(await c.revealNext());
  lot = await c.lotteryData();
  assert.equal(lot.round, 2n);
  assert.equal(lot.lastPrize, (20n * 10_000_000n * 90n) / 100n);
});

test('houseData v4 appended fields and sessionOf encoding', async () => {
  const c = await setup();
  c.ok(await c.lock(1000n * TOK, 30));
  c.ok(await c.lotteryEnter(3, 0));
  c.ok(await c.start(GAME.Blackjack, 100n * TOK));
  const s = await c.get('houseData');
  const fields = [];
  fields.push(s.readAddressOpt(), s.readAddressOpt(), s.readBoolean(), s.readAddressOpt(),
    s.readBoolean(), s.readAddressOpt(), s.readBoolean(), s.readAddressOpt());
  for (let i = 8; i <= 22; i++) {
    fields.push(i === 15 || i === 18 ? s.readBoolean() : s.readBigNumber());
  }
  assert.equal(s.readNumber(), 1); // 23 sessionCount
  assert.equal(s.readBigNumber(), 1000n * TOK); // 24 lockedTotal
  assert.equal(s.readBigNumber(), 1500n * TOK); // 25 totalWeighted
  assert.equal(s.readBigNumber(), 0n); // 26 stakerUndistributed
  assert.equal(s.readBigNumber(), 3n * 10_000_000n); // 27 lotteryPot
  assert.equal(s.readBigNumber(), 1n); // 28 lotteryRound
  assert.equal(s.readNumber(), 0); // 29 lotteryState
  assert.equal(s.readBigNumber(), 3n); // 30 lotteryTotalScrolls
  c.ok(await c.revealNext());
  const sess = await c.sessionOf(c.player.address);
  if (sess.found) {
    const dealt = [...sess.cardsA, ...sess.dealer];
    assert.equal(new Set(dealt).size, dealt.length); // without replacement
    let maskCount = 0;
    for (let i = 0; i < 52; i++) if ((sess.dealtMask >> BigInt(i)) & 1n) maskCount++;
    assert.equal(maskCount, dealt.length);
  }
});

// ---------- randomness security (audit Dec 19, 2026) ----------
test('security: queue-grace deadline, keeper cannot play/enter, chain length cap', async () => {
  const c = await setup();
  const pendingOf = async (q) => {
    const st = await c.get('pendingOf', [{ type: 'int', value: BigInt(q) }]);
    return {
      found: st.readBoolean(), player: st.readAddressOpt(), stake: st.readBigNumber(),
      game: st.readNumber(), choice: st.readNumber(), deadline: st.readBigNumber(),
    };
  };
  // Keeper wallet knows every future link: barred from betting/entering.
  c.fails(await c.playSingle(0, 0, 10n * TOK, 42n, c.keeper), 143);
  c.fails(await c.start(GAME.Mines, 10n * TOK, 42n, c.keeper), 143);
  c.fails(await c.lotteryEnter(1, 0, c.keeper), 143);
  // Flood defence: entry behind k others gets 600 + 15k seconds, so a
  // tail entry cannot timeout-claim max payout while an honest keeper
  // is still draining the head of a flooded queue.
  const now = c.blockchain.now;
  c.ok(await c.playSingle(0, 0, 10n * TOK, 1001n));
  c.ok(await c.playSingle(0, 0, 10n * TOK, 1002n, c.player2));
  c.ok(await c.playSingle(0, 0, 10n * TOK, 1003n));
  const p1 = await pendingOf(1);
  const p2 = await pendingOf(2);
  const p3 = await pendingOf(3);
  assert.equal(p1.deadline, BigInt(now + 600));
  assert.equal(p2.deadline, BigInt(now + 615));
  assert.equal(p3.deadline, BigInt(now + 630));
  // At the old flat deadline the tail entries are NOT yet claimable.
  c.blockchain.now = now + 601;
  const timeout = (q) => c.send(c.owner, toNano('0.01'),
    beginCell().storeUint(OP.TimeoutSettle, 32).storeUint(q, 64).endCell());
  c.fails(await timeout(3), 113); // too early: queue grace applies
  c.ok(await timeout(1)); // head past its own deadline: max payout
  // Keeper key cannot commit (author) a chain at all.
  c.fails(await c.send(c.keeper, toNano('0.05'),
    beginCell().storeUint(OP.CommitChain, 32).storeUint(12345n, 256)
      .storeUint(10, 32).endCell()), 100);
  // CommitChain length cap: rotation cannot be parked with a huge chain.
  c.fails(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.CommitChain, 32).storeUint(12345n, 256)
      .storeUint(100001, 32).endCell()), 122);
});
