export type TableId =
  | "roulette"
  | "dice"
  | "slots"
  | "plinko"
  | "keno"
  | "baccarat"
  | "hilo"
  | "mines"
  | "blackjack"
  | "holdem"
  | "heads-up"
  | "two-seat";

export type TableDef = {
  id: TableId;
  name: string;
  mark: string;
  line: string;
  min: string;
  max: string;
  rules: string[];
};

/**
 * Payout economics — the ONE place the app states multipliers.
 * These must match the house contract exactly (contract/wrappers/opcodes.ts
 * + contract/README.md). If the contract paytables change, change them here
 * and in src/lib/play.ts (which reads these constants), nowhere else.
 *
 * Keno: a full card pays by pick count (index 0 = 1 pick). No payout cap;
 * the bank must cover the full reserve or the round is refused.
 */
export const KENO_MULTS = [
  3.8, 16, 78, 400, 2454, 17180, 146000, 1606000, 25700000, 796800000,
] as const;
/** Baccarat: Player 2x, Banker 1.95x (5% commission on the win), Tie 9x. */
export const BACCARAT_MULTS = { Player: 2, Banker: 1.95, Tie: 9 } as const;
/** Mines cash-out = fair odds x 0.97 (a 3% house edge), rounded to 2dp. */
export const MINES_EDGE = 0.97;
export const MINES_MAX_MULT = 2231; // all 22 safe tiles: 2300 x 0.97

