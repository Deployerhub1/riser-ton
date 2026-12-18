import { beginCell } from "@ton/core";
import {
  BACCARAT_MULTS,
  BLACKJACK_MULTS,
  DICE_MULTS,
  HEADS_UP_MULT,
  HILO_SINGLE_MULT,
  HILO_STREAK_CAP,
  HILO_STREAK_START,
  HOLDEM_MULTS,
  MINES_EDGE,
  MINES_MAX_MULT,
  PLINKO_MULTS,
  ROULETTE_MULTS,
  SLOT_PAIR_MULT,
  SLOT_STRIP,
  SLOT_TRIPLES,
  TWO_SEAT_MULTS,
  kenoMult,
  statedExactSum,
  type TableId,
} from "@/data/tables";

export type Suit = "spade" | "heart" | "diamond" | "club";
export type Card = { rank: string; suit: Suit };
export type Tone = "gain" | "loss" | "push";

export type Show = {
  stake: number;
  result: string;
  payout: number;
  tone: Tone;
  dice?: [number, number];
  pocket?: number;
  reels?: [string, string, string];
  draw?: number[];
  picks?: number[];
  bucket?: number;
  cards?: Card[];
  dealer?: Card[];
  other?: Card[];
  board?: Card[];
  mines?: number[];
};

const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
const SUITS: Suit[] = ["spade", "heart", "diamond", "club"];
const REDS = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);

export function randInt(n: number) {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x1_0000_0000 / n) * n;
  let value = 0;
  do {
    crypto.getRandomValues(buf);
    value = buf[0];
  } while (value >= limit);
  return value % n;
}

/** A draw source: given n, returns a whole number from 0 to n - 1. */
export type Rand = (n: number) => number;

/**
 * The seeded stream that reproduces a settled round from its beta —
 * the house reveal mixed with the player's seed. Draw number counter
 * (starting at 0) for range n is
 * (hash of a cell holding beta as uint256 then counter as uint32, shifted
 * right by 192 bits) modulo n. The house contract draws in exactly this
 * order, so the table can show the same cards and numbers the house paid on.
 */
export function seededRand(beta: bigint): Rand {
  let counter = 0;
  return (n: number) => {
    const cell = beginCell().storeUint(beta, 256).storeUint(counter, 32).endCell();
    counter += 1;
    const hash = BigInt(`0x${cell.hash().toString("hex")}`);
    return Number((hash >> 192n) % BigInt(n));
  };
}

/** Card for a drawn index from 0 to 51: rank cycles every 13, then the suit. */
export function cardFromIndex(index: number): Card {
  return { rank: RANKS[index % 13], suit: SUITS[Math.floor(index / 13)] };
}

/** Draw distinct indexes by rejection: keep drawing until each one is new. */
function drawDistinct(rng: Rand, range: number, count: number): number[] {
  const seen: number[] = [];
  while (seen.length < count) {
    const value = rng(range);
    if (!seen.includes(value)) seen.push(value);
  }
  return seen;
}

export function shuffle<T>(items: T[]): T[] {
  const next = [...items];
  for (let i = next.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [next[i], next[j]] = [next[j], next[i]];
  }
  return next;
}

export function freshDeck(): Card[] {
  const deck: Card[] = [];
  for (const suit of SUITS) for (const rank of RANKS) deck.push({ rank, suit });
  return shuffle(deck);
}

export function draw(deck: Card[]): Card {
  const card = deck.pop();
  if (!card) throw new Error("The shoe is empty.");
  return card;
}

function money(stake: number, mult: number) {
  const payout = Math.round(stake * mult * 100) / 100;
  const tone: Tone = payout > stake ? "gain" : payout === stake ? "push" : payout > 0 ? "gain" : "loss";
  return { payout, tone: payout === 0 ? "loss" : tone };
}

function paid(stake: number, mult: number, result: string, extra: Partial<Show> = {}): Show {
  const { payout, tone } = money(stake, mult);
  return { stake, result, payout, tone, ...extra };
}

export function rollDice(mark: string, stake: number, rng: Rand = randInt): Show {
  const a = rng(6) + 1;
  const b = rng(6) + 1;
  const sum = a + b;
  let mult = 0;
  if (mark === "under") mult = sum < 7 ? DICE_MULTS.underOver : 0;
  else if (mark === "over") mult = sum > 7 ? DICE_MULTS.underOver : 0;
  else if (mark === "seven") mult = sum === 7 ? DICE_MULTS.seven : 0;
  else if (mark.startsWith("sum ")) {
    const want = Number(mark.slice(4));
    mult = sum === want ? (statedExactSum(want) ?? 0) : 0;
  }
  return paid(stake, mult, `${a} + ${b} = ${sum}`, { dice: [a, b] });
}

