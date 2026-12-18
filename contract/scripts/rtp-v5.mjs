#!/usr/bin/env node
/**
 * rtp-v5.mjs — RTP computation + assertions for Riser / Covenant Floor.
 *
 * Companion to ../../RTP-v5-spec.md. Computes, for every table/bet:
 *   - CURRENT v4 RTP (contract/contracts/CovenantHouse.tolk +
 *     app/src/lib/play.ts + app/src/data/tables.ts as read 2026-12-18)
 *   - JUI reference numbers as supplied in the task, and their RTP
 *   - proposed v5 paytables targeting 94.5–95.5% RTP
 *
 * RTP definition (used everywhere below):
 *   RTP = E[gross return] / E[total wagered]
 * Gross return includes the stake back. "Total wagered" includes extra
 * wagers (blackjack double/split, Casino Hold'em call, both two-seat
 * seats). For single-wager games this is the usual E[mult].
 * Session games also report profit per initial stake/ante where useful.
 *
 * Methods: exact enumeration / closed form where feasible (dice,
 * roulette, slots, plinko, keno hypergeometric, baccarat pip-count
 * enumeration, mines, hi-lo); seeded Monte Carlo otherwise (blackjack
 * single-deck with infinite-deck-DP-optimal strategy, heads-up,
 * Casino Hold'em per-flop sampled-optimal call). All MC is seeded
 * (mulberry32) so output is deterministic.
 *
 * Usage:  node contract/scripts/rtp-v5.mjs
 * Exit code is non-zero if any assertion fails. The V5 constant below
 * is exported so tests can import the paytables without running main.
 */

// ------------------------------------------------------------------
// v5 paytables (gross multipliers; x100 integers in comments)
// ------------------------------------------------------------------
export const V5 = {
  dice: { underOver: 2.28 /*228*/, seven: 5.7 /*570*/, exactSumNumerator: 34.2 /* mult = 3420/ways x100 */ },
  roulette: { straight: 35 /*3500*/, evenMoney: 1.95 /*195*/, dozenColumn: 2.93 /*293*/ },
  slots: {
    // 20-stop strip per reel, same strip on all 3 reels.
    // Order: STAR, CHY, BELL, GEM, BAR, 7
    weights: [5, 4, 4, 3, 2, 2],
    triples: [4, 6, 8, 10, 15, 60], // 60 = jackpot (three 7s)
    pair: 1.5,
  },
  plinko: {
    low: [5.37, 2.02, 1.06, 0.96, 0.48, 0.96, 1.06, 2.02, 5.37],
    medium: [20.17, 3.36, 1.68, 0.34, 0.25, 0.34, 1.68, 3.36, 20.17], // JUI shape scaled
    high: [27.81, 3.84, 1.44, 0.29, 0.19, 0.29, 1.44, 3.84, 27.81],
  },
  // keno: pickCount -> { hits: grossMult }; draw 10 of 40. Max 10,000x.
  keno: {
    1: { 1: 3.8 },
    2: { 1: 0.3, 2: 14.5 },
    3: { 2: 2.15, 3: 54 },
    4: { 2: 1.3, 3: 7.85, 4: 157 },
    5: { 3: 4.85, 4: 43.5, 5: 388 },
    6: { 3: 2.15, 4: 8.6, 5: 215, 6: 862 },
    7: { 3: 1.65, 4: 5.5, 5: 44, 6: 385, 7: 2750 },
    8: { 4: 4.95, 5: 24.8, 6: 149, 7: 1487, 8: 4958 },
    9: { 5: 20, 6: 100, 7: 599, 8: 3992, 9: 10000 },
    10: { 5: 10.1, 6: 50.5, 7: 253, 8: 1263, 9: 10000, 10: 10000 },
  },
  baccarat: { player: 1.91, banker: 1.86, tie: 10.1 }, // P/B push on tie
  hilo: {
    singleCall: 1.9, // blind call, match pushes (v4, already in band)
    streakEdgeOnce: 0.95, // M0 = 0.95; step factor (remaining-match)/winning
    streakCap: 20,
  },
  mines: { edgeFactor: 0.95, counts: [3, 5, 10, 15, 20, 24], capMult: 1000 },
  blackjackSolo: { win: 1.88, natural: 2.5 }, // win per unit wagered (double win = 2*1.88)
  blackjackTwoSeat: { win: 1.93, natural: 2.5 },
  casinoHoldem: {
    // gross per ante: fold 0; dealer no-qualify 3.96 (= ante 1.96 + call 2 back);
    // qualify+win 5.96 (= ante 1.96 + call win 4); push 3; royal 105.
    anteWin: 1.96, nonQualify: 3.96, qualifyWin: 5.96, push: 3, royal: 105,
  },
  headsUp: { win: 1.9, tie: 1 }, // 5% rake on the 2x pot
};

