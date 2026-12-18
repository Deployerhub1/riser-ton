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
 * Hash-chain fairness (contract v3). The house commits to a chain of
 * secrets up front; each round the keeper reveals the next secret and
 * the player's own seed mixes in. A round the house does not reveal
 * within this window can be settled by anyone for the maximum payout.
 */
export const REVEAL_TIMEOUT_SECONDS = 600;

/** Attached to every Play. The unused part is returned to the player. */
export const PLAY_ATTACH = "0.005";

export const TONCENTER_ENDPOINT =
  NETWORK === "testnet"
    ? "https://testnet.toncenter.com/api/v2/jsonRPC"
    : "https://toncenter.com/api/v2/jsonRPC";

export const EXPLORER =
  NETWORK === "testnet" ? "https://testnet.tonviewer.com" : "https://tonviewer.com";

export const RISER_DECIMALS = 9;

/** House message opcodes. These values are shared with the house contract. */
export const OPCODES = {
  SetToken: 0x52495301,
  SetHouseJettonWallet: 0x52495302,
  SetDeadWallet: 0x52495303,
  Withdraw: 0x52495304,
  Play: 0x52495305,
  OwnerWithdrawBank: 0x52495307,
  OwnerWithdrawTon: 0x52495308,
  /** Commit a fresh fairness chain. Owner or keeper. */
  CommitChain: 0x52495309,
  /** Settle a round the house did not reveal in time, at max payout. Anyone. */
  TimeoutSettle: 0x5249530b,
  /** Set the keeper wallet that reveals each round. Owner only. */
  SetKeeper: 0x5249530c,
  /** Forward payload tag inside a jetton transfer that deposits into the vault. */
  Deposit: 0x52495344,
  /** Forward payload tag inside a jetton transfer that funds the house bank. */
  FundBank: 0x52495346,
  /** Standard jetton transfer opcode. */
  JettonTransfer: 0x0f8a7ea5,
} as const;

/** Game ids sent in the Play message. Only these seven tables settle on TON. */
export const GAME_IDS: Partial<Record<TableId, number>> = {
  dice: 0,
  roulette: 1,
  slots: 2,
  plinko: 3,
  keno: 4,
  baccarat: 5,
  hilo: 6,
};

export const ON_CHAIN_TABLES: TableId[] = [
  "dice",
  "roulette",
  "slots",
  "plinko",
  "keno",
  "baccarat",
  "hilo",
];

export function isOnChainTable(id: TableId) {
  return ON_CHAIN_TABLES.includes(id);
}

/**
 * Choice encoding sent in the Play message:
 * - Dice: under 0, over 1, seven 2, exact sum s (2 to 12) is 1 + s, so 3 to 13.
 * - Roulette: straight number n is n (0 to 36), red 37, black 38, even 39,
 *   odd 40, first dozen 41, second dozen 42, third dozen 43.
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

/** Raw form, used as the stable key for locks kept on this device. */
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
  return `${EXPLORER}/${address}`;
}
