import { Address } from "@ton/core";
import type { TableId } from "@/data/tables";

/**
 * Covenant Floor on TON.
 * TON mainnet is the default. Set VITE_TON_NETWORK=testnet for testnet.
 * VITE_HOUSE_ADDRESS may be empty until the house contract is deployed.
 */
export const NETWORK: "mainnet" | "testnet" =
  import.meta.env.VITE_TON_NETWORK === "testnet" ? "testnet" : "mainnet";

export const HOUSE_ADDRESS: string = (import.meta.env.VITE_HOUSE_ADDRESS ?? "").trim();

/**
 * The dev/owner wallet. When set (VITE_OWNER_ADDRESS), House and Deploy
 * are visible only to this wallet — before deploy as well as after.
 * Unset = fresh install: deploy stays findable until the house is live.
 */
export const OWNER_ADDRESS: string = (import.meta.env.VITE_OWNER_ADDRESS ?? "").trim();

/**
 * Optional pin for the real RISER jetton master (mainnet launch:
 * set this). When set, deposits/funding and SetToken refuse any other
 * token address, so even a house read that names a different token
 * cannot route a jetton transfer through a look-alike. Unset on
 * testnet, where the rehearsal token is created per owner wallet.
 */
export const RISER_TOKEN_ADDRESS: string = (
  import.meta.env.VITE_RISER_TOKEN_ADDRESS ?? ""
).trim();

/**
 * The keeper bot wallet that reveals each round. Shown on the House desk
 * with funding/SetKeeper steps while no fairness chain is committed.
 * Override with VITE_KEEPER_ADDRESS when the bot wallet changes.
 */
export const KEEPER_BOT_ADDRESS: string = (
  import.meta.env.VITE_KEEPER_ADDRESS ??
  (NETWORK === "testnet" ? "0QD7jsaTSmAB-V2u-ZbWSxdcqwUVRi6tvRdAi2ZsZF8lrGK3" : "")
).trim();

/**
 * Hash-chain fairness (contract v5). The house commits to a chain of
 * secrets up front; each round the keeper reveals the next secret and
 * the player's own seed mixes in. A round the house does not reveal
 * within this window can be settled by anyone for the maximum payout.
 */
export const REVEAL_TIMEOUT_SECONDS = 600;

/** Attached to every Play. The unused part is returned to the player. */
export const PLAY_ATTACH = "0.005";
/** Attached to StartSession / SessionAction / CloseLottery. Unused part returned. */
export const SESSION_ATTACH = "0.005";
/** Player-action deadline in a session; after it anyone may close it as abandoned. */
export const PLAYER_TTL_SECONDS = 3600;

export const TONCENTER_ENDPOINT =
  NETWORK === "testnet"
    ? "https://testnet.toncenter.com/api/v2/jsonRPC"
    : "https://toncenter.com/api/v2/jsonRPC";

export const EXPLORER =
  NETWORK === "testnet" ? "https://testnet.tonviewer.com" : "https://tonviewer.com";

export const RISER_DECIMALS = 9;