// ------------------------------------------------------------------
// helpers
// ------------------------------------------------------------------
let failures = 0;
function check(name, value, lo, hi) {
  const ok = value >= lo && value <= hi;
  if (!ok) { failures++; console.log(`  ASSERT FAIL ${name}: ${value} not in [${lo}, ${hi}]`); }
  return ok;
}
const pct = (x) => (100 * x).toFixed(2) + "%";
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function comb(n, k) {
  if (k < 0 || k > n) return 0;
  k = Math.min(k, n - k);
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
const BAND = [0.945, 0.955];

// ------------------------------------------------------------------
// Dice (exact, 36 outcomes)
// v4: under/over 2.30, seven 5.76, exact sum floor(3456/ways)/100 x100
//     (contract integer division; frontend states 34.56/ways, which
//      differs only for ways=5: 6.912 stated vs 6.91 paid)
// JUI: under/over 2.28, seven 5.7, exact scaled 34/ways (max 34)
// v5:  JUI under/over + seven; exact 34.2/ways (=3420/ways x100, integer)
// ------------------------------------------------------------------
function dice() {
  console.log("\n== Dice (exact) ==");
  const ways = (s) => 6 - Math.abs(7 - s);
  console.log(`under/over  v4 ${pct(2.3 * 15 / 36)}  JUI 2.28 ${pct(2.28 * 15 / 36)}  v5 2.28 ${pct(V5.dice.underOver * 15 / 36)}`);
  console.log(`seven       v4 ${pct(5.76 * 6 / 36)}  JUI 5.7 ${pct(5.7 * 6 / 36)}  v5 5.70 ${pct(V5.dice.seven * 6 / 36)}`);
  check("dice v5 under/over", V5.dice.underOver * 15 / 36, ...BAND);
  check("dice v5 seven", V5.dice.seven * 6 / 36, ...BAND);
  for (const s of [2, 3, 4, 5, 6]) {
    const w = ways(s);
    const v4mult = Math.floor(3456 / w) / 100;
    const v5mult = V5.dice.exactSumNumerator / w;
    console.log(`exact ${s}/${14 - s} ways=${w}  v4 ${v4mult}x ${pct(v4mult * w / 36)}  JUI ${34 / w}x ${pct(34 / 36)}  v5 ${v5mult}x ${pct(v5mult * w / 36)}`);
    check(`dice v5 exact ${s}`, v5mult * w / 36, ...BAND);
  }
}

// ------------------------------------------------------------------
// Roulette (exact, 37 pockets)
// v4: straight 36, even-money 2, dozen 3 (no column bet)
// JUI: even 1.9, dozen/col 2.8, straight 35
// v5: straight 35 (JUI), even 1.95, dozen/column 2.93
// ------------------------------------------------------------------
function roulette() {
  console.log("\n== Roulette (exact) ==");
  const rows = [
    ["straight", 36 / 37, 35 / 37, V5.roulette.straight / 37],
    ["even-money", 2 * 18 / 37, 1.9 * 18 / 37, V5.roulette.evenMoney * 18 / 37],
    ["dozen", 3 * 12 / 37, 2.8 * 12 / 37, V5.roulette.dozenColumn * 12 / 37],
    ["column (new)", null, 2.8 * 12 / 37, V5.roulette.dozenColumn * 12 / 37],
  ];
  for (const [name, v4, jui, v5] of rows) {
    console.log(`${name.padEnd(14)} v4 ${v4 === null ? "  n/a " : pct(v4)}  JUI ${pct(jui)}  v5 ${pct(v5)}`);
    check(`roulette v5 ${name}`, v5, ...BAND);
  }
}

// ------------------------------------------------------------------
// Slots (exact enumeration over reel stops)
// v4: 3 reels x 6 symbols uniform; triples 25/10/5/5/2/2, pair 1.5
// JUI: pair 1.5, triples 4/6/8/10 + jackpot, weights unknown
// v5: 20-stop weighted strip (see V5.slots), pair 1.5
// ------------------------------------------------------------------
function slotsRTP(weights, triples, pair) {
  const W = weights.reduce((a, b) => a + b, 0);
  let total = 0;
  for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) for (let c = 0; c < 6; c++) {
    const p = (weights[a] * weights[b] * weights[c]) / W ** 3;
    if (a === b && b === c) total += p * triples[a];
    else if (a === b || b === c || a === c) total += p * pair;
  }
  return total;
}
function slots() {
  console.log("\n== Slots (exact) ==");
  const v4 = slotsRTP([1, 1, 1, 1, 1, 1], [25, 10, 5, 5, 2, 2], 1.5);
  const v5 = slotsRTP(V5.slots.weights, V5.slots.triples, V5.slots.pair);
  console.log(`v4 uniform6 triples25/10/5/5/2/2 pair1.5  ${pct(v4)}`);
  console.log(`v5 weights[${V5.slots.weights}] triples[${V5.slots.triples}] pair1.5  ${pct(v5)}`);
  check("slots v4", v4, 0.851, 0.853);
  check("slots v5", v5, ...BAND);
}

// ------------------------------------------------------------------
// Plinko (exact binomial, 8 rows)
// v4 low/med/high; JUI single table; v5 = v4-low, JUI, v4-high
// shapes each scaled to 95% then rounded to x100.
// ------------------------------------------------------------------
function plinkoRTP(tab) {
  let r = 0;
  for (let k = 0; k <= 8; k++) r += (comb(8, k) / 256) * tab[k];
  return r;
}
function plinko() {
  console.log("\n== Plinko (exact) ==");
  const v4 = {
    low: [5.6, 2.1, 1.1, 1, 0.5, 1, 1.1, 2.1, 5.6],
    medium: [13, 3, 1.3, 0.7, 0.4, 0.7, 1.3, 3, 13],
    high: [29, 4, 1.5, 0.3, 0.2, 0.3, 1.5, 4, 29],
  };
  const jui = [20.4, 3.4, 1.7, 0.34, 0.25, 0.34, 1.7, 3.4, 20.4];
  for (const lvl of ["low", "medium", "high"]) {
    const shape = lvl === "medium" ? jui : v4[lvl];
    const factor = 0.95 / plinkoRTP(shape);
    console.log(`${lvl.padEnd(7)} v4 ${pct(plinkoRTP(v4[lvl]))}  JUI-table ${pct(plinkoRTP(jui))}  ` +
      `v5 scale ${factor.toFixed(4)} [${V5.plinko[lvl].join(",")}] ${pct(plinkoRTP(V5.plinko[lvl]))}`);
    check(`plinko v5 ${lvl}`, plinkoRTP(V5.plinko[lvl]), ...BAND);
  }
}

