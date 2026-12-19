// Tithe scrolls end-to-end (Dec 19, 2026): exact bonus formula at many
// sizes, accumulation, edge/insufficient rejects with no state change,
// spending in the lottery (partial, full, double-spend, another wallet),
// unspent scrolls carrying across rounds, the jetton tithe-tag deposit
// route, and behaviour while paused / while a draw is queued.
// Formula (contract titheScrollsFor): paid >= 5 ->
//   floor(paid * 120 / 100) + floor(paid * (min(paid, 500) - 5) / 495)
// i.e. 5 -> 6 rising to 500 -> 1100, then a flat 2.2x beyond 500.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { Blockchain } from '@ton/sandbox';
import { Cell, beginCell, contractAddress, toNano } from '@ton/core';
import { compileHouse } from '../scripts/compile.mjs';
import { houseInitData } from '../wrappers/init.mjs';
import { buildChain } from '../wrappers/chain.mjs';

const TOK = 1_000_000_000n;
const SCROLL = 10_000_000n; // 0.01 RISER
const OP = {
  SetToken: 0x52495301, SetWallet: 0x52495302, SetDead: 0x52495303,
  Commit: 0x52495309, Reveal: 0x5249530A, SetKeeper: 0x5249530C,
  Tithe: 0x52495316, LotteryEnter: 0x52495317, CloseLottery: 0x52495318,
  SetPaused: 0x52495319,
  Notify: 0x7362d09c,
  TagDeposit: 0x52495344, TagFund: 0x52495346, TagTithe: 0x52495354,
};
let code;
before(async () => { code = Cell.fromBase64((await compileHouse()).codeBoc64); });

function titheReceived(paid) {
  if (paid < 5) return paid; // tag-deposit route only; Tithe op needs >= 5
  const capped = Math.min(paid, 500);
  return Math.floor((paid * 120) / 100) + Math.floor((paid * (capped - 5)) / 495);
}

async function setup() {
  const bc = await Blockchain.create();
  bc.now = 1_700_000_000;
  const owner = await bc.treasury('owner'), player = await bc.treasury('player'),
    player2 = await bc.treasury('player2'), keeper = await bc.treasury('keeper'),
    jw = await bc.treasury('jw'), dead = await bc.treasury('dead'),
    token = await bc.treasury('token');
  const data = houseInitData({ owner: owner.address });
  const address = contractAddress(0, { code, data });
  class H {
    constructor(a, i) { this.address = a; this.init = i; }
    async sendRaw(p, via, value, body) { await p.internal(via, { value, body }); }
    async getStack(p, n, a) { return p.get(n, a); }
  }
  const house = bc.openContract(new H(address, { code, data }));
  const c = { bc, owner, player, player2, keeper, address };
  c.send = (via, value, body) => house.sendRaw(via.getSender(), value, body);
  c.tx = (r) => r.transactions.find(
    (t) => t.inMessage?.info?.dest?.equals(address) && t.description?.type === 'generic');
  c.exit = (r) => c.tx(r)?.description.computePhase?.exitCode;
  c.ok = (r) => { assert.equal(c.exit(r), 0, 'house tx exit 0'); return r; };
  c.fails = (r, wanted) => {
    assert.notEqual(c.exit(r), 0, 'house tx must fail');
    if (wanted !== undefined) assert.equal(c.exit(r), wanted);
    return r;
  };
  c.get = async (n, a = []) => (await house.getStack(n, a)).stack;
  c.addrArg = (w) => [{ type: 'slice', cell: beginCell().storeAddress(w).endCell() }];
  c.numOf = async (n, w) => (await c.get(n, c.addrArg(w))).readBigNumber();
  c.scrollsOf = (w) => c.numOf('scrollsOf', w.address ?? w);
  c.vaultOf = (w) => c.numOf('vaultOf', w.address ?? w);
  c.lottery = async () => {
    const s = await c.get('lotteryData');
    return {
      round: s.readBigNumber(), state: s.readNumber(), pot: s.readBigNumber(),
      carry: s.readBigNumber(), totalScrolls: s.readBigNumber(),
      entryCount: s.readNumber(),
    };
  };
  c.notify = (from, amount, tag) => c.send(jw, toNano('0.05'),
    beginCell().storeUint(OP.Notify, 32).storeUint(0, 64)
      .storeCoins(amount).storeAddress(from).storeUint(tag, 32).endCell());
  c.tithe = (paid, via = player, value = toNano('0.05')) => c.send(via, value,
    beginCell().storeUint(OP.Tithe, 32).storeUint(paid, 64).endCell());
  c.enter = (scrolls, mode, via = player) => c.send(via, toNano('0.05'),
    beginCell().storeUint(OP.LotteryEnter, 32).storeUint(scrolls, 64)
      .storeUint(mode, 8).endCell());
  c.close = (via = owner) => c.send(via, toNano('0.005'),
    beginCell().storeUint(OP.CloseLottery, 32).endCell());
  c.revealNext = async () => {
    const s = await c.get('chainData');
    s.readBoolean(); s.readBigNumber(); s.readNumber(); s.readNumber();
    s.readBoolean(); s.readBigNumber(); s.readNumber(); s.readNumber();
    const head = s.readBigNumber();
    const r = await c.send(keeper, toNano('0.05'),
      beginCell().storeUint(OP.Reveal, 32).storeUint(head, 64)
        .storeUint(c.chain.reveals[c.idx], 256).endCell());
    if (c.exit(r) === 0) c.idx += 1;
    return r;
  };

  await c.send(owner, toNano('2'), beginCell().endCell());
  c.ok(await c.send(owner, toNano('0.05'),
    beginCell().storeUint(OP.SetToken, 32).storeAddress(token.address).endCell()));
  c.ok(await c.send(owner, toNano('0.05'),
    beginCell().storeUint(OP.SetWallet, 32).storeAddress(jw.address).endCell()));
  c.ok(await c.send(owner, toNano('0.05'),
    beginCell().storeUint(OP.SetDead, 32).storeAddress(dead.address).endCell()));
  c.ok(await c.notify(owner.address, 10_000_000n * TOK, OP.TagFund));
  c.ok(await c.notify(player.address, 100_000n * TOK, OP.TagDeposit));
  c.ok(await c.notify(player2.address, 4n * SCROLL, OP.TagDeposit)); // 0.04 RISER
  c.ok(await c.notify(keeper.address, 100n * TOK, OP.TagDeposit));
  c.ok(await c.send(owner, toNano('0.05'),
    beginCell().storeUint(OP.SetKeeper, 32).storeAddress(keeper.address).endCell()));
  c.chain = buildChain(500); c.idx = 0;
  c.ok(await c.send(owner, toNano('0.05'), beginCell().storeUint(OP.Commit, 32)
    .storeUint(c.chain.commitment, 256).storeUint(500, 32).endCell()));
  return c;
}