/** House message opcodes (contract v5). Shared exactly with the house contract. */
export const OPCODES = {
  SetToken: 0x52495301,
  SetHouseJettonWallet: 0x52495302,
  SetDeadWallet: 0x52495303,
  Withdraw: 0x52495304,
  Play: 0x52495305,
  OwnerWithdrawBank: 0x52495307,
  OwnerWithdrawTon: 0x52495308,
  /** Commit a fresh fairness chain. OWNER only — keeper prepares, owner commits. */
  CommitChain: 0x52495309,
  /** Settle a round/step the house did not reveal in time, at max payout. Anyone. */
  TimeoutSettle: 0x5249530b,
  /** Set the keeper wallet that reveals each round. Owner only. */
  SetKeeper: 0x5249530c,
  FlushDead: 0x5249530d,
  // Interactive sessions: {game:uint8, stake:coins, playerSeed:uint256, arg:uint16}
  // arg carries the mines count for a mines session (3/5/10/15/20/24), else 0.
  StartSession: 0x5249530e,
  // {action:uint8, arg:uint16, playerSeed:uint256} — fresh seed every action
  SessionAction: 0x5249530f,
  // {player:address} — anyone, after the 1-hour player deadline
  CloseAbandoned: 0x52495310,
  // Locks / pilgrimage / staking (amounts come out of the vault)
  Lock: 0x52495311, //            {amount:coins, days:uint16} days 7/30/90
  Pilgrimage: 0x52495312, //      {amount:coins, days:uint16} at least 1,000,000 RISER
  Unlock: 0x52495313, //          {lockId:uint64} after maturity only
  ClaimStakerRewards: 0x52495314, // {} claimable rewards -> vault
  DistributeStakerPot: 0x52495315, // {} anyone; fold undistributed share in
  // Chapel
  Tithe: 0x52495316, //           {paidScrolls:uint64} at least 5, 0.01 RISER each
  SetPaused: 0x52495319, // {paused:bool} owner only; blocks new entries
  OwnerWithdrawBuyback: 0x5249531a, // {amount:coins} owner; buyback pot -> owner
  CleanupLottery: 0x5249531b, // {fromId:uint64, count:uint16} delete old-round entries
  LotteryEnter: 0x52495317, //    {scrolls:uint64, mode:uint8} 0 pay 1 burn 2 faith 3 tithe
  CloseLottery: 0x52495318, //    {} owner or keeper; queues the draw reveal
  /** Forward payload tag inside a jetton transfer that deposits into the vault. */
  Deposit: 0x52495344,
  /** Forward payload tag inside a jetton transfer that funds the house bank. */
  FundBank: 0x52495346,
  /** Forward payload tag: tithe paid straight from the wallet. */
  TitheTag: 0x52495354,
  /** Standard jetton transfer opcode. */
  JettonTransfer: 0x0f8a7ea5,
} as const;

/** SessionAction codes (0 is the internal deal step, never sent by players). */
export const ACTION = {
  Deal: 0,
  Hit: 1,
  Stand: 2,
  Double: 3,
  Split: 4,
  Pick: 5, // mines, arg = tile 0..24
  Cashout: 6, // mines (at least 1 safe pick) or hi-lo streak (at least 1 hit)
  Fold: 7,
  Call: 8,
  Check: 9,
  Higher: 10, // hi-lo streak: next card higher than the last
  Lower: 11, // hi-lo streak: next card lower than the last
} as const;

/**
 * Game ids: 0-6 are single-shot Play rounds, 6-11 interactive sessions.
 * Hi-Lo is game 6 both ways: Play is the one blind call, StartSession
 * is the streak (contract v5 — there is no game 12).
 */
export const GAME_IDS: Record<TableId, number> = {
  dice: 0,
  roulette: 1,
  slots: 2,
  plinko: 3,
  keno: 4,
  baccarat: 5,
  hilo: 6,
  mines: 7,
  blackjack: 8,
  holdem: 9,
  "heads-up": 10,
  "two-seat": 11,
};

/** Hi-Lo streak session game id — the same game 6 as the blind call. */
export const HILO_STREAK_GAME = 6;

/** Session game id for a table started as an interactive session. */
export function sessionGameId(table: TableId): number {
  return GAME_IDS[table];
}

export const SESSION_TABLES: TableId[] = ["mines", "blackjack", "holdem", "heads-up", "two-seat", "hilo"];
export const SINGLE_TABLES: TableId[] = ["dice", "roulette", "slots", "plinko", "keno", "baccarat", "hilo"];
/** Every table settles on TON once the house, token and chain are ready. */
export const ON_CHAIN_TABLES: TableId[] = [...new Set([...SINGLE_TABLES, ...SESSION_TABLES])];

export function isOnChainTable(id: TableId) {
  return ON_CHAIN_TABLES.includes(id);
}
export function isSessionTable(id: TableId) {
  return SESSION_TABLES.includes(id);
}
/** Table for a contract game id, or null. */
export function tableForGame(game: number): TableId | null {
  const hit = (Object.entries(GAME_IDS) as [TableId, number][]).find(([, id]) => id === game);
  return hit ? hit[0] : null;
}