export function spinWheel(mark: string, stake: number, rng: Rand = randInt): Show {
  const pocket = rng(37);
  const color = pocket === 0 ? "green" : REDS.has(pocket) ? "red" : "black";
  let mult = 0;
  if (mark.startsWith("straight ")) mult = pocket === Number(mark.slice(9)) ? ROULETTE_MULTS.straight : 0;
  else if (mark === "red" || mark === "black") mult = pocket !== 0 && color === mark ? ROULETTE_MULTS.evenMoney : 0;
  else if (mark === "even") mult = pocket !== 0 && pocket % 2 === 0 ? ROULETTE_MULTS.evenMoney : 0;
  else if (mark === "odd") mult = pocket % 2 === 1 ? ROULETTE_MULTS.evenMoney : 0;
  else if (mark.endsWith("dozen")) {
    const band = mark.startsWith("1") ? [1, 12] : mark.startsWith("2") ? [13, 24] : [25, 36];
    mult = pocket >= band[0] && pocket <= band[1] ? ROULETTE_MULTS.dozenColumn : 0;
  } else if (mark.endsWith("column")) {
    // Columns run down the board: 1st = 1,4,…34; 2nd = 2,5,…35; 3rd = 3,6,…36. Zero loses.
    const want = mark.startsWith("1") ? 1 : mark.startsWith("2") ? 2 : 0;
    mult = pocket !== 0 && pocket % 3 === want ? ROULETTE_MULTS.dozenColumn : 0;
  }
  return paid(stake, mult, `${color} ${pocket}`, { pocket });
}

export function spinSlots(stake: number, rng: Rand = randInt): Show {
  // Each reel is one draw of 20 stops (SLOT_STRIP): STAR×5, CHY×4,
  // BELL×4, GEM×3, BAR×2, 7×2 — the same mapping the house pays on.
  const reels: [string, string, string] = [SLOT_STRIP[rng(20)], SLOT_STRIP[rng(20)], SLOT_STRIP[rng(20)]];
  const [a, b, c] = reels;
  let mult = 0;
  if (a === b && b === c) mult = SLOT_TRIPLES[a] ?? 0;
  else if (a === b || b === c || a === c) mult = SLOT_PAIR_MULT;
  return paid(stake, mult, reels.join(" "), { reels });
}

export function dropPlinko(risk: string, stake: number, rng: Rand = randInt): Show {
  let rights = 0;
  for (let i = 0; i < 8; i++) if (rng(2) === 1) rights += 1;
  const table = PLINKO_MULTS[risk as keyof typeof PLINKO_MULTS] ?? PLINKO_MULTS.low;
  const mult = table[rights] ?? 0;
  return paid(stake, mult, `${risk} bucket ${rights}`, { bucket: rights });
}

export function drawKeno(picks: number[], stake: number, rng?: Rand): Show {
  // On TON the draw is rejection draws of 40 until 10 numbers are unique.
  const draw = rng
    ? drawDistinct(rng, 40, 10).map((n) => n + 1).sort((a, b) => a - b)
    : shuffle(Array.from({ length: 40 }, (_, i) => i + 1)).slice(0, 10).sort((a, b) => a - b);
  const hits = picks.filter((n) => draw.includes(n));
  const mult = kenoMult(picks.length, hits.length);
  const payout = stake * mult;
  const tone: Tone = payout > stake ? "gain" : payout === 0 ? "loss" : payout === stake ? "push" : "gain";
  return {
    stake,
    result: `${hits.length}/${picks.length} hit`,
    payout: Math.round(payout * 100) / 100,
    tone,
    draw,
    picks,
  };
}

export function baccaratPoint(cards: Card[]) {
  const pip = (rank: string) => (rank === "A" ? 1 : ["10", "J", "Q", "K"].includes(rank) ? 0 : Number(rank));
  return cards.reduce((sum, card) => sum + pip(card.rank), 0) % 10;
}

