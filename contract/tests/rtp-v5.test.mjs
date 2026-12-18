// RTP v5 assertions: the contract paytables (parsed from
// contracts/CovenantHouse.tolk) and the wrapper constants
// (wrappers/opcodes.ts) must match the spec export V5 in
// scripts/rtp-v5.mjs (../../RTP-v5-spec.md), and every exact RTP
// recomputed from those tables must land in 94.5-95.5%.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { V5 } from '../scripts/rtp-v5.mjs';
import {
  KENO_MULT_X100, KENO_MAX_MULT_X100, BACCARAT_MULT_X100,
  DICE_UNDER_OVER_X100, DICE_SEVEN_X100, DICE_EXACT_NUMERATOR_X100,
  ROULETTE_MULT_X100, SLOT_WEIGHTS, SLOT_TRIPLE_X100, SLOT_PAIR_X100,
  PLINKO_MULT_X100, MINES_COUNTS, MINES_EDGE_X100, MINES_CAP_MULT,
  HILO_STREAK_CAP_MULT, BLACKJACK_WIN_X100, TWOSEAT_WIN_X100,
  BLACKJACK_NATURAL_X100, HOLDEM_MULT_X100, HEADSUP_WIN_X100,
  KENO_MAX_STAKE,
} from '../wrappers/opcodes.ts';