test('tithe formula: exact scrolls at many sizes, vault and pot move exactly', async () => {
  const c = await setup();
  const table = [
    [5, 6], [6, 7], [7, 8], [10, 12], [20, 24], [25, 31], [50, 64],
    [100, 139], [200, 318], [250, 423], [499, 1095], [500, 1100],
    [501, 1102], [1000, 2200],
  ];
  let scrolls = 0n, pot = 0n;
  const vault0 = await c.vaultOf(c.player);
  for (const [paid, received] of table) {
    assert.equal(titheReceived(paid), received, `mirror ${paid}`);
    c.ok(await c.tithe(paid));
    scrolls += BigInt(received);
    pot += BigInt(paid) * SCROLL;
    assert.equal(await c.scrollsOf(c.player), scrolls, `balance after tithe ${paid}`);
    assert.equal((await c.lottery()).pot, pot, `pot after tithe ${paid}`);
  }
  assert.equal(await c.vaultOf(c.player), vault0 - pot);
  // Bulk beats splitting: one 500 tithe (1100) vs two 250s (846).
  assert.ok(titheReceived(500) > 2 * titheReceived(250));
});

test('tithe edges: 0/4/over-cap/insufficient-vault/low-attach reject, nothing changes', async () => {
  const c = await setup();
  const vault0 = await c.vaultOf(c.player);
  c.fails(await c.tithe(0), 139);
  c.fails(await c.tithe(4), 139);
  c.fails(await c.tithe(1_000_001), 139);
  // player2's vault holds 0.04 RISER: a 5-scroll tithe (0.05) cannot pay.
  c.fails(await c.tithe(5, c.player2), 105);
  // Attach below the 0.01 GRAM minimum refuses before any state change.
  c.fails(await c.tithe(5, c.player, toNano('0.009')), 110);
  assert.equal(await c.scrollsOf(c.player), 0n);
  assert.equal(await c.scrollsOf(c.player2), 0n);
  assert.equal(await c.vaultOf(c.player), vault0);
  assert.equal((await c.lottery()).pot, 0n);
  // Exactly the minimum attach works.
  c.ok(await c.tithe(5, c.player, toNano('0.01')));
  assert.equal(await c.scrollsOf(c.player), 6n);
});

test('tithe cap: 1,000,000 paid (10,000 RISER) receives 2,200,000 scrolls', async () => {
  const c = await setup();
  const vault0 = await c.vaultOf(c.player);
  c.ok(await c.tithe(1_000_000));
  assert.equal(await c.scrollsOf(c.player), 2_200_000n);
  assert.equal((await c.lottery()).pot, 10_000n * TOK);
  assert.equal(await c.vaultOf(c.player), vault0 - 10_000n * TOK);
});