// ------------------------------------------------------------------
// Keno (exact hypergeometric, pick n of 40, draw 10)
// v4: full card only, per-pick mults, no payout cap.
// JUI: partial-hit tables as supplied (entries read top = full card;
//      e.g. 9-pick 5/25/150/1000/5000 = hits 5/6/7/8/9). Their RTP
//      is 17–70%, far below band, so v5 keeps the JUI shape scaled
//      per pick count (x1.36–x5.51), rounded to x100, top capped
//      at 10,000x (cap costs <0.01pt: P(9+ hits) is ~1e-7).
// ------------------------------------------------------------------
const KENO_V4 = [3.8, 16, 78, 400, 2454, 17180, 146000, 1606000, 25700000, 796800000];
const KENO_JUI = {
  1: { 1: 2.8 }, 2: { 2: 6 }, 3: { 2: 1, 3: 25 }, 4: { 2: 0.5, 3: 3, 4: 60 },
  5: { 3: 1, 4: 9, 5: 80 }, 6: { 3: 0.5, 4: 2, 5: 50, 6: 200 },
  7: { 3: 0.3, 4: 1, 5: 8, 6: 70, 7: 500 }, 8: { 4: 1, 5: 5, 6: 30, 7: 300, 8: 1000 },
  9: { 5: 5, 6: 25, 7: 150, 8: 1000, 9: 5000 },
  10: { 5: 2, 6: 10, 7: 50, 8: 250, 9: 2500, 10: 10000 },
};
function kenoRTP(n, tab) {
  let r = 0;
  for (const [h, m] of Object.entries(tab)) {
    const hits = Number(h);
    r += (comb(n, hits) * comb(40 - n, 10 - hits) / comb(40, 10)) * m;
  }
  return r;
}
function keno() {
  console.log("\n== Keno (exact hypergeometric) ==");
  for (let n = 1; n <= 10; n++) {
    const v4 = kenoRTP(n, { [n]: KENO_V4[n - 1] });
    const jui = kenoRTP(n, KENO_JUI[n]);
    const v5 = kenoRTP(n, V5.keno[n]);
    const maxMult = Math.max(...Object.values(V5.keno[n]));
    console.log(`pick ${String(n).padStart(2)}  v4 full-only ${KENO_V4[n - 1]}x ${pct(v4)}  JUI ${pct(jui)} (scale ${(0.95 / jui).toFixed(2)}x)  ` +
      `v5 ${JSON.stringify(V5.keno[n])} ${pct(v5)}  max ${maxMult}x`);
    check(`keno v5 pick ${n}`, v5, ...BAND);
    check(`keno v5 max pick ${n}`, maxMult, 0, 10000);
  }
  // Reserve / stake-cap: contract check is bank+stake >= reserved+stake*maxMult
  // => stake <= (bank-reserved)/(maxMult-1). Example: 1,000,000 available.
  console.log("max stake at 1,000,000 available bank (also table cap 10,000):");
  for (let n = 1; n <= 10; n++) {
    const maxMult = Math.max(...Object.values(V5.keno[n]));
    console.log(`  pick ${n}: min(10000, ${Math.floor(1000000 / (maxMult - 1))})`);
  }
}

// ------------------------------------------------------------------
// Baccarat (exact enumeration over pip values, single deck)
// Pip counts: 0:16, 1..9:4 each. Standard third-card tableau.
// v4 Player 2 / Banker 1.95 / Tie 9, P/B push on tie.
// JUI P 1.90 / B 1.85 / Tie 8.  v5 P 1.91 / B 1.86 / Tie 10.10.
// ------------------------------------------------------------------
function baccaratProbs() {
  const counts0 = [16, 4, 4, 4, 4, 4, 4, 4, 4, 4];
  const probs = [0, 0, 0]; // player, banker, tie
  const bankerTakes = (bt, third) =>
    bt <= 2 ? true : bt === 3 ? third !== 8 : bt === 4 ? third >= 2 && third <= 7
      : bt === 5 ? third >= 4 && third <= 7 : bt === 6 ? third === 6 || third === 7 : false;
  const settle = (pt, bt, p) => { probs[pt > bt ? 0 : bt > pt ? 1 : 2] += p; };
  function rec(counts, seq, prob) {
    if (seq.length < 4) {
      const tot = counts.reduce((a, b) => a + b, 0);
      for (let v = 0; v < 10; v++) if (counts[v]) {
        const c = [...counts]; const p = prob * c[v] / tot; c[v]--;
        rec(c, [...seq, v], p);
      }
      return;
    }
    let pt = (seq[0] + seq[2]) % 10, bt = (seq[1] + seq[3]) % 10;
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
  }
  rec(counts0, [], 1);
  return probs;
}
function baccarat() {
  console.log("\n== Baccarat (exact, single deck) ==");
  const [P, B, T] = baccaratProbs();
  console.log(`P(player)=${P.toFixed(6)} P(banker)=${B.toFixed(6)} P(tie)=${T.toFixed(6)}`);
  const rows = [
    ["player", 2 * P + T, 1.9 * P + T, V5.baccarat.player * P + T],
    ["banker", 1.95 * B + T, 1.85 * B + T, V5.baccarat.banker * B + T],
    ["tie", 9 * T, 8 * T, V5.baccarat.tie * T],
  ];
  for (const [name, v4, jui, v5] of rows) {
    console.log(`${name.padEnd(7)} v4 ${pct(v4)}  JUI ${pct(jui)}  v5 ${pct(v5)}`);
    check(`baccarat v5 ${name}`, v5, ...BAND);
  }
}

