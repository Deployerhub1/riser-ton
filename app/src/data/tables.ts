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
  /** Honest long-run return line, shown with the stated rules. */
  rtp: string;
  rules: string[];
};

/**
 * Payout economics (v5) — the ONE place the app states multipliers.
 * These must match the house contract exactly (RTP-v5-spec.md is the
 * source of truth). If the contract paytables change, change them here
 * and in src/lib/play.ts (which reads these constants), nowhere else.
 *
 * Every multiplier is gross: it includes your stake coming back.
 * Every table returns about 95% over the long run — roughly a 5%
 * house edge. That is an average over very many rounds, not a
 * promise for any one round.
 */

/** Dice: under/over 7 pays 2.28×, exact 7 pays 5.70×, an exact sum pays 34.2× divided by its ways. */
export const DICE_MULTS = { underOver: 2.28, seven: 5.7, exactScale: 34.2 } as const;

/** Roulette: straight 35×, red/black/even/odd 1.95×, dozen or column 2.93×. Zero loses outside bets. */
export const ROULETTE_MULTS = { straight: 35, evenMoney: 1.95, dozenColumn: 2.93 } as const;

/**
 * Slots: each reel is a 20-stop strip — STAR×5, CHY×4, BELL×4, GEM×3,
 * BAR×2, 7×2 — drawn as one number from 0 to 19 per reel. Stops 0–4 are
 * STAR, 5–8 CHY, 9–12 BELL, 13–15 GEM, 16–17 BAR, 18–19 the 7.
 * Triples pay STAR 4×, CHY 6×, BELL 8×, GEM 10×, BAR 15×, 7 60×.
 * Any exact pair pays 1.5×.
 */
export const SLOT_STRIP = [
  "STAR", "STAR", "STAR", "STAR", "STAR",
  "CHY", "CHY", "CHY", "CHY",
  "BELL", "BELL", "BELL", "BELL",
  "GEM", "GEM", "GEM",
  "BAR", "BAR",
  "7", "7",
] as const;
export const SLOT_TRIPLES: Record<string, number> = {
  STAR: 4,
  CHY: 6,
  BELL: 8,
  GEM: 10,
  BAR: 15,
  "7": 60,
};
export const SLOT_PAIR_MULT = 1.5;

/** Plinko buckets, left to right, for the three boards. */
export const PLINKO_MULTS: Record<"low" | "medium" | "high", number[]> = {
  low: [5.37, 2.02, 1.06, 0.96, 0.48, 0.96, 1.06, 2.02, 5.37],
  medium: [20.17, 3.36, 1.68, 0.34, 0.25, 0.34, 1.68, 3.36, 20.17],
  high: [27.81, 3.84, 1.44, 0.29, 0.19, 0.29, 1.44, 3.84, 27.81],
};

/**
 * Keno partial-hit paytable: for each pick count (1–10), the tiers that
 * pay, as [hits needed, gross multiplier]. Hits below the lowest tier
 * pay nothing. No tier pays more than 10,000×.
 */
export const KENO_PAYTABLE: Record<number, ReadonlyArray<readonly [number, number]>> = {
  1: [[1, 3.8]],
  2: [[1, 0.3], [2, 14.5]],
  3: [[2, 2.15], [3, 54]],
  4: [[2, 1.3], [3, 7.85], [4, 157]],
  5: [[3, 4.85], [4, 43.5], [5, 388]],
  6: [[3, 2.15], [4, 8.6], [5, 215], [6, 862]],
  7: [[3, 1.65], [4, 5.5], [5, 44], [6, 385], [7, 2750]],
  8: [[4, 4.95], [5, 24.8], [6, 149], [7, 1487], [8, 4958]],
  9: [[5, 20], [6, 100], [7, 599], [8, 3992], [9, 10000]],
  10: [[5, 10.1], [6, 50.5], [7, 253], [8, 1263], [9, 10000], [10, 10000]],
};

/** Gross multiplier for a keno round: picks made, hits landed. 0 = pays nothing. */
export function kenoMult(picks: number, hits: number): number {
  const tiers = KENO_PAYTABLE[picks];
  if (!tiers) return 0;
  let mult = 0;
  for (const [need, pay] of tiers) if (hits >= need) mult = pay;
  return mult;
}

/** Biggest keno multiplier for a pick count — what the bank must cover. */
export function kenoMaxMult(picks: number): number {
  const tiers = KENO_PAYTABLE[picks];
  return tiers ? tiers[tiers.length - 1][1] : 0;
}

/** Baccarat: Player 1.91×, Banker 1.86×, Tie 10.10×. Player/Banker push on a tie. */
export const BACCARAT_MULTS = { Player: 1.91, Banker: 1.86, Tie: 10.1 } as const;

/**
 * Hi-Lo: the one blind call pays 1.90× on a hit, same rank pushes.
 * The streak game starts at 0.95× and grows by the fair odds of each
 * call; cash out after any hit, and it cashes out by itself at 20×.
 */
export const HILO_SINGLE_MULT = 1.9;
export const HILO_STREAK_START = 0.95;
export const HILO_STREAK_CAP = 20;