export function dealBaccarat(side: string, stake: number, rng?: Rand): Show {
  // On TON cards are rejection draws of 52, dealt player, banker, player,
  // banker, then any third cards in the order the rules call for them.
  const used: number[] = [];
  const deck = rng ? [] : freshDeck();
  const nextCard = (): Card => {
    if (!rng) return draw(deck);
    let index = rng(52);
    while (used.includes(index)) index = rng(52);
    used.push(index);
    return cardFromIndex(index);
  };
  const player: Card[] = [];
  const banker: Card[] = [];
  if (rng) {
    player.push(nextCard());
    banker.push(nextCard());
    player.push(nextCard());
    banker.push(nextCard());
  } else {
    player.push(nextCard(), nextCard());
    banker.push(nextCard(), nextCard());
  }
  let pt = baccaratPoint(player);
  let bt = baccaratPoint(banker);
  if (pt < 8 && bt < 8) {
    let third: Card | null = null;
    if (pt <= 5) {
      third = nextCard();
      player.push(third);
      pt = baccaratPoint(player);
    }
    const bankerDraw =
      third == null ? bt <= 5 : bankerTakes(bt, ["10", "J", "Q", "K"].includes(third.rank) ? 0 : third.rank === "A" ? 1 : Number(third.rank));
    if (bankerDraw) {
      banker.push(nextCard());
      bt = baccaratPoint(banker);
    }
  }
  const winner = pt > bt ? "Player" : bt > pt ? "Banker" : "Tie";
  let mult = 0;
  if (side === "Tie") mult = winner === "Tie" ? BACCARAT_MULTS.Tie : 0;
  else if (winner === "Tie") mult = 1;
  else if (winner === side) mult = side === "Banker" ? BACCARAT_MULTS.Banker : BACCARAT_MULTS.Player;
  return paid(stake, mult, `${winner} ${pt}–${bt}`, { cards: player, dealer: banker });
}

function bankerTakes(total: number, third: number) {
  if (total <= 2) return true;
  if (total === 3) return third !== 8;
  if (total === 4) return third >= 2 && third <= 7;
  if (total === 5) return third >= 4 && third <= 7;
  if (total === 6) return third === 6 || third === 7;
  return false;
}

const ORDER = Object.fromEntries(RANKS.map((rank, index) => [rank, index]));

export function dealHiLo(call: string, stake: number, rng?: Rand): Show {
  // On TON the two cards are two distinct rejection draws of 52.
  const deck = rng ? [] : freshDeck();
  const [first, next] = rng
    ? (drawDistinct(rng, 52, 2).map(cardFromIndex) as [Card, Card])
    : [draw(deck), draw(deck)];
  const cmp = ORDER[next.rank] - ORDER[first.rank];
  let mult = 1;
  let tone: Tone = "push";
  if (cmp === 0) {
    mult = 1;
    tone = "push";
  } else {
    const hit = call === "Higher" ? cmp > 0 : cmp < 0;
    mult = hit ? HILO_SINGLE_MULT : 0;
    tone = hit ? "gain" : "loss";
  }
  const { payout } = money(stake, mult);
  return {
    stake,
    result: `${first.rank} then ${next.rank}`,
    payout,
    tone: mult === 0 ? "loss" : tone,
    cards: [first, next],
  };
}

/* ------------------------------------------------------------------ */
/* Hi-Lo streak: first card shown, call higher/lower from a depleting  */
/* 52-card deck. Same rank pushes and the card is used up; a miss      */
/* loses the stake; cash out after any hit; auto-cashout at 20×.       */
/*                                                                     */
/* The cash-out multiplier starts at 0.95×. Each hit multiplies it by  */
/* (cards left − same-rank cards left) / winning cards left, counted   */
/* before that card is drawn. In preview the whole card sequence is   */
/* known, so the multiplier is rebuilt from the cards. Live on TON    */
/* the house keeps only the current card (cardsA) plus the multiplier */
/* itself (sessionOf hiloMultScaled, x1e18) and the hit count         */
/* (hiloHits) — those chain values are what a live streak is priced   */
/* from, never a rebuilt history.                                     */
/* ------------------------------------------------------------------ */

/** Hits in a streak card sequence: rank changes (a miss would have ended it). */
export function hiloStreakHits(cards: Card[]): number {
  let hits = 0;
  for (let i = 1; i < cards.length; i++) if (cards[i].rank !== cards[i - 1].rank) hits += 1;
  return hits;
}

/**
 * Cash-out multiplier for a streak showing `cards` (first card first),
 * capped at 20×. With no hit yet this is the 0.95× starting point,
 * which cannot be cashed out.
 */