// ------------------------------------------------------------------
// Hi-Lo
// v4 single blind call: hit 1.9, match push. P(hit)=16/34, P(push)=2/34.
// v5 streak: first card shown; each step call higher/lower; match =
// push-and-continue (card consumed, mult unchanged); miss loses;
// cash out after >=1 hit; cap 20x auto-cashout.
//   M_0 = 0.95 (edge taken once)
//   M_t = M_{t-1} * (remaining - matchCards) / winningCards
// where remaining/winning/match are counted from the depleting deck
// and current rank. P(eventual hit before miss) = winning/(remaining-match),
// so E[M_t * 1{survive t steps}] = 0.95 for every t: RTP 95% at any
// cash-out point at or below the cap. (A per-step 0.95 factor instead
// would give RTP 0.95^t, decaying with streak length.)
// ------------------------------------------------------------------
function hilo() {
  console.log("\n== Hi-Lo (exact) ==");
  const single = 1.9 * 16 / 34 + 2 / 34;
  console.log(`single blind call v4/v5 1.90/push  ${pct(single)}`);
  check("hilo single", single, ...BAND);
  console.log("streak first-step cumulative mult by current rank (call higher; lower is symmetric):");
  const ranks = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
  for (let r = 0; r < 13; r++) {
    const winning = (12 - r) * 4; // remaining 51, match cards 3
    const m1 = winning === 0 ? null : V5.hilo.streakEdgeOnce * 48 / winning;
    console.log(`  ${ranks[r].padStart(2)} higher: ${m1 === null ? "impossible (call lower)" : m1.toFixed(4) + "x"}`);
  }
  console.log(`streak RTP at any cash-out <= cap ${V5.hilo.streakCap}x: ${pct(V5.hilo.streakEdgeOnce)} by construction`);
  check("hilo streak", V5.hilo.streakEdgeOnce, ...BAND);
}

// ------------------------------------------------------------------
// Mines (exact)
// v4: 25 tiles, 3 mines, mult(k) = round_x100(0.97 * C(25,k)/C(22,k)).
// v5: mine counts 3/5/10/15/20/24, mult(k,m) = 0.95 * C(25,k)/C(25-m,k)
//     exact rational (pay floor(stake * 95 * C(25,k) / (100*C(25-m,k)))
//     in raw units; no x100 rounding), auto-cashout cap 1000x.
//     RTP = 95% at every cash-out point at/below cap, every count.
//     JUI first-step ~96% implies edge factor 0.96; v5 uses 0.95.
// ------------------------------------------------------------------
function mines() {
  console.log("\n== Mines (exact) ==");
  let lo = 1, hi = 0;
  for (let k = 1; k <= 22; k++) {
    const fair = comb(25, k) / comb(22, k);
    const mult = Math.round(0.97 * fair * 100) / 100;
    const rtp = mult / fair;
    lo = Math.min(lo, rtp); hi = Math.max(hi, rtp);
  }
  console.log(`v4 3 mines edge0.97 x100-rounded: RTP by cash-out k in [${pct(lo)}, ${pct(hi)}], max 2231x`);
  for (const m of V5.mines.counts) {
    const firstStep = V5.mines.edgeFactor * 25 / (25 - m);
    const uncappedMax = V5.mines.edgeFactor * comb(25, 25 - m);
    console.log(`v5 ${String(m).padStart(2)} mines: first-step ${firstStep.toFixed(4)}x (JUI~96%: ${(0.96 * 25 / (25 - m)).toFixed(4)}x)  ` +
      `RTP ${pct(V5.mines.edgeFactor)} any cash-out  uncapped max ${uncappedMax.toLocaleString("en-US")}x  reserve cap ${V5.mines.capMult}x`);
    check(`mines v5 ${m}`, V5.mines.edgeFactor, ...BAND);
  }
}