test('spending tithe scrolls: partial, full, insufficient, double-spend, other wallet', async () => {
  const c = await setup();
  c.ok(await c.tithe(100)); // 139 scrolls, pot 1 RISER
  assert.equal(await c.scrollsOf(c.player), 139n);
  // Another wallet cannot spend the player's scrolls.
  c.fails(await c.enter(1, 3, c.player2), 136);
  // More than held refuses and changes nothing.
  c.fails(await c.enter(140, 3), 136);
  assert.equal(await c.scrollsOf(c.player), 139n);
  assert.equal((await c.lottery()).totalScrolls, 0n);
  // Partial spend: balance drops, entry counts, pot does not rise again.
  c.ok(await c.enter(39, 3));
  assert.equal(await c.scrollsOf(c.player), 100n);
  let lot = await c.lottery();
  assert.equal(lot.totalScrolls, 39n);
  assert.equal(lot.pot, 100n * SCROLL);
  // Spend the rest, then a repeat spend (double-spend) refuses.
  c.ok(await c.enter(100, 3));
  assert.equal(await c.scrollsOf(c.player), 0n);
  c.fails(await c.enter(1, 3), 136);
  lot = await c.lottery();
  assert.equal(lot.totalScrolls, 139n);
  assert.equal(lot.entryCount, 2); // each enter is its own entry; totals add up
});

test('unspent scrolls carry across rounds; entered scrolls are gone after the draw', async () => {
  const c = await setup();
  c.ok(await c.tithe(50)); // 64 scrolls
  c.ok(await c.enter(10, 3));
  assert.equal(await c.scrollsOf(c.player), 54n);
  c.ok(await c.close());
  // While the draw is queued: entries refuse, but a tithe still lands and
  // its scrolls simply wait for the next round (pot fills straight away).
  c.fails(await c.enter(1, 3), 137);
  c.ok(await c.tithe(5));
  assert.equal(await c.scrollsOf(c.player), 60n);
  c.ok(await c.revealNext());
  const lot = await c.lottery();
  assert.equal(lot.round, 2n);
  assert.equal(lot.totalScrolls, 0n);
  // The 10 entered scrolls were consumed by the draw; the 60 unspent remain.
  assert.equal(await c.scrollsOf(c.player), 60n);
  c.ok(await c.enter(60, 3)); // spendable in the new round, no expiry
  assert.equal(await c.scrollsOf(c.player), 0n);
});

test('tithe while paused: tithe lands, lottery entry refuses until unpaused', async () => {
  const c = await setup();
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetPaused, 32).storeBit(true).endCell()));
  c.ok(await c.tithe(5));
  assert.equal(await c.scrollsOf(c.player), 6n);
  c.fails(await c.enter(6, 3), 144);
  c.ok(await c.send(c.owner, toNano('0.05'),
    beginCell().storeUint(OP.SetPaused, 32).storeBit(false).endCell()));
  c.ok(await c.enter(6, 3));
  assert.equal(await c.scrollsOf(c.player), 0n);
});

test('keeper trap (documented): keeper can tithe but can never enter scrolls', async () => {
  const c = await setup();
  c.ok(await c.tithe(5, c.keeper));
  assert.equal(await c.scrollsOf(c.keeper), 6n);
  // The keeper knows future draw secrets, so every entry mode refuses it;
  // with no transfer/refund op its scrolls are stranded. The Chapel UI
  // must stop the keeper wallet from tithing in the first place.
  c.fails(await c.enter(6, 3, c.keeper), 143);
  assert.equal(await c.scrollsOf(c.keeper), 6n);
});

test('jetton tithe-tag deposit: sub-5 pays 1:1, remainder and dust go to vault', async () => {
  const c = await setup();
  const vault0 = await c.vaultOf(c.player);
  // 0.04 RISER = 4 paid scrolls: no bulk bonus below 5, receives 4.
  c.ok(await c.notify(c.player.address, 4n * SCROLL, OP.TagTithe));
  assert.equal(await c.scrollsOf(c.player), 4n);
  // 0.055 RISER = 5 paid -> 6 scrolls; the 0.005 remainder lands in vault.
  c.ok(await c.notify(c.player.address, 55_000_000n, OP.TagTithe));
  assert.equal(await c.scrollsOf(c.player), 10n);
  assert.equal(await c.vaultOf(c.player), vault0 + 5_000_000n);
  // Below one whole scroll (0.009): no scrolls, everything to vault.
  c.ok(await c.notify(c.player.address, 9_000_000n, OP.TagTithe));
  assert.equal(await c.scrollsOf(c.player), 10n);
  assert.equal(await c.vaultOf(c.player), vault0 + 14_000_000n);
  assert.equal((await c.lottery()).pot, 9n * SCROLL);
  // 501 paid via tag: same 2.2x curve as the vault tithe.
  c.ok(await c.notify(c.player.address, 501n * SCROLL, OP.TagTithe));
  assert.equal(await c.scrollsOf(c.player), 10n + 1102n);
});