export function hiloStreakMult(cards: Card[]): number {
  let mult = HILO_STREAK_START;
  const seen = new Map<string, number>();
  if (cards.length) seen.set(cards[0].rank, 1);
  for (let i = 1; i < cards.length; i++) {
    const prev = ORDER[cards[i - 1].rank];
    const next = ORDER[cards[i].rank];
    if (next !== prev) {
      const remaining = 52 - i; // cards left before this draw
      const matchLeft = 4 - (seen.get(cards[i - 1].rank) ?? 0);
      // Winning cards left: every unseen card above (or below) the last rank.
      let winning = 0;
      for (const rank of RANKS) {
        const left = 4 - (seen.get(rank) ?? 0);
        if (next > prev ? ORDER[rank] > prev : ORDER[rank] < prev) winning += left;
      }
      if (winning > 0) mult *= (remaining - matchLeft) / winning;
    }
    seen.set(cards[i].rank, (seen.get(cards[i].rank) ?? 0) + 1);
  }
  return Math.min(HILO_STREAK_CAP, mult);
}

/** Cards left above / below / matching the last card of a streak. */
export function hiloStreakOdds(cards: Card[]): { higher: number; lower: number; match: number; left: number } {
  const seen = new Map<string, number>();
  for (const card of cards) seen.set(card.rank, (seen.get(card.rank) ?? 0) + 1);
  const last = cards.length ? ORDER[cards[cards.length - 1].rank] : 0;
  let higher = 0;
  let lower = 0;
  let match = 0;
  for (const rank of RANKS) {
    const left = 4 - (seen.get(rank) ?? 0);
    if (ORDER[rank] > last) higher += left;
    else if (ORDER[rank] < last) lower += left;
    else match = left;
  }
  return { higher, lower, match, left: 52 - cards.length };
}

/**
 * Exact cash-out in raw RISER units, as the house pays it:
 * floor(stake × 95/100 × product of step fractions), capped at 20×.
 * Kept as an exact rational so no rounding drift creeps in.
 */
export function hiloStreakPayoutRaw(stakeRaw: bigint, cards: Card[]): bigint {
  if (stakeRaw <= 0n || hiloStreakHits(cards) < 1) return 0n;
  let num = 95n;
  let den = 100n;
  const seen = new Map<string, number>();
  if (cards.length) seen.set(cards[0].rank, 1);
  for (let i = 1; i < cards.length; i++) {
    const prev = ORDER[cards[i - 1].rank];
    const next = ORDER[cards[i].rank];
    if (next !== prev) {
      const remaining = 52 - i;
      const matchLeft = 4 - (seen.get(cards[i - 1].rank) ?? 0);
      let winning = 0;
      for (const rank of RANKS) {
        const left = 4 - (seen.get(rank) ?? 0);
        if (next > prev ? ORDER[rank] > prev : ORDER[rank] < prev) winning += left;
      }
      if (winning > 0) {
        num *= BigInt(remaining - matchLeft);
        den *= BigInt(winning);
      }
    }
    seen.set(cards[i].rank, (seen.get(cards[i].rank) ?? 0) + 1);
  }
  const exact = (stakeRaw * num) / den;
  const cap = stakeRaw * BigInt(HILO_STREAK_CAP);
  return exact > cap ? cap : exact;
}

/** What the cash-out would become if the next call hits (before the draw). */
export function hiloStreakNextMult(cards: Card[], call: "Higher" | "Lower"): number {
  const odds = hiloStreakOdds(cards);
  const winning = call === "Higher" ? odds.higher : odds.lower;
  if (winning <= 0) return 0;
  return Math.min(HILO_STREAK_CAP, (hiloStreakMult(cards) * (odds.left - odds.match)) / winning);
}

/** Live streak multiplier from the house: sessionOf hiloMultScaled is M x1e18. */
export function hiloMultFromScaled(scaled: bigint): number {
  return Math.min(HILO_STREAK_CAP, Number(scaled) / 1e18);
}

/**
 * Exact live cash-out in raw RISER units, as the house pays it:
 * floor(stake x hiloMultScaled / 1e18), capped at 20x, and only after
 * at least one hit (the house refuses a cash-out before that).
 */
export function hiloPayoutRawScaled(stakeRaw: bigint, scaled: bigint, hits: number): bigint {
  if (stakeRaw <= 0n || hits < 1 || scaled <= 0n) return 0n;
  const exact = (stakeRaw * scaled) / 1_000_000_000_000_000_000n;
  const cap = stakeRaw * BigInt(HILO_STREAK_CAP);
  return exact > cap ? cap : exact;
}

/**
 * Cards left above / below / matching the current card of a live
 * streak, counted from the house's dealtMask (bit c set = card c
 * already seen; card c has rank c % 13, 0 = ace). This is the same
 * count the contract prices the next hit from. A call with no winning
 * cards left (higher than a king, lower than an ace, or every winning
 * card already seen) can only push on a match or lose, so the table
 * disables it.
 */