// ------------------------------------------------------------------
// Blackjack — infinite-deck DP (optimal strategy) + single-deck MC
// Rules as in contract: fresh single deck/hand, dealer stands all 17,
// natural 2.5x incl. split-hand two-card 21, double only hard 9/10/11
// (ace=1 basis, so A+8/A+9 may double) first decision unsplit, split
// equal-rank pair once, no double after split, split aces one card,
// dealer hole drawn after player acts (no peek), player 21 (3+ cards
// or doubled) PUSHES dealer natural, no insurance/surrender.
// Two-seat: one player, both seats, hit/stand only, same payouts.
// Win mult w is gross per unit wagered (doubled win returns 2w per
// initial stake); natural b per seat stake; push returns wager.
// ------------------------------------------------------------------
const BJ_VALS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const BJ_PROBS = [1, 1, 1, 1, 1, 1, 1, 1, 1, 4].map((x) => x / 13);
function bjAdd(total, soft, v) {
  if (v === 1) return total + 11 <= 21 ? [total + 11, true] : [total + 1, soft];
  let t = total + v, s = soft;
  if (t > 21 && s) { t -= 10; s = false; }
  return [t, s];
}
function dealerDist(up) {
  const memo = new Map();
  function rec(total, soft, n) {
    const key = `${total}|${soft}|${n}`;
    if (memo.has(key)) return memo.get(key);
    let out = {};
    if (n === 2 && total === 21) out = { natural: 1 };
    else if (total > 21) out = { bust: 1 };
    else if (n >= 2 && total >= 17) out = { [total]: 1 };
    else for (let i = 0; i < 10; i++) {
      const [t, s] = bjAdd(total, soft, BJ_VALS[i]);
      const sub = rec(t, s, n + 1);
      for (const k in sub) out[k] = (out[k] || 0) + BJ_PROBS[i] * sub[k];
    }
    memo.set(key, out);
    return out;
  }
  const [t, s] = up === 1 ? [11, true] : [up, false];
  return rec(t, s, 1);
}
function bjStandEV(pt, up, w) {
  const d = dealerDist(up);
  let ev = 0;
  for (const k in d) {
    const p = d[k];
    if (k === "bust") ev += p * (w - 1);
    else if (k === "natural") { if (pt !== 21) ev -= p; } // 21 pushes dealer natural
    else if (pt > +k) ev += p * (w - 1);
    else if (pt < +k) ev -= p;
  }
  return ev;
}
function bjSolver(w, b, allowDouble, allowSplit) {
  const memo = new Map(), actions = {};
  function ev(total, soft, n, pairVal, up, canDouble, isSplitHand) {
    if (total > 21) return -1;
    if (n === 2 && total === 21) return (1 - (dealerDist(up).natural || 0)) * (b - 1);
    const key = [total, soft ? 1 : 0, Math.min(n, 3), pairVal, up, canDouble ? 1 : 0, isSplitHand ? 1 : 0].join("|");
    if (memo.has(key)) return memo.get(key);
    let best = bjStandEV(total, up, w), bestA = "S";
    let hitEV = 0;
    for (let i = 0; i < 10; i++) {
      const [t, s] = bjAdd(total, soft, BJ_VALS[i]);
      hitEV += BJ_PROBS[i] * (t > 21 ? -1 : ev(t, s, n + 1, 0, up, false, isSplitHand));
    }
    if (hitEV > best) { best = hitEV; bestA = "H"; }
    const hard = soft ? total - 10 : total;
    if (allowDouble && canDouble && !isSplitHand && n === 2 && hard >= 9 && hard <= 11) {
      let dEV = 0;
      for (let i = 0; i < 10; i++) {
        const [t] = bjAdd(total, soft, BJ_VALS[i]);
        dEV += BJ_PROBS[i] * (t > 21 ? -2 : 2 * bjStandEV(t, up, w));
      }
      if (dEV > best) { best = dEV; bestA = "D"; }
    }
    if (allowSplit && pairVal && n === 2 && !isSplitHand) {
      let one = 0;
      if (pairVal === 1) {
        for (let i = 0; i < 10; i++) {
          const [t] = bjAdd(11, true, BJ_VALS[i]);
          one += BJ_PROBS[i] * (t === 21 ? ev(21, true, 2, 0, up, false, true) : bjStandEV(t, up, w));
        }
      } else {
        for (let i = 0; i < 10; i++) {
          const [t, s] = bjAdd(pairVal, false, BJ_VALS[i]);
          one += BJ_PROBS[i] * ev(t, s, 2, 0, up, false, true);
        }
      }
      if (2 * one > best) { best = 2 * one; bestA = "P"; }
    }
    memo.set(key, best);
    actions[key] = bestA;
    return best;
  }
  return { ev, actions };
}
function bjOverallInf(w, b, allowDouble, allowSplit) {
  const { ev, actions } = bjSolver(w, b, allowDouble, allowSplit);
  let profit = 0, wagered = 0;
  const cases = [];
  for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) {
    const vi = BJ_VALS[i], vj = BJ_VALS[j];
    if (vi === 10 && vj === 10) {
      cases.push({ vi, vj, p: 4 / 169, pair: 10 });   // equal rank (JJ/QQ/KK/TT)
      cases.push({ vi, vj, p: 12 / 169, pair: 0 });   // unequal ten-values
    } else cases.push({ vi, vj, p: BJ_PROBS[i] * BJ_PROBS[j], pair: vi === vj ? vi : 0 });
  }
  for (const up of BJ_VALS) {
    const pu = up === 10 ? 4 / 13 : 1 / 13;
    for (const c of cases) {
      let [t, s] = c.vi === 1 ? [11, true] : [c.vi, false];
      [t, s] = bjAdd(t, s, c.vj);
      profit += pu * c.p * ev(t, s, 2, c.pair, up, true, false);
      const a = actions[[t, s ? 1 : 0, 2, c.pair, up, 1, 0].join("|")];
      wagered += pu * c.p * (a === "D" || a === "P" ? 2 : 1);
    }
  }
  return { profit, wagered, ratio: (wagered + profit) / wagered, actions };
}
function handValR(cards) {
  let t = 0, aces = 0;
  for (const c of cards) { if (c === 0) { aces++; t += 11; } else t += Math.min(c + 1, 10); }
  while (t > 21 && aces > 0) { t -= 10; aces--; }
  return { total: t, soft: aces > 0 };
}
const isNatR = (cards) => cards.length === 2 && handValR(cards).total === 21;
function bjPayoutHand(cards, dealer, doubled, w, b) {
  const wager = doubled ? 2 : 1;
  const you = handValR(cards).total, house = handValR(dealer).total;
  const youNat = isNatR(cards) && !doubled, houseNat = isNatR(dealer);
  if (you > 21) return 0;
  if (youNat && houseNat) return wager;
  if (youNat) return b;
  if (house > 21 || you > house) return wager * w;
  if (you === house) return wager;
  return 0;
}
function simBlackjackSolo(N, seed, w, b) {
  const { actions } = bjOverallInf(w, b, true, true);
  const rand = rng(seed);
  const base = []; for (let s = 0; s < 4; s++) for (let r = 0; r < 13; r++) base.push(r);
  const upVal = (r) => (r === 0 ? 1 : Math.min(r + 1, 10));
  const act = (cards, up, canDouble, isSplit, pairVal) => {
    const { total, soft } = handValR(cards);
    return actions[[total, soft ? 1 : 0, Math.min(cards.length, 3), pairVal || 0, upVal(up),
      canDouble ? 1 : 0, isSplit ? 1 : 0].join("|")] || "S";
  };
  let ret = 0, wag = 0;
  for (let n = 0; n < N; n++) {
    const deck = [...base];
    for (let i = 51; i > 0; i--) { const j = Math.floor(rand() * (i + 1));[deck[i], deck[j]] = [deck[j], deck[i]]; }
    let di = 0;
    const player = [deck[di++], deck[di++]], up = deck[di++];
    const dealer = [up];
    const dealerPlay = () => { while (dealer.length < 2 || handValR(dealer).total < 17) dealer.push(deck[di++]); };
    let hands = [{ cards: player, doubled: false }], wagered = 1;
    if (isNatR(player)) dealerPlay();
    else {
      const a = act(player, up, true, false, player[0] === player[1] ? upVal(player[0]) : 0);
      if (a === "P") {
        wagered += 1;
        hands = [{ cards: [player[0], deck[di++]], doubled: false },
                 { cards: [player[1], deck[di++]], doubled: false }];
        if (player[0] !== 0) for (const h of hands) {
          while (handValR(h.cards).total < 21 && act(h.cards, up, false, true, 0) !== "S") h.cards.push(deck[di++]);
        }
        dealerPlay();
      } else if (a === "D") {
        wagered += 1; hands[0].doubled = true; hands[0].cards.push(deck[di++]); dealerPlay();
      } else {
        while (handValR(hands[0].cards).total < 21) {
          const aa = act(hands[0].cards, up, hands[0].cards.length === 2, false, 0);
          if (aa === "S") break;
          if (aa === "D") { wagered += 1; hands[0].doubled = true; hands[0].cards.push(deck[di++]); break; }
          hands[0].cards.push(deck[di++]);
        }
        dealerPlay();
      }
    }
    for (const h of hands) ret += bjPayoutHand(h.cards, dealer, h.doubled, w, b);
    wag += wagered;
  }
  return { ratio: ret / wag, profitPerInitial: ret / N - wag / N, wagered: wag / N };
}
function simBlackjackTwoSeat(N, seed, w, b) {
  const { actions } = bjOverallInf(w, b, false, false);
  const rand = rng(seed);
  const base = []; for (let s = 0; s < 4; s++) for (let r = 0; r < 13; r++) base.push(r);
  const upVal = (r) => (r === 0 ? 1 : Math.min(r + 1, 10));
  let ret = 0;
  for (let n = 0; n < N; n++) {
    const deck = [...base];
    for (let i = 51; i > 0; i--) { const j = Math.floor(rand() * (i + 1));[deck[i], deck[j]] = [deck[j], deck[i]]; }
    let di = 0;
    const seats = [[deck[di++], deck[di++]], [deck[di++], deck[di++]]];
    const up = deck[di++], dealer = [up];
    for (const h of seats) {
      if (isNatR(h)) continue;
      while (handValR(h).total < 21) {
        const { total, soft } = handValR(h);
        const a = actions[[total, soft ? 1 : 0, Math.min(h.length, 3), 0, upVal(up),
          h.length === 2 ? 1 : 0, 0].join("|")] || "S";
        if (a === "S") break;
        h.push(deck[di++]);
      }
    }
    while (dealer.length < 2 || handValR(dealer).total < 17) dealer.push(deck[di++]);
    for (const h of seats) ret += bjPayoutHand(h, dealer, false, w, b);
  }
  return { ratio: ret / (2 * N), profitPerSeat: ret / (2 * N) - 1 };
}
function blackjack() {
  console.log("\n== Blackjack (infinite-deck DP optimal + single-deck seeded MC, DP strategy) ==");
  const N = 400000;
  for (const [label, w, b] of [["v4 / JUI solo win2.00 BJ2.50", 2, 2.5],
                               ["JUI live win1.85 BJ2.25", 1.85, 2.25],
                               [`v5 solo win${V5.blackjackSolo.win} BJ${V5.blackjackSolo.natural}`, V5.blackjackSolo.win, V5.blackjackSolo.natural]]) {
    const inf = bjOverallInf(w, b, true, true);
    const mc = simBlackjackSolo(N, 13579, w, b);
    console.log(`solo ${label}: inf-deck RTP ${pct(inf.ratio)} profit/init ${(100 * inf.profit).toFixed(2)}% | ` +
      `single-deck MC(${N}) RTP ${pct(mc.ratio)} profit/init ${(100 * mc.profitPerInitial).toFixed(2)}% wagered/init ${mc.wagered.toFixed(4)}`);
    if (label.startsWith("v5")) check("blackjack solo v5 MC", mc.ratio, ...BAND);
  }
  for (const [label, w, b] of [["v4 win2.00 BJ2.50", 2, 2.5],
                               ["JUI live win1.85 BJ2.25", 1.85, 2.25],
                               [`v5 win${V5.blackjackTwoSeat.win} BJ${V5.blackjackTwoSeat.natural}`, V5.blackjackTwoSeat.win, V5.blackjackTwoSeat.natural]]) {
    const inf = bjOverallInf(w, b, false, false);
    const mc = simBlackjackTwoSeat(N, 24680, w, b);
    console.log(`two-seat ${label}: inf-deck RTP ${pct(inf.ratio)} | single-deck MC(${N}) RTP ${pct(mc.ratio)} profit/seat ${(100 * mc.profitPerSeat).toFixed(2)}%`);
    if (label.startsWith("v5")) check("blackjack two-seat v5 MC", mc.ratio, ...BAND);
  }
}