/** Mines: choose 3, 5, 10, 15, 20 or 24 mines. Cash-out = fair odds × 0.95, capped at 1,000×. */
export const MINE_COUNTS = [3, 5, 10, 15, 20, 24] as const;
export const MINES_EDGE = 0.95;
export const MINES_MAX_MULT = 1000;

/** Blackjack: a win returns 1.88× the wager, a natural 2.50× (3 to 2), a push returns the wager. */
export const BLACKJACK_MULTS = { win: 1.88, natural: 2.5 } as const;
/** Two-seat blackjack: a win returns 1.93× that seat's wager, a natural 2.50×. */
export const TWO_SEAT_MULTS = { win: 1.93, natural: 2.5 } as const;

/**
 * Casino Hold'em, in multiples of the ante: dealer does not qualify
 * 3.96× back, qualify and you win 5.96×, a tie 3×, a royal 105×.
 */
export const HOLDEM_MULTS = { noQualify: 3.96, win: 5.96, push: 3, royal: 105 } as const;

/** Heads-up Hold'em: a win returns 1.90× (a 5% rake on the pot), a tie returns the stake. */
export const HEADS_UP_MULT = 1.9;

const RTP_LINE = "Returns about 95% over the long run — roughly a 5% house edge.";

export const tables: TableDef[] = [
  {
    id: "roulette",
    name: "Roulette",
    mark: "R",
    line: "Straight 35×. Outside 1.95×. A dozen or column 2.93×.",
    min: "1",
    max: "500,000",
    rtp: RTP_LINE,
    rules: [
      "The wheel is 0 to 36.",
      "A straight number returns 35× your stake.",
      "Red, black, even, and odd return 1.95×.",
      "A dozen (1–12, 13–24 or 25–36) or a column returns 2.93×. The columns run down the board: 1, 4, 7 … 34 is the first, 2, 5, 8 … 35 the second, 3, 6, 9 … 36 the third.",
      "Zero loses every outside bet — red, black, even, odd, dozen and column.",
      RTP_LINE,
    ],
  },
  {
    id: "dice",
    name: "Dice",
    mark: "D",
    line: "Under or over 7 returns 2.28×. Seven returns 5.70×.",
    min: "1",
    max: "500,000",
    rtp: RTP_LINE,
    rules: [
      "Two dice.",
      "Under 7 and over 7 return 2.28× your stake.",
      "Exact 7 returns 5.70×.",
      "An exact sum returns 34.2× divided by the number of ways to make that sum — so 2 and 12 return 34.20×, and 6 and 8 return 6.84×.",
      RTP_LINE,
    ],
  },
  {
    id: "slots",
    name: "Slots",
    mark: "S",
    line: "Three 7s return 60×. A pair returns 1.5×.",
    min: "1",
    max: "500,000",
    rtp: RTP_LINE,
    rules: [
      "Three reels. Each reel has 20 stops: STAR appears 5 times, CHY and BELL 4 times each, GEM 3 times, BAR and 7 twice each — so STAR lands most often and the 7 least often.",
      "Three 7s return 60× your stake. Three BARs return 15×, three GEMs 10×, three BELLs 8×, three CHYs 6×, and three STARs 4×.",
      "Any exact pair returns 1.5×.",
      RTP_LINE,
    ],
  },
  {
    id: "plinko",
    name: "Plinko",
    mark: "P",
    line: "Eight even steps. Edge buckets return the most.",
    min: "1",
    max: "500,000",
    rtp: RTP_LINE,
    rules: [
      "Eight even left or right steps, then the ball lands in one of nine buckets.",
      "Low board buckets return 5.37× at the edges down to 0.48× in the middle.",
      "Medium board: 20.17× at the edges down to 0.25× in the middle.",
      "High board: 27.81× at the edges down to 0.19× in the middle.",
      "Buckets under 1× return part of your stake. The board you pick is shown above the buckets before you drop.",
      RTP_LINE,
    ],
  },
  {
    id: "keno",
    name: "Keno",
    mark: "K",
    line: "Pick 1 to 10 from 40. Partial hits pay too, up to 10,000×.",
    min: "1",
    max: "10,000",
    rtp: RTP_LINE,
    rules: [
      "Pick 1 to 10 numbers from 40. The draw is 10 numbers.",
      "You do not need a full card — partial hits pay from the paytable for your pick count, shown on the table before you play.",
      "The biggest return is 10,000× your stake (9 or 10 hits on a 9- or 10-pick). Nothing pays more than that.",
      "Stake cap is 10,000 RISER. Bigger picks can return far more, so the house bank must be able to cover the biggest return before the round can start — with a small bank, keep big-pick stakes small. The table shows what the bank can cover right now.",
      RTP_LINE,
    ],
  },
  {
    id: "baccarat",
    name: "Baccarat",
    mark: "B",
    line: "Player 1.91×. Banker 1.86×. A tie returns 10.10×.",
    min: "1",
    max: "500,000",
    rtp: RTP_LINE,
    rules: [
      "Player returns 1.91× your stake. Banker returns 1.86×.",
      "A tie returns 10.10×, and a player or banker wager comes back in full on a tie.",
      "Standard third-card rules, one fresh deck each round.",
      RTP_LINE,
    ],
  },
  {
    id: "hilo",
    name: "Hi-Lo",
    mark: "H",
    line: "Build a streak and cash out, or take one blind call at 1.9×.",
    min: "1",
    max: "500,000",
    rtp: RTP_LINE,
    rules: [
      "Streak: a first card is shown. Call higher or lower, card by card, from one deck that runs down as you play.",
      "Your cash-out starts at 0.95× and grows by the fair odds of every call you get right — harder calls grow it faster. The same rank is a push: the card is used up and your cash-out stays where it was.",
      "Cash out after any hit to take the multiplier shown. One wrong call loses the stake. At 20× the streak cashes out by itself.",
      "One blind call: neither card is shown before you call. A hit returns 1.9×, the same rank pushes and your stake comes back, the other way loses.",
      RTP_LINE,
    ],
  },
  {
    id: "mines",
    name: "Mines",
    mark: "M",
    line: "25 tiles. Choose 3 to 24 mines. Cash out on a safe path.",
    min: "1",
    max: "500,000",
    rtp: RTP_LINE,
    rules: [
      "25 tiles. Choose how many mines are hidden: 3, 5, 10, 15, 20 or 24. More mines grow the cash-out faster, and end the round sooner.",
      "Pick tiles one at a time. Each safe tile raises the cash-out; the multiplier is the fair odds with a 5% house edge, so cashing out at any point returns about 95% over the long run.",
      "Cash out after any safe tile, or keep going. A mine keeps the wager.",
      "The cash-out is capped at 1,000× your stake and pays out by itself when it gets there.",
      "On TON, every pick is its own wallet confirmation (0.005 GRAM, unused part returned).",
      RTP_LINE,
    ],
  },
  {
    id: "blackjack",
    name: "Blackjack",
    mark: "J",
    line: "A win returns 1.88× the wager. A natural pays 3 to 2.",
    min: "1",
    max: "500,000",
    rtp: RTP_LINE,
    rules: [
      "Dealer stands on all 17s. A natural returns 2.5× your stake (3 to 2).",
      "Any other win returns 1.88× the wager — so a doubled win returns 3.76× your first stake. A push returns the full wager.",
      "Double a hard 9, 10, or 11 for one more card, with a second stake from your vault.",
      "Split a pair of the same rank, with a second stake. Split aces take one card each and stand; a two-card 21 after a split still pays as a natural.",
      "The dealer hole card is drawn only when you stand, double, or bust — it is not hiding in the deal.",
      "On TON, every hit, double and split is its own wallet confirmation (0.005 GRAM, unused part returned).",
      RTP_LINE,
    ],
  },
  {
    id: "holdem",
    name: "Casino Hold'em",
    mark: "C",
    line: "Call is twice the ante. A royal returns 105× the ante.",
    min: "1",
    max: "5,000",
    rtp: "Returns about 95% of everything wagered — ante and call together — over the long run.",
    rules: [
      "Ante 1 to 5,000 RISER, then your two cards and the flop are dealt.",
      "Fold and lose the ante, or call for exactly twice the ante to see the turn, river and the dealer's cards.",
      "The dealer needs at least a pair of fours to qualify. If the dealer does not qualify, the ante returns 1.96× and the call comes back — 3.96× the ante in total.",
      "Qualify and win: 5.96× the ante in total. A tie returns 3×. A royal flush returns 105× the ante in total.",
      "On TON, the ante and the call are each a wallet confirmation (0.005 GRAM, unused part returned).",
      "Returns about 95% of everything wagered — ante and call together — over the long run.",
    ],
  },
  {
    id: "heads-up",
    name: "Heads-up Hold'em",
    mark: "U",
    line: "You against the house seat. A win returns 1.90×.",
    min: "20",
    max: "50,000",
    rtp: RTP_LINE,
    rules: [
      "You are the host, playing one hand against the house seat — not against another player. Stake 20 to 50,000 RISER.",
      "Your two cards are dealt first. Call or check to see the flop, then the turn, then the river and the seat's cards. Fold at any street and lose the stake.",
      "Best five of seven wins. A win returns 1.90× your stake (the pot less a 5% rake); a tie returns your stake.",
      "On TON, every street is its own wallet confirmation (0.005 GRAM, unused part returned).",
      RTP_LINE,
    ],
  },
  {
    id: "two-seat",
    name: "Two-seat Blackjack",
    mark: "2",
    line: "You play both seats against the dealer. A win returns 1.93×.",
    min: "1",
    max: "500,000",
    rtp: RTP_LINE,
    rules: [
      "You fund both seats — twice the stake leaves your vault — and play seat A, then seat B, against the one dealer.",
      "Hit or stand on each seat. No double and no split at this table.",
      "Each seat is settled against the dealer at the stake: a win returns 1.93× that seat's stake, a natural returns 2.5× (3 to 2), and a push returns the stake.",
      "On TON, every hit is its own wallet confirmation (0.005 GRAM, unused part returned).",
      RTP_LINE,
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
  return DICE_MULTS.exactScale / ways;
}