export function hiloStreakOddsFromMask(
  dealtMask: bigint,
  current: Card | undefined,
): { higher: number; lower: number; match: number; left: number } {
  const last = current ? ORDER[current.rank] : 0;
  let higher = 0;
  let lower = 0;
  let match = 0;
  let left = 0;
  for (let c = 0; c < 52; c += 1) {
    if ((dealtMask >> BigInt(c)) & 1n) continue;
    left += 1;
    const rank = c % 13;
    if (rank > last) higher += 1;
    else if (rank < last) lower += 1;
    else match += 1;
  }
  return { higher, lower, match, left };
}

export function placeMines(count = 3) {
  return shuffle(Array.from({ length: 25 }, (_, i) => i)).slice(0, count);
}

/**
 * Cash-out multiplier after `safe` safe tiles with `mineCount` mines:
 * fair odds × 0.95, kept exact (no rounding to 2dp), capped at 1,000×.
 * mult = 0.95 × C(25, safe) / C(25 − mineCount, safe).
 */
export function mineMult(safe: number, mineCount = 3) {
  if (safe <= 0) return 0;
  let fair = 1;
  for (let i = 0; i < safe; i++) fair *= (25 - i) / (25 - mineCount - i);
  return Math.min(MINES_MAX_MULT, MINES_EDGE * fair);
}

function choose(n: number, k: number): bigint {
  if (k < 0 || k > n) return 0n;
  const kk = Math.min(k, n - k);
  let out = 1n;
  for (let i = 0; i < kk; i++) out = (out * BigInt(n - i)) / BigInt(i + 1);
  return out;
}

/**
 * Exact cash-out in raw RISER units, as the house pays it:
 * floor(stake × 95 × C(25, safe) / (100 × C(25 − mineCount, safe))),
 * never more than 1,000× the stake.
 */
export function minePayoutRaw(stakeRaw: bigint, safe: number, mineCount = 3): bigint {
  if (safe <= 0 || stakeRaw <= 0n) return 0n;
  const exact = (stakeRaw * 95n * choose(25, safe)) / (100n * choose(25 - mineCount, safe));
  const cap = stakeRaw * BigInt(MINES_MAX_MULT);
  return exact > cap ? cap : exact;
}

/** Short multiplier for buttons and labels: 1.08×, 23.75×, 1,000×. */
export function fmtMult(mult: number): string {
  if (mult >= 100) return `${Math.round(mult).toLocaleString()}×`;
  return `${mult.toFixed(2)}×`;
}

export function handTotal(cards: Card[]) {
  let total = 0;
  let aces = 0;
  for (const card of cards) {
    if (card.rank === "A") {
      aces += 1;
      total += 11;
    } else if (["K", "Q", "J", "10"].includes(card.rank)) total += 10;
    else total += Number(card.rank);
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }
  return { total, soft: aces > 0 };
}

export function canDouble(cards: Card[]) {
  if (cards.length !== 2) return false;
  const hard = cards.reduce((sum, card) => sum + (card.rank === "A" ? 1 : ["K", "Q", "J", "10"].includes(card.rank) ? 10 : Number(card.rank)), 0);
  return hard === 9 || hard === 10 || hard === 11;
}

export function dealerPlay(deck: Card[], dealer: Card[]) {
  const hand = [...dealer];
  while (handTotal(hand).total < 17) hand.push(draw(deck));
  return hand;
}

export function bjPayout(
  stake: number,
  player: Card[],
  dealer: Card[],
  doubled: boolean,
  winMult: number = BLACKJACK_MULTS.win,
): Show {
  const wager = doubled ? stake * 2 : stake;
  const you = handTotal(player).total;
  const house = handTotal(dealer).total;
  const youNatural = player.length === 2 && you === 21 && !doubled;
  const houseNatural = dealer.length === 2 && house === 21;
  let returned = 0;
  if (you > 21) returned = 0;
  else if (youNatural && houseNatural) returned = wager;
  else if (youNatural) returned = stake * BLACKJACK_MULTS.natural;
  else if (house > 21 || you > house) returned = wager * winMult;
  else if (you === house) returned = wager;
  const tone: Tone = returned === 0 ? "loss" : returned === wager ? "push" : "gain";
  return {
    stake,
    result: `You ${you} · dealer ${house}`,
    payout: Math.round(returned * 100) / 100,
    tone,
    cards: player,
    dealer,
  };
}

const RANK_VALUE: Record<string, number> = {
  A: 14,
  K: 13,
  Q: 12,
  J: 11,
  "10": 10,
  "9": 9,
  "8": 8,
  "7": 7,
  "6": 6,
  "5": 5,
  "4": 4,
  "3": 3,
  "2": 2,
};