const tolk = readFileSync(new URL('../contracts/CovenantHouse.tolk', import.meta.url), 'utf8');
const x100 = (mult) => Math.round(mult * 100);
const BAND = [0.945, 0.955];
function inBand(name, rtp) {
  assert.ok(rtp >= BAND[0] && rtp <= BAND[1],
    `${name} RTP ${(100 * rtp).toFixed(2)}% outside 94.5-95.5%`);
}
function comb(n, k) {
  if (k < 0 || k > n) return 0;
  k = Math.min(k, n - k);
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
// Slice of the Tolk source for one function, for literal checks.
function fnSlice(name) {
  const start = tolk.indexOf(`fun ${name}(`);
  assert.ok(start >= 0, `function ${name} present`);
  const rest = tolk.slice(start + 10);
  const next = rest.search(/\nfun |\nget fun /);
  return next < 0 ? rest : rest.slice(0, next);
}
function intsIn(text) {
  return [...text.matchAll(/\b\d+\b/g)].map((m) => Number(m[0]));
}

test('wrapper constants match spec V5 export', () => {
  assert.equal(DICE_UNDER_OVER_X100, x100(V5.dice.underOver));
  assert.equal(DICE_SEVEN_X100, x100(V5.dice.seven));
  assert.equal(DICE_EXACT_NUMERATOR_X100, x100(V5.dice.exactSumNumerator));
  assert.equal(ROULETTE_MULT_X100.straight, x100(V5.roulette.straight));
  assert.equal(ROULETTE_MULT_X100.evenMoney, x100(V5.roulette.evenMoney));
  assert.equal(ROULETTE_MULT_X100.dozenColumn, x100(V5.roulette.dozenColumn));
  assert.deepEqual([...SLOT_WEIGHTS], V5.slots.weights);
  assert.deepEqual([...SLOT_TRIPLE_X100], V5.slots.triples.map(x100));
  assert.equal(SLOT_PAIR_X100, x100(V5.slots.pair));
  for (const [i, lvl] of ['low', 'medium', 'high'].entries()) {
    assert.deepEqual([...PLINKO_MULT_X100[i]], V5.plinko[lvl].map(x100), lvl);
  }
  for (let pick = 1; pick <= 10; pick++) {
    const want = Object.fromEntries(
      Object.entries(V5.keno[pick]).map(([h, m]) => [h, x100(m)]));
    assert.deepEqual({ ...KENO_MULT_X100[pick] }, want, `keno pick ${pick}`);
    assert.equal(KENO_MAX_MULT_X100[pick],
      Math.max(...Object.values(want)), `keno max pick ${pick}`);
    assert.ok(KENO_MAX_MULT_X100[pick] <= 1_000_000, 'keno cap 10,000x');
  }
  assert.equal(KENO_MAX_STAKE, 10_000_000_000_000n); // 10,000 tokens, spec §5
  assert.deepEqual([...BACCARAT_MULT_X100],
    [x100(V5.baccarat.player), x100(V5.baccarat.banker), x100(V5.baccarat.tie)]);
  assert.deepEqual([...MINES_COUNTS], V5.mines.counts);
  assert.equal(MINES_EDGE_X100, x100(V5.mines.edgeFactor));
  assert.equal(MINES_CAP_MULT, V5.mines.capMult);
  assert.equal(HILO_STREAK_CAP_MULT, V5.hilo.streakCap);
  assert.equal(BLACKJACK_WIN_X100, x100(V5.blackjackSolo.win));
  assert.equal(TWOSEAT_WIN_X100, x100(V5.blackjackTwoSeat.win));
  assert.equal(BLACKJACK_NATURAL_X100, x100(V5.blackjackSolo.natural));
  assert.equal(HOLDEM_MULT_X100.nonQualify, x100(V5.casinoHoldem.nonQualify));
  assert.equal(HOLDEM_MULT_X100.qualifyWin, x100(V5.casinoHoldem.qualifyWin));
  assert.equal(HOLDEM_MULT_X100.push, x100(V5.casinoHoldem.push));
  assert.equal(HOLDEM_MULT_X100.royal, x100(V5.casinoHoldem.royal));
  assert.equal(HEADSUP_WIN_X100, x100(V5.headsUp.win));
});

test('contract source paytables match spec V5', () => {
  // Keno: parse `pickCount == n` blocks, `hits == h) { return X; }`
  const keno = fnSlice('kenoMultX100');
  const parsed = {};
  let pick = null;
  for (const line of keno.split('\n')) {
    const pm = line.match(/pickCount == (\d+)/);
    if (pm) { pick = Number(pm[1]); parsed[pick] = parsed[pick] ?? {}; }
    const hm = line.match(/hits == (\d+)(?: \|\| hits == (\d+))?\) \{ return (\d+); \}/);
    if (hm && pick !== null) {
      parsed[pick][hm[1]] = Number(hm[3]);
      if (hm[2]) parsed[pick][hm[2]] = Number(hm[3]);
    }
  }
  for (let n = 1; n <= 10; n++) {
    const want = Object.fromEntries(
      Object.entries(V5.keno[n]).map(([h, m]) => [h, x100(m)]));
    assert.deepEqual(parsed[n], want, `contract keno pick ${n}`);
  }

  // Plinko + slots literals, in table order
  const plinko = intsIn(fnSlice('plinkoMult'));
  for (const lvl of ['low', 'medium', 'high']) {
    for (const m of V5.plinko[lvl]) {
      assert.ok(plinko.includes(x100(m)), `plinko ${lvl} ${m}`);
    }
  }
  const triples = intsIn(fnSlice('slotTripleX100'));
  for (const m of V5.slots.triples) assert.ok(triples.includes(x100(m)), `slot triple ${m}`);
  assert.ok(tolk.includes('rand(beta, counter, 20)'), 'slots draw rand(20)');
  // strip thresholds encode weights [5,4,4,3,2,2] cumulatively
  const symbol = fnSlice('slotSymbol');
  for (const stop of [5, 9, 13, 16, 18]) {
    assert.ok(symbol.includes(`stop < ${stop}`), `slot strip threshold ${stop}`);
  }

  // Dice / roulette / baccarat / hilo single in maxMult + settlement
  const maxMult = fnSlice('maxMultX100');
  for (const lit of [228, 570, 3420, 3500, 195, 293, 6000, 537, 2017, 2781,
    191, 186, 1010, 190]) {
    assert.ok(intsIn(maxMult).includes(lit), `maxMult literal ${lit}`);
  }
  assert.ok(tolk.includes('choice <= 46'), 'roulette columns 44-46 valid');
  assert.ok(tolk.includes('pocket % 3 == 1') && tolk.includes('pocket % 3 == 2')
    && tolk.includes('pocket % 3 == 0'), 'roulette column pockets');

  // Session paytables: blackjack win prices, hold'em, heads-up,
  // mines edge/cap/counts, hi-lo edge/cap
  assert.ok(tolk.includes('false, 188)') && tolk.includes('true, 188)'),
    'blackjack solo win 188 per wagered (incl. double)');
  assert.ok(tolk.includes('false, 193)'), 'two-seat win 193 per seat wager');
  assert.ok(tolk.includes('stake * 250 / 100'), 'natural 2.50x');
  assert.ok(tolk.includes('stake * 396 / 100'), "hold'em no-qualify 3.96x");
  assert.ok(tolk.includes('stake * 596 / 100'), "hold'em qualify+win 5.96x");
  assert.ok(tolk.includes('stake * 105'), "hold'em royal 105x reserve/payout");
  assert.ok(tolk.includes('stake * 190 / 100'), 'heads-up win/reserve 1.90x');
  assert.ok(tolk.includes('stake * 95 * num / (100 * den)'), 'mines 0.95 exact rational');
  assert.ok(tolk.includes('stake * 1000'), 'mines 1000x cap/reserve');
  for (const m of V5.mines.counts) {
    assert.ok(fnSlice('validMineCount').includes(`m == ${m}`), `mine count ${m}`);
  }
  assert.ok(tolk.includes('950000000000000000'), 'hi-lo M0 = 0.95 (x1e18)');
  assert.ok(tolk.includes('stake * 20'), 'hi-lo 20x cap/reserve');
});

