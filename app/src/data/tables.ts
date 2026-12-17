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
    line: "Pick 1 to 10 from 40. A full card pays 80×.",
    min: "1",
    max: "10,000",
    rules: [
      "Pick 1 to 10 numbers from 40.",
      "The draw is 10.",
      "A full card pays 80×.",
      "The cap is 10,000 RISER.",
    ],
  },
  {
    id: "baccarat",
    name: "Baccarat",
    mark: "B",
    line: "Player and banker 2×. A tie pays 9×.",
    min: "1",
    max: "500,000",
    rules: [
      "Player and banker pay 2×.",
      "A tie pays 9× and returns a player or banker wager.",
      "Standard third-card rules.",
    ],
  },
  {
    id: "hilo",
    name: "Hi-Lo",
    mark: "H",
    line: "A hit multiplies by 1.9, capped at 20×.",
    min: "1",
    max: "500,000",
    rules: [
      "Call the next rank higher or lower.",
      "A match stays.",
      "A hit multiplies by 1.9, capped at 20×.",
      "Cash out, or lose the wager on a miss.",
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
      "25 tiles, 3 mines.",
      "Each safe reveal raises the cash-out.",
      "A mine keeps the wager.",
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
      "Dealer stands on 17.",
      "A natural pays 3 to 2.",
      "Double a hard 9, 10, or 11.",
      "Split a pair. Split aces take one card and stand.",
      "The dealer hole card is drawn only when the player stands, doubles, or busts.",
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
      "Ante, then two cards and a flop.",
      "Call for exactly twice the ante, or fold.",
      "The house must have at least a pair of fours.",
      "A royal pays 100 to 1 on the ante.",
      "Ante cap is 5,000 RISER.",
    ],
  },
  {
    id: "heads-up",
    name: "Heads-up Hold'em",
    mark: "U",
    line: "Matched stacks. The winner pays a 2% rake.",
    min: "20",
    max: "50,000",
    rules: [
      "Two players. Matched stacks from 20 to 50,000 RISER.",
      "The host is the small blind.",
      "Blinds are 1/20 and 1/10 of the buy-in.",
      "The winner pays a 2% rake.",
    ],
  },
  {
    id: "two-seat",
    name: "Two-seat Blackjack",
    mark: "2",
    line: "Both seats post the same wager.",
    min: "1",
    max: "500,000",
    rules: [
      "Both seats post the same wager.",
      "Same rules as blackjack.",
      "A seat can leave only while the other chair is empty.",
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