function eval5(cards: Card[]) {
  const ranks = cards.map((card) => RANK_VALUE[card.rank]).sort((a, b) => b - a);
  const flush = cards.every((card) => card.suit === cards[0].suit);
  const unique = [...new Set(ranks)];
  let straightHigh = 0;
  if (unique.length === 5 && unique[0] - unique[4] === 4) straightHigh = unique[0];
  if (unique.join() === "14,5,4,3,2") straightHigh = 5;
  const counts = new Map<number, number>();
  for (const rank of ranks) counts.set(rank, (counts.get(rank) ?? 0) + 1);
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const kick = groups.map(([rank]) => rank);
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
  return cat * 1e10 + high * 1e8 + kick.reduce((sum, rank, index) => sum + rank * 15 ** (4 - index), 0);
}

export function bestHand(cards: Card[]) {
  let best = 0;
  for (let a = 0; a < cards.length; a++) {
    for (let b = a + 1; b < cards.length; b++) {
      for (let c = b + 1; c < cards.length; c++) {
        for (let d = c + 1; d < cards.length; d++) {
          for (let e = d + 1; e < cards.length; e++) {
            best = Math.max(best, eval5([cards[a], cards[b], cards[c], cards[d], cards[e]]));
          }
        }
      }
    }
  }
  return best;
}

export function qualifies(cards: Card[]) {
  const ranks = cards.map((card) => RANK_VALUE[card.rank]);
  const counts = new Map<number, number>();
  for (const rank of ranks) counts.set(rank, (counts.get(rank) ?? 0) + 1);
  for (const [rank, count] of counts) if (count >= 2 && rank >= 4) return true;
  return bestHand(cards) >= 2 * 1e10;
}

export function settleHoldemCards(stake: number, hole: Card[], board: Card[], dealerHole: Card[]): Show {
  const you = bestHand([...hole, ...board]);
  const house = bestHand([...dealerHole, ...board]);
  const dealerCards = [...dealerHole, ...board];
  if (!qualifies(dealerCards)) {
    return {
      stake,
      result: "Dealer has no pair of fours. Ante returns 1.96×. Call comes back.",
      payout: stake * HOLDEM_MULTS.noQualify,
      tone: "gain",
      cards: hole,
      dealer: dealerHole,
      board,
    };
  }
  if (you > house) {
    const royal = you >= 8 * 1e10 + 14 * 1e8;
    return {
      stake,
      result: royal ? "Royal flush — 105× the ante." : "You win",
      payout: stake * (royal ? HOLDEM_MULTS.royal : HOLDEM_MULTS.win),
      tone: "gain",
      cards: hole,
      dealer: dealerHole,
      board,
    };
  }
  if (you === house) return { stake, result: "Push", payout: stake * HOLDEM_MULTS.push, tone: "push", cards: hole, dealer: dealerHole, board };
  return { stake, result: "Dealer wins", payout: 0, tone: "loss", cards: hole, dealer: dealerHole, board };
}

export function dealHoldem(stake: number, call: boolean): Show {
  const deck = freshDeck();
  const hole = [draw(deck), draw(deck)];
  const flop = [draw(deck), draw(deck), draw(deck)];
  const dealerHole = [draw(deck), draw(deck)];
  if (!call) {
    return { stake, result: "Folded", payout: 0, tone: "loss", cards: hole, dealer: dealerHole, board: flop };
  }
  const board = [...flop, draw(deck), draw(deck)];
  return settleHoldemCards(stake, hole, board, dealerHole);
}

export function dealHeadsUp(stake: number): Show {
  const deck = freshDeck();
  const host = [draw(deck), draw(deck)];
  const seat = [draw(deck), draw(deck)];
  const board = [draw(deck), draw(deck), draw(deck), draw(deck), draw(deck)];
  const hostBest = bestHand([...host, ...board]);
  const seatBest = bestHand([...seat, ...board]);
  if (hostBest === seatBest) return paid(stake, 1, "Split pot", { cards: host, other: seat, board });
  if (hostBest > seatBest) {
    const payout = Math.round(stake * HEADS_UP_MULT * 100) / 100;
    return { stake, result: "Host wins — 1.90× back.", payout, tone: "gain", cards: host, other: seat, board };
  }
  return paid(stake, 0, "Seat wins.", { cards: host, other: seat, board });
}

export function autoSeat(deck: Card[]) {
  const hand = [draw(deck), draw(deck)];
  while (handTotal(hand).total < 17) hand.push(draw(deck));
  return hand;
}