// ------------------------------------------------------------------
// Poker: 7-card evaluator (ordering identical to play.ts bestHand)
// ------------------------------------------------------------------
const _counts = new Int8Array(15);
function eval7(cards) {
  _counts.fill(0);
  let mask = 0;
  const sm = [0, 0, 0, 0], sc = [0, 0, 0, 0];
  for (let i = 0; i < 7; i++) {
    const c = cards[i], r = c % 13, s = (c / 13) | 0, v = r === 0 ? 14 : r + 1;
    _counts[v]++; mask |= 1 << v; sm[s] |= 1 << v; sc[s]++;
  }
  let fs = -1;
  for (let s = 0; s < 4; s++) if (sc[s] >= 5) fs = s;
  const shOf = (m) => {
    for (let hi = 14; hi >= 6; hi--) { const need = 31 << (hi - 4); if ((m & need) === need) return hi; }
    const wheel = (1 << 14) | (1 << 5) | (1 << 4) | (1 << 3) | (1 << 2);
    return (m & wheel) === wheel ? 5 : 0;
  };
  if (fs >= 0) { const sh = shOf(sm[fs]); if (sh) return 8e10 + sh * 1e8; }
  let quad = 0, trip1 = 0, trip2 = 0, pair1 = 0, pair2 = 0;
  for (let v = 14; v >= 2; v--) {
    const c = _counts[v];
    if (c === 4) quad = v;
    else if (c === 3) { if (!trip1) trip1 = v; else trip2 = v; }
    else if (c === 2) { if (!pair1) pair1 = v; else if (!pair2) pair2 = v; }
  }
  const kick = (arr) => arr.reduce((s, r, i) => s + r * 15 ** (4 - i), 0);
  const topRanks = (exclude, n) => {
    const out = [];
    for (let v = 14; v >= 2 && out.length < n; v--) if (_counts[v] && !exclude.includes(v)) out.push(v);
    return out;
  };
  if (quad) return 7e10 + quad * 1e8 + kick([quad, ...topRanks([quad], 1)]);
  if (trip1 && (trip2 || pair1)) return 6e10 + trip1 * 1e8 + kick([trip1, trip2 || pair1]);
  if (fs >= 0) {
    const ranks = [];
    for (let v = 14; v >= 2; v--) if ((sm[fs] >> v) & 1) ranks.push(v);
    return 5e10 + ranks[0] * 1e8 + kick(ranks.slice(0, 5));
  }
  const sh = shOf(mask);
  if (sh) return 4e10 + sh * 1e8;
  if (trip1) return 3e10 + trip1 * 1e8 + kick([trip1, ...topRanks([trip1], 2)]);
  if (pair1 && pair2) return 2e10 + pair1 * 1e8 + kick([pair1, pair2, ...topRanks([pair1, pair2], 1)]);
  if (pair1) return 1e10 + pair1 * 1e8 + kick([pair1, ...topRanks([pair1], 3)]);
  return kick(topRanks([], 5));
}
function dealerQualifies(cards, score) {
  if (score >= 2e10) return true;
  const seen = new Set();
  for (const c of cards) {
    const r = c % 13, v = r === 0 ? 14 : r + 1;
    if (v >= 4) { if (seen.has(v)) return true; seen.add(v); }
  }
  return false;
}
function shuffledDeck(rand) {
  const d = [...Array(52).keys()];
  for (let i = 51; i > 0; i--) { const j = Math.floor(rand() * (i + 1));[d[i], d[j]] = [d[j], d[i]]; }
  return d;
}