export const tables: TableDef[] = [
  {
    id: "roulette",
    name: "Roulette",
    mark: "R",
    line: "Straight 36×. Outside 2×. A dozen 3×.",
    min: "1",
    max: "500,000",
    rules: [
      "The wheel is 0 to 36.",
      "A straight number pays 36×.",
      "Red, black, even, and odd pay 2×.",
      "A dozen pays 3×.",
      "Zero loses every outside bet.",
    ],
  },
  {
    id: "dice",
    name: "Dice",
    mark: "D",
    line: "Under or over 7 pays 2.30×. Seven pays 5.76×.",
    min: "1",
    max: "500,000",
    rules: [
      "Two dice.",
      "Under 7 and over 7 pay 2.30×.",
      "Exact 7 pays 5.76×.",
      "An exact sum pays 36× at 96%, divided by the number of ways to make that sum.",
    ],
  },
  {
    id: "slots",
    name: "Slots",
    mark: "S",
    line: "Three 7s pay 25×. A pair pays 1.5×.",
    min: "1",
    max: "500,000",
    rules: [
      "Three reels.",
      "Three 7s pay 25×.",
      "Three BARs pay 10×.",
      "GEM or BELL triples pay 5×.",
      "Any other triple pays 2×.",
      "Any pair pays 1.5×.",
    ],
  },
  {
    id: "plinko",
    name: "Plinko",
    mark: "P",
    line: "Eight even steps. Edge buckets pay the most.",
    min: "1",
    max: "500,000",
    rules: [
      "Eight even left or right steps.",
      "Low, medium, and high boards.",
      "Edge buckets pay the most.",
    ],
  },
  {
    id: "keno",
    name: "Keno",
    mark: "K",
    line: "Pick 1 to 10 from 40. A full card pays by pick count.",
    min: "1",
    max: "10,000",
    rules: [
      "Pick 1 to 10 numbers from 40. The draw is 10.",
      "Only a full card pays — every pick must be drawn.",
      "Full card pays 3.8× for 1 pick, 16× for 2, 78× for 3, 400× for 4, 2,454× for 5, and more for bigger picks.",
      "Stake cap is 10,000 RISER. Big picks need a bank big enough to cover the full payout.",
    ],
  },
  {
    id: "baccarat",
    name: "Baccarat",
    mark: "B",
    line: "Player 2×. Banker 1.95×. A tie pays 9×.",
    min: "1",
    max: "500,000",
    rules: [
      "Player pays 2×. Banker pays 1.95× — a 5% commission on a banker win.",
      "A tie pays 9×, and a player or banker wager comes back on a tie.",
      "Standard third-card rules, one fresh deck each round.",
    ],
  },
  {
    id: "hilo",
    name: "Hi-Lo",
    mark: "H",
    line: "One blind call. A hit pays 1.9×.",
    min: "1",
    max: "500,000",
    rules: [
      "Call higher or lower before either card is shown — one blind call.",
      "Two different cards are dealt. If the second rank is the way you called, a hit pays 1.9×.",
      "The same rank is a push and your stake comes back. The other way loses.",
    ],
  },
  {
    id: "mines",
    name: "Mines",
    mark: "M",
    line: "25 tiles. 3 mines. Cash out on a safe path.",
    min: "1",
    max: "500,000",
    rules: [
      "25 tiles, 3 mines hidden among them.",
      "Pick tiles one at a time. Each safe tile raises the cash-out; the multiplier is the fair odds with a 3% house edge.",
      "Cash out after any safe tile, or keep going. A mine keeps the wager.",
      "Clearing all 22 safe tiles pays 2,231× and cashes out by itself.",
      "On TON, every pick is its own wallet confirmation (0.005 GRAM, unused part returned).",
    ],
  },
  {
    id: "blackjack",
    name: "Blackjack",
    mark: "J",
    line: "A natural pays 3 to 2. Dealer stands on 17.",
    min: "1",
    max: "500,000",
    rules: [
      "Dealer stands on all 17s. A natural pays 3 to 2 (2.5× back).",
      "Double a hard 9, 10, or 11 for one more card, with a second stake from your vault.",
      "Split a pair of the same rank, with a second stake. Split aces take one card each and stand; a two-card 21 after a split still pays as a natural.",
      "The dealer hole card is drawn only when you stand, double, or bust — it is not hiding in the deal.",
      "On TON, every hit, double and split is its own wallet confirmation (0.005 GRAM, unused part returned).",
    ],
  },
  {
    id: "holdem",
    name: "Casino Hold'em",
    mark: "C",
    line: "Call is twice the ante. A royal pays 100 to 1.",
    min: "1",
    max: "5,000",
    rules: [
      "Ante 1 to 5,000 RISER, then your two cards and the flop are dealt.",
      "Fold and lose the ante, or call for exactly twice the ante to see the turn, river and the dealer's cards.",
      "The dealer needs at least a pair of fours to qualify. If the dealer does not qualify, the ante pays and the call comes back — 4× the ante in total.",
      "Qualify and win: 6× the ante in total. A tie returns 3×. A royal flush pays 105× the ante in total.",
      "On TON, the ante and the call are each a wallet confirmation (0.005 GRAM, unused part returned).",
    ],
  },
  {
    id: "heads-up",
    name: "Heads-up Hold'em",
    mark: "U",
    line: "You against the house seat. Winner pays a 2% rake.",
    min: "20",
    max: "50,000",
    rules: [
      "You are the host, playing one hand against the house seat — not against another player. Stake 20 to 50,000 RISER.",
      "Your two cards are dealt first. Call or check to see the flop, then the turn, then the river and the seat's cards. Fold at any street and lose the stake.",
      "Best five of seven wins. A win pays 1.96× (the pot less a 2% rake); a tie returns your stake.",
      "On TON, every street is its own wallet confirmation (0.005 GRAM, unused part returned).",
    ],
  },
  {
    id: "two-seat",
    name: "Two-seat Blackjack",
    mark: "2",
    line: "You play both seats against the dealer.",
    min: "1",
    max: "500,000",
    rules: [
      "You fund both seats — twice the stake leaves your vault — and play seat A, then seat B, against the one dealer.",
      "Hit or stand on each seat. No double and no split at this table.",
      "Each seat is settled against the dealer at the stake; a natural pays 3 to 2.",
      "On TON, every hit is its own wallet confirmation (0.005 GRAM, unused part returned).",
    ],
  },
];

export function tableById(id: string) {
  return tables.find((t) => t.id === id) ?? null;
}

export const WAYS = [0, 0, 1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1];

export function statedExactSum(sum: number) {
  const ways = WAYS[sum] ?? 0;
  if (!ways) return null;
  return (36 * 0.96) / ways;
}