export function dealTwoSeat(stake: number): Show {
  const deck = freshDeck();
  const a = autoSeat(deck);
  const b = autoSeat(deck);
  const dealer = dealerPlay(deck, [draw(deck), draw(deck)]);
  const one = bjPayout(stake, a, dealer, false, TWO_SEAT_MULTS.win);
  const two = bjPayout(stake, b, dealer, false, TWO_SEAT_MULTS.win);
  const payout = Math.round((one.payout + two.payout) * 100) / 100;
  const tone: Tone = payout > stake * 2 ? "gain" : payout === 0 ? "loss" : payout === stake * 2 ? "push" : payout > stake ? "gain" : "loss";
  return {
    stake,
    result: `Seat A ${handTotal(a).total} · seat B ${handTotal(b).total} · dealer ${handTotal(dealer).total}`,
    payout,
    tone,
    cards: a,
    other: b,
    dealer,
  };
}

/**
 * Reproduce the settled round for one of the seven TON tables from
 * its beta, using the same draw order as the house contract:
 * dice two draws of 6, roulette one draw of 37, slots three draws of 20 stops,
 * plinko eight draws of 2, keno rejection draws of 40 until 10 are unique,
 * baccarat rejection draws of 52 in deal order, hilo two distinct draws of 52.
 */
export function showFromBeta(
  table: TableId,
  mark: string,
  stake: number,
  picks: number[],
  beta: bigint,
): Show | null {
  const rng = seededRand(beta);
  if (table === "dice") return rollDice(mark, stake, rng);
  if (table === "roulette") return spinWheel(mark, stake, rng);
  if (table === "slots") return spinSlots(stake, rng);
  if (table === "plinko") return dropPlinko(mark, stake, rng);
  if (table === "keno") return drawKeno(picks, stake, rng);
  if (table === "baccarat") return dealBaccarat(mark, stake, rng);
  if (table === "hilo") return dealHiLo(mark, stake, rng);
  return null;
}

/** The payout read back from the house is the one that counts. */
export function applyChainPayout(show: Show, payout: number): Show {
  const tone: Tone = payout > show.stake ? "gain" : payout === show.stake ? "push" : "loss";
  return { ...show, payout, tone };
}

/* ------------------------------------------------------------------ */
/* Sessions: packed hands from sessionOf                             */
/* Packed hand: count in bits 0..3, card i in 6 bits at 4 + 6*i.       */
/* Card 0..51: rank = card % 13 (0 = ace), suit = card / 13.            */
/* ------------------------------------------------------------------ */

export function unpackHand(packed: bigint): Card[] {
  const count = Number(packed & 15n);
  const cards: Card[] = [];
  for (let i = 0; i < count; i += 1) {
    const index = Number((packed >> BigInt(4 + 6 * i)) & 63n);
    if (index < 52) cards.push(cardFromIndex(index));
  }
  return cards;
}

export function packHand(cards: Card[]): bigint {
  let packed = BigInt(cards.length);
  cards.forEach((card, i) => {
    const index = SUITS.indexOf(card.suit) * 13 + RANKS.indexOf(card.rank);
    packed |= BigInt(index) << BigInt(4 + 6 * i);
  });
  return packed;
}

/** Tiles opened in mines, from the openedMask bitmask. */
export function unpackTiles(mask: bigint): number[] {
  const tiles: number[] = [];
  for (let i = 0; i < 25; i += 1) if ((mask >> BigInt(i)) & 1n) tiles.push(i);
  return tiles;
}

export type SessionCards = {
  cardsA: Card[];
  cardsB: Card[];
  dealer: Card[];
  board: Card[];
  opened: number[];
  safeCount: number;
};

/**
 * Rebuild the final cards of a settled session step from its beta.
 * The session row is deleted at settlement, so the last step's cards
 * only exist as draws from that step's beta over the dealt mask —
 * exactly as the contract drew them (k-th undealt card, counter
 * starting at 0 for the step). `before` is the last sessionOf read
 * before the step; action/arg are what the player sent.
 */