// Heads-up: house-banked showdown, fold offered each street but
// continuing is free (no extra wager), so never-fold is optimal.
// By symmetry P(win)=P(lose)=(1-P(tie))/2; RTP = w*(1-Pt)/2 + Pt.
function headsUp() {
  console.log("\n== Heads-up Hold'em (seeded MC; never-fold optimal) ==");
  const N = 600000, rand = rng(424242);
  let ties = 0, wins = 0;
  for (let n = 0; n < N; n++) {
    const d = shuffledDeck(rand);
    const board = d.slice(4, 9);
    const a = eval7([...d.slice(0, 2), ...board]);
    const b = eval7([...d.slice(2, 4), ...board]);
    if (a === b) ties++; else if (a > b) wins++;
  }
  const pt = ties / N;
  const rtp = (w) => w * (1 - pt) / 2 + pt;
  console.log(`MC(${N}) P(tie)=${pt.toFixed(5)} P(win)=${(wins / N).toFixed(5)}`);
  console.log(`v4 win1.96 (2% rake) RTP ${pct(rtp(1.96))} | v5 win${V5.headsUp.win} (5% rake) RTP ${pct(rtp(V5.headsUp.win))}`);
  check("heads-up v5", rtp(V5.headsUp.win), ...BAND);
}

// Casino Hold'em: ante 1, call 2 or fold after hole+flop.
// Optimal call iff E[gross return | hole, flop] > 2 (fold returns 0,
// profit -1; call wagers 3 total). Per-flop category probabilities
// are estimated by seeded sampling of completions (turn/river/dealer
// hole); the same sampled states evaluate v4 and v5 payouts.
function casinoHoldem() {
  console.log("\n== Casino Hold'em (seeded MC, sampled-optimal call, split-sample) ==");
  // Split-sample: first half of completions decides call/fold, second
  // half evaluates it. Deciding and evaluating on the same samples
  // biases RTP up (winner's curse at the call threshold).
  const STATES = 20000, SAMPLES = 1000, rand = rng(20261218);
  const states = [];
  for (let s = 0; s < STATES; s++) {
    const d = shuffledDeck(rand);
    const hole = [d[0], d[1]], flop = [d[2], d[3], d[4]], rem = d.slice(5);
    const halves = [{ nq: 0, qw: 0, royal: 0, push: 0 }, { nq: 0, qw: 0, royal: 0, push: 0 }];
    const pc = [hole[0], hole[1], flop[0], flop[1], flop[2], 0, 0];
    const dc = [0, 0, flop[0], flop[1], flop[2], 0, 0];
    for (let i = 0; i < SAMPLES; i++) {
      let a = Math.floor(rand() * 47), b, c, e;
      do { b = Math.floor(rand() * 47); } while (b === a);
      do { c = Math.floor(rand() * 47); } while (c === a || c === b);
      do { e = Math.floor(rand() * 47); } while (e === a || e === b || e === c);
      pc[5] = rem[a]; pc[6] = rem[b];
      dc[0] = rem[c]; dc[1] = rem[e]; dc[5] = rem[a]; dc[6] = rem[b];
      const you = eval7(pc), house = eval7(dc);
      const h = halves[i < SAMPLES / 2 ? 0 : 1];
      if (!dealerQualifies(dc, house)) h.nq++;
      else if (you > house) { if (you >= 8e10 + 14e8) h.royal++; else h.qw++; }
      else if (you === house) h.push++;
    }
    const toP = (h) => ({ pNQ: h.nq / (SAMPLES / 2), pQW: h.qw / (SAMPLES / 2),
                          pR: h.royal / (SAMPLES / 2), pPush: h.push / (SAMPLES / 2) });
    states.push({ dec: toP(halves[0]), eval: toP(halves[1]) });
  }
  const evOf = (p, nonQual, qualWin, royalPay, pushPay) =>
    nonQual * p.pNQ + qualWin * p.pQW + royalPay * p.pR + pushPay * p.pPush;
  const evaluate = (nonQual, qualWin, royalPay, pushPay) => {
    let ret = 0, wag = 0, calls = 0;
    for (const st of states) {
      if (evOf(st.dec, nonQual, qualWin, royalPay, pushPay) > 2) {
        calls++; ret += evOf(st.eval, nonQual, qualWin, royalPay, pushPay); wag += 3;
      } else wag += 1;
    }
    return { callRate: calls / STATES, ratio: ret / wag, profitPerAnte: (ret - wag) / STATES };
  };
  const v4 = evaluate(4, 6, 105, 3);
  const v5 = evaluate(V5.casinoHoldem.nonQualify, V5.casinoHoldem.qualifyWin, V5.casinoHoldem.royal, V5.casinoHoldem.push);
  console.log(`states=${STATES} completions/state=${SAMPLES} (half decide, half evaluate)`);
  console.log(`v4 nonqual4.00 qualwin6.00 push3 royal105: call ${(100 * v4.callRate).toFixed(1)}% RTP ${pct(v4.ratio)} profit/ante ${(100 * v4.profitPerAnte).toFixed(2)}%`);
  console.log(`v5 nonqual${V5.casinoHoldem.nonQualify} qualwin${V5.casinoHoldem.qualifyWin} push3 royal105: call ${(100 * v5.callRate).toFixed(1)}% RTP ${pct(v5.ratio)} profit/ante ${(100 * v5.profitPerAnte).toFixed(2)}%`);
  // Wider assertion band: two-level MC has ~0.25pt standard error
  // on the ratio at this size.
  check("casino holdem v5", v5.ratio, 0.94, 0.96);
}

// ------------------------------------------------------------------
export function main() {
  console.log("Riser RTP v4 / JUI / v5 — RTP = E[gross return]/E[total wagered], target 94.5–95.5%");
  dice(); roulette(); slots(); plinko(); keno(); baccarat(); hilo(); mines();
  blackjack(); headsUp(); casinoHoldem();
  console.log(failures === 0 ? "\nALL ASSERTIONS PASSED" : `\n${failures} ASSERTION(S) FAILED`);
  if (failures) process.exitCode = 1;
}
if (import.meta.url === `file://${process.argv[1]}`) main();