/**
 * Choice encoding sent in the Play message:
 * - Dice: under 0, over 1, seven 2, exact sum s (2 to 12) is 1 + s, so 3 to 13.
 * - Roulette: straight number n is n (0 to 36), red 37, black 38, even 39,
 *   odd 40, first dozen 41, second dozen 42, third dozen 43, first column
 *   44, second column 45, third column 46.
 * - Slots: 0.
 * - Plinko: low 0, medium 1, high 2.
 * - Keno: the number of picks (1 to 10). The picks themselves travel in the
 *   picks mask, where bit n is set for each picked number n from 1 to 40.
 * - Baccarat: Player 0, Banker 1, Tie 2.
 * - Hi-Lo: Higher 0, Lower 1.
 */
export function encodeChoice(table: TableId, mark: string, picks: number[]): number | null {
  if (table === "dice") {
    if (mark === "under") return 0;
    if (mark === "over") return 1;
    if (mark === "seven") return 2;
    if (mark.startsWith("sum ")) {
      const sum = Number(mark.slice(4));
      if (Number.isInteger(sum) && sum >= 2 && sum <= 12) return 1 + sum;
    }
    return null;
  }
  if (table === "roulette") {
    if (mark.startsWith("straight ")) {
      const n = Number(mark.slice(9));
      return Number.isInteger(n) && n >= 0 && n <= 36 ? n : null;
    }
    if (mark === "red") return 37;
    if (mark === "black") return 38;
    if (mark === "even") return 39;
    if (mark === "odd") return 40;
    if (mark === "1st dozen") return 41;
    if (mark === "2nd dozen") return 42;
    if (mark === "3rd dozen") return 43;
    if (mark === "1st column") return 44;
    if (mark === "2nd column") return 45;
    if (mark === "3rd column") return 46;
    return null;
  }
  if (table === "slots") return 0;
  if (table === "plinko") {
    if (mark === "low") return 0;
    if (mark === "medium") return 1;
    if (mark === "high") return 2;
    return null;
  }
  if (table === "keno") {
    return picks.length >= 1 && picks.length <= 10 ? picks.length : null;
  }
  if (table === "baccarat") {
    if (mark === "Player") return 0;
    if (mark === "Banker") return 1;
    if (mark === "Tie") return 2;
    return null;
  }
  if (table === "hilo") {
    if (mark === "Higher") return 0;
    if (mark === "Lower") return 1;
    return null;
  }
  return null;
}

/** Keno picks mask: bit n is set for each picked number n from 1 to 40. */
export function picksMask(picks: number[]): bigint {
  let mask = 0n;
  for (const n of picks) {
    if (Number.isInteger(n) && n >= 1 && n <= 40) mask |= 1n << BigInt(n);
  }
  return mask;
}

export function parseAddress(value: string | null | undefined): Address | null {
  if (!value) return null;
  try {
    return Address.parse(value.trim());
  } catch {
    return null;
  }
}

/** Friendly form for display. Testnet addresses use the testnet flag. */
export function friendlyAddress(value: string | Address | null | undefined): string | null {
  if (!value) return null;
  const address = typeof value === "string" ? parseAddress(value) : value;
  if (!address) return null;
  return address.toString({ testOnly: NETWORK === "testnet" });
}

/** Raw form, for comparing addresses across friendly/raw spellings. */
export function rawAddress(value: string | Address | null | undefined): string | null {
  if (!value) return null;
  const address = typeof value === "string" ? parseAddress(value) : value;
  return address ? address.toRawString().toLowerCase() : null;
}

export function sameAddress(a: string | null | undefined, b: string | null | undefined) {
  const left = rawAddress(a);
  const right = rawAddress(b);
  return Boolean(left && right && left === right);
}

export function explorerAddressUrl(address: string) {
  // Address strings can come from a network reader; never let one
  // break out of the explorer path segment.
  return `${EXPLORER}/${encodeURIComponent(address)}`;
}