export function applySessionStep(
  game: number,
  before: SessionCards & { dealtMask: bigint; flags: number; mineCount?: number },
  action: number,
  arg: number,
  beta: bigint,
): SessionCards {
  const rng = seededRand(beta);
  let mask = before.dealtMask;
  const drawRemaining = (): Card => {
    let dealt = 0;
    for (let c = 0; c < 52; c += 1) if ((mask >> BigInt(c)) & 1n) dealt += 1;
    let k = rng(52 - dealt);
    for (let c = 0; c < 52; c += 1) {
      if ((mask >> BigInt(c)) & 1n) continue;
      if (k === 0) {
        mask |= 1n << BigInt(c);
        return cardFromIndex(c);
      }
      k -= 1;
    }
    return cardFromIndex(0); // unreachable
  };
  const dealerPlayFrom = (dealer: Card[]): Card[] => {
    const hand = [...dealer];
    while (hand.length < 2 || handTotal(hand).total < 17) hand.push(drawRemaining());
    return hand;
  };
  const out: SessionCards = {
    cardsA: [...before.cardsA],
    cardsB: [...before.cardsB],
    dealer: [...before.dealer],
    board: [...before.board],
    opened: [...before.opened],
    safeCount: before.safeCount,
  };
  const activeB = (before.flags & 4) !== 0;
  const isSplit = (before.flags & 2) !== 0;

  if (game === 7) {
    // Mines pick: mine iff rand(beta, 0, 25 - safe) < mineCount.
    // The mine count chosen at session start rides in sessionOf's
    // mineCount (stack 21).
    const mineCount = before.mineCount && before.mineCount > 0 ? before.mineCount : 3;
    const draw = rng(25 - before.safeCount);
    if (draw >= mineCount) {
      out.opened = [...out.opened, arg];
      out.safeCount += 1;
    }
    return out;
  }
  if (game === 8 || game === 11) {
    if (action === 0) {
      if (game === 8) {
        out.cardsA = [drawRemaining(), drawRemaining()];
        out.dealer = [drawRemaining()];
        if (handTotal(out.cardsA).total === 21) out.dealer = dealerPlayFrom(out.dealer);
      } else {
        out.cardsA = [drawRemaining(), drawRemaining()];
        out.cardsB = [drawRemaining(), drawRemaining()];
        out.dealer = [drawRemaining()];
        if (handTotal(out.cardsA).total === 21 && handTotal(out.cardsB).total === 21) {
          out.dealer = dealerPlayFrom(out.dealer);
        }
      }
      return out;
    }
    if (action === 1) {
      const hand = activeB ? out.cardsB : out.cardsA;
      hand.push(drawRemaining());
      const total = handTotal(hand).total;
      const advances = game === 8 ? total >= 21 && isSplit && !activeB : total >= 21 && !activeB && handTotal(out.cardsB).total !== 21;
      const bustsOut = game === 8 && total > 21 && !isSplit;
      if (!advances && !bustsOut && total >= 21) out.dealer = dealerPlayFrom(out.dealer);
      return out;
    }
    if (action === 2) {
      // Stand: advance steps change nothing; final stand deals the dealer.
      const advances = !activeB && (game === 11 ? handTotal(out.cardsB).total !== 21 : isSplit);
      if (!advances) out.dealer = dealerPlayFrom(out.dealer);
      return out;
    }
    if (action === 3) {
      out.cardsA.push(drawRemaining());
      if (handTotal(out.cardsA).total <= 21) out.dealer = dealerPlayFrom(out.dealer);
      return out;
    }
    if (action === 4) {
      const [first, second] = out.cardsA;
      out.cardsA = [first, drawRemaining()];
      out.cardsB = [second, drawRemaining()];
      if (first.rank === "A") out.dealer = dealerPlayFrom(out.dealer);
      return out;
    }
    return out;
  }
  if (game === 9) {
    if (action === 0) {
      out.cardsA = [drawRemaining(), drawRemaining()];
      out.board = [drawRemaining(), drawRemaining(), drawRemaining()];
    } else if (action === 8) {
      out.board = [...out.board, drawRemaining(), drawRemaining()];
      out.dealer = [drawRemaining(), drawRemaining()];
    }
    return out;
  }
  if (game === 6) {
    // Hi-Lo streak (StartSession game 6; Play game 6 is the blind
    // call). On-chain cardsA holds only the current card — the deal
    // card, then each Higher (10) / Lower (11) draw replaces it. For
    // the settled display the drawn card is appended after the card
    // it was called against. Cashout (6) draws nothing.
    if (action === 0) out.cardsA = [drawRemaining()];
    else if (action === 10 || action === 11) out.cardsA = [...out.cardsA, drawRemaining()];
    return out;
  }
  if (game === 10) {
    if (action === 0) {
      out.cardsA = [drawRemaining(), drawRemaining()];
    } else if (action === 8 || action === 9) {
      if (out.board.length === 0) out.board = [drawRemaining(), drawRemaining(), drawRemaining()];
      else if (out.board.length === 3) out.board = [...out.board, drawRemaining()];
      else {
        out.board = [...out.board, drawRemaining()];
        out.dealer = [drawRemaining(), drawRemaining()];
      }
    }
    return out;
  }
  return out;
}