test('exact RTP of every v5 table is in 94.5-95.5%', () => {
  // Dice
  inBand('dice under/over', V5.dice.underOver * 15 / 36);
  inBand('dice seven', V5.dice.seven * 6 / 36);
  for (const ways of [1, 2, 3, 4, 5]) {
    inBand(`dice exact ways ${ways}`, (V5.dice.exactSumNumerator / ways) * ways / 36);
  }
  // Roulette
  inBand('roulette straight', V5.roulette.straight / 37);
  inBand('roulette even-money', V5.roulette.evenMoney * 18 / 37);
  inBand('roulette dozen/column', V5.roulette.dozenColumn * 12 / 37);
  // Slots (exact over weighted strips)
  {
    const W = V5.slots.weights.reduce((a, b) => a + b, 0);
    let rtp = 0;
    for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) for (let c = 0; c < 6; c++) {
      const p = V5.slots.weights[a] * V5.slots.weights[b] * V5.slots.weights[c] / W ** 3;
      if (a === b && b === c) rtp += p * V5.slots.triples[a];
      else if (a === b || b === c || a === c) rtp += p * V5.slots.pair;
    }
    inBand('slots', rtp);
  }
  // Plinko (binomial, 8 rows)
  for (const lvl of ['low', 'medium', 'high']) {
    let rtp = 0;
    for (let k = 0; k <= 8; k++) rtp += (comb(8, k) / 256) * V5.plinko[lvl][k];
    inBand(`plinko ${lvl}`, rtp);
  }
  // Keno (hypergeometric, draw 10 of 40)
  for (let n = 1; n <= 10; n++) {
    let rtp = 0;
    for (const [h, m] of Object.entries(V5.keno[n])) {
      rtp += (comb(n, Number(h)) * comb(40 - n, 10 - Number(h)) / comb(40, 10)) * m;
    }
    inBand(`keno pick ${n}`, rtp);
  }
  // Baccarat (exact single-deck pip enumeration, standard tableau)
  {
    const counts0 = [16, 4, 4, 4, 4, 4, 4, 4, 4, 4];
    const probs = [0, 0, 0];
    const bankerTakes = (bt, t) => bt <= 2 ? true : bt === 3 ? t !== 8
      : bt === 4 ? t >= 2 && t <= 7 : bt === 5 ? t >= 4 && t <= 7
        : bt === 6 ? t === 6 || t === 7 : false;
    const settle = (pt, bt, p) => { probs[pt > bt ? 0 : bt > pt ? 1 : 2] += p; };
    (function rec(counts, seq, prob) {
      if (seq.length < 4) {
        const tot = counts.reduce((a, b) => a + b, 0);
        for (let v = 0; v < 10; v++) if (counts[v]) {
          const c = [...counts]; const p = prob * c[v] / tot; c[v]--;
          rec(c, [...seq, v], p);
        }
        return;
      }
      const pt = (seq[0] + seq[2]) % 10, bt = (seq[1] + seq[3]) % 10;
      if (pt >= 8 || bt >= 8) return settle(pt, bt, prob);
      const tot = counts.reduce((a, b) => a + b, 0);
      if (pt <= 5) {
        for (let v = 0; v < 10; v++) if (counts[v]) {
          const c = [...counts]; const p = prob * c[v] / tot; c[v]--;
          const pt2 = (pt + v) % 10;
          if (bankerTakes(bt, v)) {
            const tot2 = c.reduce((a, b) => a + b, 0);
            for (let w = 0; w < 10; w++) if (c[w]) settle(pt2, (bt + w) % 10, p * c[w] / tot2);
          } else settle(pt2, bt, p);
        }
      } else if (bt <= 5) {
        for (let w = 0; w < 10; w++) if (counts[w]) settle(pt, (bt + w) % 10, prob * counts[w] / tot);
      } else settle(pt, bt, prob);
    })(counts0, [], 1);
    const [P, B, T] = probs;
    inBand('baccarat player', V5.baccarat.player * P + T);
    inBand('baccarat banker', V5.baccarat.banker * B + T);
    inBand('baccarat tie', V5.baccarat.tie * T);
  }
  // Hi-lo: single blind call + streak edge-once; mines edge factor
  inBand('hilo single', V5.hilo.singleCall * 16 / 34 + 2 / 34);
  inBand('hilo streak', V5.hilo.streakEdgeOnce);
  for (const m of V5.mines.counts) inBand(`mines ${m}`, V5.mines.edgeFactor);
  // Monte-Carlo tables (blackjack / hold'em / heads-up) are asserted
  // by scripts/rtp-v5.mjs itself; here only the paytable identity.
  assert.equal(V5.blackjackSolo.win, 1.88);
  assert.equal(V5.blackjackTwoSeat.win, 1.93);
  assert.equal(V5.casinoHoldem.anteWin, 1.96);
  assert.equal(V5.headsUp.win, 1.90);
});
