import { create } from "zustand";
import { Address, beginCell, Dictionary, type Cell } from "@ton/core";
import { readAccount, runGetter, runGetterVerified, stackAddresses, stackInts, type GetterOptions, type StackValue } from "@/lib/reads";
import type { useTonConnectUI } from "@tonconnect/ui-react";
import {
  ACTION,
  encodeChoice,
  friendlyAddress,
  GAME_IDS,
  HOUSE_ADDRESS,
  isSessionTable,
  sessionGameId,
  NETWORK,
  OPCODES,
  OWNER_ADDRESS,
  RISER_TOKEN_ADDRESS,
  PLAY_ATTACH,
  REVEAL_TIMEOUT_SECONDS,
  SESSION_ATTACH,
  sameAddress,
  parseAddress,
  picksMask,
  RISER_DECIMALS,
} from "@/lib/chain";
import { chainHashHex, randomPlayerSeed, uint256Hex } from "@/lib/fairness";
import type { TableId } from "@/data/tables";
import { applyChainPayout, showFromBeta, type Show } from "@/lib/play";

type TonConnectUI = ReturnType<typeof useTonConnectUI>[0];

export type Notice = { tone: "idle" | "pending" | "ok" | "err"; text: string };
export type HouseRead = "reading" | "live" | "unread" | "not-deployed";

export type LastRound = {
  queryId: bigint;
  payout: bigint;
  beta: bigint;
  /** The house secret revealed for this round (0 on a timeout payout). */
  reveal: bigint | null;
  /** The seed this browser sent with the round. */
  playerSeed: bigint | null;
  game: bigint;
  choice: bigint;
  stake: bigint;
  multX100: bigint;
  timedOut: boolean;
};

/** A round sent to the house and still waiting for its reveal. */
export type PendingRound = {
  /** Wallet that sent the round; the banner/claim only show for it. */
  account?: string | null;
  queryId: string | null;
  /** Unix seconds after which anyone may claim the maximum payout. */
  deadline: number | null;
  playerSeed: string;
  commitmentBefore: string | null;
  table: TableId;
  stake: number;
  /** Maximum payout for this round, RISER, once read from the house. */
  maxPayout: string | null;
  sentAt: number;
};

/** Everything needed to check one settled round in the browser. */
export type RoundVerification = {
  queryId: string;
  commitmentBefore: string | null;
  reveal: string | null;
  playerSeed: string | null;
  beta: string;
  payout: string;
  player: string | null;
  game: number | null;
  choice: number | null;
  /** True when the house never revealed and the round paid the maximum. */
  timedOut: boolean;
};

/** One active interactive session (games 6-11; hi-lo streak is game 6), read from sessionOf. Raw = smallest RISER units. */
export type SessionState = {
  id: string;
  game: number;
  /** 0 = waiting for the house reveal, 1 = your move. */
  phase: number;
  stakeRaw: string;
  wageredRaw: string;
  reservedRaw: string;
  step: number;
  /** Unix seconds. Your-move deadline when phase is 1. */
  deadline: number;
  pendingQueryId: string;
  dealtMask: string;
  cardsA: string;
  cardsB: string;
  dealer: string;
  board: string;
  flags: number;
  openedMask: string;
  safeCount: number;
  /** Mine count from sessionOf (stack 21): 3/5/10/15/20/24 for mines, else 0. */
  mineCount: number;
  /** Hi-lo streak multiplier x1e18 from sessionOf (stack 22), as a decimal string; "0" for other games. */
  hiloMultScaled: string;
  /** Hi-lo streak hits so far from sessionOf (stack 23); matches do not count. */
  hiloHits: number;
  playerSeed: string | null;
  lastBeta: string | null;
  lastReveal: string | null;
};

/** One covenant lock or pilgrimage, read by walking locksOf -> lockOf. */
export type LockRow = {
  id: string;
  amountRaw: string;
  /** 0 = stake lock, 1 = pilgrimage. */
  kind: number;
  days: number;
  weightX100: number;
  faith: string;
  start: number;
  unlock: number;
};

export type LotteryState = {
  round: string;
  /** 0 = open for entries, 1 = closed, draw reveal queued. */
  state: number;
  potRaw: string;
  carryRaw: string;
  totalScrolls: string;
  entryCount: number;
  closeTime: number;
  lastWinnerEntryId: string;
  lastPrizeRaw: string;
  lastWinner: string | null;
  lastWinnerScrolls: string | null;
  myScrolls: string | null;
};

/** What this browser sent for the latest session step, so its reveal can be checked. */
export type StepProof = {
  /** Wallet that sent the step; the check only restates its own steps. */
  account?: string | null;
  sessionId: string | null;
  step: number;
  action: number;
  arg: number;
  game: number;
  seed: string;
  commitmentBefore: string | null;
};

type FloorState = {
  booted: boolean;
  account: string | null;
  hasWallet: boolean;
  ton: string | null;
  walletRiser: string | null;
  vault: string | null;
  vaultRaw: string | null;
  bank: string | null;
  reserved: string | null;
  houseTon: string | null;
  burned: string | null;
  nonce: string | null;
  stakerPot: string | null;
  buyback: string | null;
  dead: string | null;
  token: string | null;
  owner: string | null;
  keeper: string | null;
  /** Head of the fairness chain right now, hex. Null = no chain committed. */
  chainCommitment: string | null;
  /** Reveals left in the committed chain. Null = unread. */
  revealsLeft: number | null;
  chainActive: boolean | null;
  nextChainSet: boolean | null;
  nextReveals: number | null;
  paused: boolean | null;
  /** Rounds waiting for a reveal; each one reserves a chain link. */
  pendingCount: number | null;
  deadPending: string | null;
  pendingRound: PendingRound | null;
  lastVerification: RoundVerification | null;
  // House figures (houseData fields 23-30)
  sessionCount: number | null;
  lockedTotal: string | null;
  totalWeighted: string | null;
  stakerUndistributed: string | null;
  // Per-player state, always read from the house (never this device)
  session: SessionState | null;
  locks: LockRow[];
  faith: string | null;
  scrolls: string | null;
  claimable: string | null;
  weighted: string | null;
  lottery: LotteryState | null;
  stepProof: StepProof | null;
  houseJettonWallet: string | null;
  houseRead: HouseRead;
  notice: Notice;
  boot: () => Promise<void>;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  refresh: () => Promise<void>;
  deposit: (amount: string) => Promise<void>;
  withdraw: (amount: string) => Promise<void>;
  setToken: (token: string) => Promise<void>;
  setDead: (dead: string) => Promise<void>;
  setJettonWallet: (wallet: string) => Promise<void>;
  fundBank: (amount: string) => Promise<void>;
  withdrawBank: (amount: string) => Promise<void>;
  withdrawHouseTon: (amount: string) => Promise<void>;
  setKeeper: (keeper: string) => Promise<void>;
  commitChain: (commitmentHex: string, reveals: number, force: boolean) => Promise<void>;
  setPaused: (paused: boolean) => Promise<void>;
  timeoutSettle: (queryId: string) => Promise<void>;
  refreshV4: () => Promise<void>;
  startSession: (table: TableId, stake: number, arg?: number) => Promise<boolean>;
  sessionAction: (action: number, arg?: number) => Promise<boolean>;
  closeAbandoned: (player?: string) => Promise<boolean>;
  lockRiser: (amount: string, days: number, kind: "stake" | "pilgrimage") => Promise<boolean>;
  unlockRiser: (lockId: string) => Promise<boolean>;
  claimStaker: () => Promise<boolean>;
  distributeStaker: () => Promise<boolean>;
  tithe: (paidScrolls: number) => Promise<boolean>;
  lotteryEnter: (scrolls: number, mode: number) => Promise<boolean>;
  closeLottery: () => Promise<boolean>;
  playOnChain: (
    table: TableId,
    mark: string,
    stake: number,
    picks: number[],
  ) => Promise<Show | null>;
  /** Called by the TonConnect bridge when the connected wallet changes. */
  syncWallet: (rawAddress: string | null) => void;
};

let tonConnectUI: TonConnectUI | null = null;

/** The app shell registers the TonConnect instance here once it mounts. */
export function registerTonConnectUI(ui: TonConnectUI | null) {
  tonConnectUI = ui;
}

function houseAddress(): Address | null {
  return parseAddress(HOUSE_ADDRESS);
}

export function formatUnits(value: bigint, decimals = RISER_DECIMALS) {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, -decimals);
  const fraction = digits.slice(-decimals).replace(/0+$/, "");
  const text = fraction ? `${whole}.${fraction}` : whole;
  return negative ? `-${text}` : text;
}

export function parseUnits(amount: string, decimals = RISER_DECIMALS): bigint | null {
  const text = amount.trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  if (fraction.length > decimals) return null;
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0");
}

/** One tithe: at least 5 paid scrolls, at most 1,000,000 (house limits). */
export const TITHE_MIN_PAID = 5;
export const TITHE_MAX_PAID = 1_000_000;

/**
 * Tithe scrolls received for `paid` paid scrolls — the house formula,
 * exact: 5 -> 6 rising to 500 -> 1,100, then a flat 2.2x beyond 500.
 * Returns 0 outside the house's 5..1,000,000 range.
 */
export function titheReceived(paid: number): number {
  if (!Number.isInteger(paid) || paid < TITHE_MIN_PAID || paid > TITHE_MAX_PAID) return 0;
  const capped = Math.min(paid, 500);
  return Math.floor((paid * 120) / 100) + Math.floor((paid * (capped - 5)) / 495);
}

function failText(error: unknown) {
  if (error instanceof Error && error.message) {
    if (/reject|declin|cancel/i.test(error.message)) {
      return "The wallet did not approve it, so nothing was sent.";
    }
    if (/https?:\/\//i.test(error.message)) return "That did not go through. Nothing was marked complete.";
    return error.message.length > 180 ? `${error.message.slice(0, 180)}…` : error.message;
  }
  return "That did not go through. Nothing was marked complete.";
}

/* ------------------------------------------------------------------ */
/* Reading the house                                                   */
/* ------------------------------------------------------------------ */

async function readInt(
  address: Address,
  method: string,
  args: (Address | bigint)[] = [],
  opts: GetterOptions = {},
) {
  const ints = stackInts(await runGetter(address, method, args, opts));
  if (!ints.length) throw new Error(`The house did not answer ${method}.`);
  return ints[0];
}

/** The jetton wallet that belongs to an owner, asked from the token master. */
export async function jettonWalletOf(
  tokenMaster: string,
  owner: string,
  verified = false,
): Promise<string | null> {
  const master = parseAddress(tokenMaster);
  const ownerAddress = parseAddress(owner);
  if (!master || !ownerAddress) return null;
  const stack = verified
    ? await runGetterVerified(master, "get_wallet_address", [ownerAddress])
    : await runGetter(master, "get_wallet_address", [ownerAddress]);
  const wallet = stackAddresses(stack)[0];
  return wallet ? friendlyAddress(wallet) : null;
}

export type JettonInfo = {
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  totalSupply: bigint;
};

// TEP-64 on-chain metadata keys are sha256(field name), precomputed
// (same constants as test-jetton.ts).
const META_KEYS = {
  name: "82a3537ff0dbce7eec35d69edc3a189ee6f17d82f353a553f9aa96cb0be3ce89",
  symbol: "b76a7ca153c24671658335bbd08946350ffc621fa1c516e7123095d4ffd5c581",
  decimals: "ee80fd2f1e03480e2282363596ee752d7bb27f50776b95086a0279189675923e",
} as const;

function jettonMetadata(content: Cell | null): Partial<Record<keyof typeof META_KEYS, string>> {
  const out: Partial<Record<keyof typeof META_KEYS, string>> = {};
  if (!content) return out;
  try {
    const slice = content.beginParse();
    if (slice.loadUint(8) !== 0) return out; // 0x01 = off-chain URI; not fetched
    const dict = slice.loadDict(Dictionary.Keys.Buffer(32), Dictionary.Values.Cell());
    for (const field of Object.keys(META_KEYS) as (keyof typeof META_KEYS)[]) {
      const cell = dict.get(Buffer.from(META_KEYS[field], "hex"));
      if (!cell) continue;
      const value = cell.beginParse();
      if (value.loadUint(8) !== 0) continue; // snake-format string prefix
      out[field] = value.loadStringTail();
    }
  } catch {
    /* unreadable metadata: caller still gets supply/decimals unknown */
  }
  return out;
}

/**
 * Ask a candidate address if it really is a jetton master
 * (get_jetton_data: totalSupply, mintable, admin, content, walletCode).
 * Throws a plain-language error when it is not — this is what stops a
 * wallet address being set as the token ever again.
 */
export async function validateJettonMaster(candidate: string): Promise<JettonInfo> {
  const address = parseAddress(candidate);
  if (!address) throw new Error("That is not a TON address. Paste the full RISER jetton address.");
  let stack: StackValue[];
  try {
    // Both readers must agree: this check gates a one-time config set,
    // so a single lying reader must not be able to bless a fake jetton.
    stack = await runGetterVerified(address, "get_jetton_data");
  } catch (error) {
    if (error instanceof Error && /readers/.test(error.message)) throw error;
    throw new Error(
      "That address did not answer as a jetton token. It looks like a wallet or another contract, not the RISER jetton master — nothing was sent.",
    );
  }
  const supply = stack[0];
  const content = stack[3];
  if (stack.length < 5 || supply?.kind !== "int" || content?.kind !== "address") {
    throw new Error(
      "That address did not answer as a jetton token, so nothing was sent. Paste the RISER jetton master address.",
    );
  }
  const meta = jettonMetadata(content.cell);
  const decimals = meta.decimals != null && /^\d+$/.test(meta.decimals) ? Number(meta.decimals) : null;
  if (decimals != null && decimals !== RISER_DECIMALS) {
    throw new Error(
      `That jetton has ${decimals} decimals, but the house is built for ${RISER_DECIMALS}. Nothing was sent.`,
    );
  }
  return { name: meta.name ?? null, symbol: meta.symbol ?? null, decimals, totalSupply: supply.value };
}

/** Addresses that must never be set as token or house jetton wallet. */
function forbiddenConfigAddress(
  candidate: Address,
  account: string | null,
  keeper?: string | null,
): string | null {
  if (sameAddress(candidate.toRawString(), account)) return "your own wallet";
  if (sameAddress(candidate.toRawString(), OWNER_ADDRESS)) return "the owner wallet";
  if (sameAddress(candidate.toRawString(), HOUSE_ADDRESS)) return "the house itself";
  if (sameAddress(candidate.toRawString(), keeper)) return "the keeper wallet";
  return null;
}

async function jettonBalance(wallet: string): Promise<bigint> {
  const address = parseAddress(wallet);
  if (!address) throw new Error("That jetton wallet address does not read.");
  return readInt(address, "get_wallet_data");
}

/**
 * The last settled round for a player. The house answers exactly:
 * (found, queryId, beta, reveal, playerSeed, game, choice, stake,
 * payout, multX100, timedOut) — see CovenantHouse.tolk `lastOf`.
 * Beta and reveal are 0 on a timeout payout. Payout is in the
 * smallest RISER units.
 */
export async function readLast(account: string, opts: GetterOptions = {}): Promise<LastRound | null> {
  const house = houseAddress();
  const player = parseAddress(account);
  if (!house || !player) return null;
  const ints = stackInts(await runGetter(house, "lastOf", [player], opts));
  if (ints.length < 11 || ints[0] === 0n) return null;
  return {
    queryId: ints[1],
    beta: ints[2],
    reveal: ints[3],
    playerSeed: ints[4],
    game: ints[5],
    choice: ints[6],
    stake: ints[7],
    payout: ints[8],
    multX100: ints[9],
    timedOut: ints[10] !== 0n,
  };
}

export type PendingRead = {
  player: string | null;
  stake: bigint;
  game: bigint;
  choice: bigint;
  deadline: number | null;
  playerSeed: bigint | null;
  maxPayout: bigint;
  /** v4: 0 single round, 1 session step, 2 lottery draw. */
  kind: number;
  sessionId: bigint;
  action: number;
  arg: number;
};

/**
 * One round still waiting for its reveal, by round number. The house
 * answers exactly: (found, player, stake, game, choice, deadline,
 * playerSeed, attached, maxPayout, linkIndex) — `pendingOf`.
 */
export async function readPending(queryId: bigint, opts: GetterOptions = {}): Promise<PendingRead | null> {
  const house = houseAddress();
  if (!house) return null;
  const stack = await runGetter(house, "pendingOf", [queryId], opts);
  const ints = stackInts(stack);
  if (ints.length < 9 || ints[0] === 0n) return null;
  const player = stackAddresses(stack)[0];
  return {
    player: player ? friendlyAddress(player) : null,
    stake: ints[1],
    game: ints[2],
    choice: ints[3],
    deadline: Number(ints[4]),
    playerSeed: ints[5],
    maxPayout: ints[7],
    kind: Number(ints[9] ?? 0n),
    sessionId: ints[10] ?? 0n,
    action: Number(ints[11] ?? 0n),
    arg: Number(ints[12] ?? 0n),
  };
}

/** The fairness chain head right now, hex, or null when none is committed. */
export async function readChainCommitment(house: Address, opts: GetterOptions = {}): Promise<string | null> {
  const ints = stackInts(await runGetter(house, "chainCommitment", [], opts));
  const value = ints.length ? ints[ints.length - 1] : 0n;
  return value === 0n ? null : uint256Hex(value);
}

async function readRevealsLeft(house: Address): Promise<number> {
  const ints = stackInts(await runGetter(house, "revealsLeft"));
  const value = ints.length ? ints[ints.length - 1] : 0n;
  return value > 0n ? Number(value) : 0;
}

async function readKeeper(house: Address): Promise<string | null> {
  const addresses = stackAddresses(await runGetter(house, "keeper"));
  const keeper = [...addresses].reverse().find((a) => a != null) ?? null;
  return keeper ? friendlyAddress(keeper) : null;
}

/** The player's active session, or null. sessionOf stack order is exact (opcodes.ts). */
export async function readSession(account: string, opts: GetterOptions = {}): Promise<SessionState | null> {
  const house = houseAddress();
  const player = parseAddress(account);
  if (!house || !player) return null;
  const ints = stackInts(await runGetter(house, "sessionOf", [player], opts));
  if (ints.length < 21 || ints[0] === 0n) return null;
  const hex = (v: bigint) => (v === 0n ? null : uint256Hex(v));
  return {
    id: ints[1].toString(),
    game: Number(ints[2]),
    phase: Number(ints[3]),
    stakeRaw: ints[4].toString(),
    wageredRaw: ints[5].toString(),
    reservedRaw: ints[6].toString(),
    step: Number(ints[7]),
    deadline: Number(ints[8]),
    pendingQueryId: ints[9].toString(),
    dealtMask: ints[10].toString(),
    cardsA: ints[11].toString(),
    cardsB: ints[12].toString(),
    dealer: ints[13].toString(),
    board: ints[14].toString(),
    flags: Number(ints[15]),
    openedMask: ints[16].toString(),
    safeCount: Number(ints[17]),
    // v5 appends after lastReveal (stack 20): mineCount (21),
    // hiloMultScaled (22, uint128, multiplier x1e18), hiloHits (23).
    // An older house without them reads as 0 and mines falls back to 3.
    mineCount: ints.length > 21 ? Number(ints[21]) : 0,
    hiloMultScaled: ints.length > 22 ? ints[22].toString() : "0",
    hiloHits: ints.length > 23 ? Number(ints[23]) : 0,
    playerSeed: hex(ints[18]),
    lastBeta: hex(ints[19]),
    lastReveal: hex(ints[20]),
  };
}

/** All of a player's locks: locksOf head, then lockOf(...).next to the tail. */
export async function readLocks(account: string): Promise<LockRow[]> {
  const house = houseAddress();
  const player = parseAddress(account);
  if (!house || !player) return [];
  const head = stackInts(await runGetter(house, "locksOf", [player]));
  if (head.length < 4 || head[0] === 0n) return [];
  const rows: LockRow[] = [];
  let id = head[1];
  // Cap the walk so a broken list can never spin the page forever.
  for (let guard = 0; id !== 0n && guard < 200; guard += 1) {
    const stack = await runGetter(house, "lockOf", [id]);
    const ints = stackInts(stack);
    if (ints.length < 10 || ints[0] === 0n) break;
    rows.push({
      id: id.toString(),
      amountRaw: ints[1].toString(),
      kind: Number(ints[2]),
      days: Number(ints[3]),
      weightX100: Number(ints[4]),
      faith: ints[5].toString(),
      start: Number(ints[6]),
      unlock: Number(ints[7]),
    });
    id = ints[9];
  }
  return rows;
}

export async function readLottery(account: string | null): Promise<LotteryState | null> {
  const house = houseAddress();
  if (!house) return null;
  const ints = stackInts(await runGetter(house, "lotteryData"));
  if (ints.length < 11) return null;
  const out: LotteryState = {
    round: ints[0].toString(),
    state: Number(ints[1]),
    potRaw: ints[2].toString(),
    carryRaw: ints[3].toString(),
    totalScrolls: ints[4].toString(),
    entryCount: Number(ints[5]),
    closeTime: Number(ints[8]),
    lastWinnerEntryId: ints[9].toString(),
    lastPrizeRaw: ints[10].toString(),
    lastWinner: null,
    lastWinnerScrolls: null,
    myScrolls: null,
  };
  if (ints[9] !== 0n) {
    try {
      const stack = await runGetter(house, "lotteryEntry", [ints[9]]);
      const entryInts = stackInts(stack);
      const winner = stackAddresses(stack)[0];
      if (entryInts.length >= 4 && entryInts[0] !== 0n) {
        out.lastWinner = winner ? friendlyAddress(winner) : null;
        out.lastWinnerScrolls = entryInts[2].toString();
      }
    } catch { /* last winner is decoration; the pot figures already read */ }
  }
  const player = parseAddress(account);
  if (player) {
    try {
      const mine = stackInts(await runGetter(house, "lotteryEntryOf", [player]));
      out.myScrolls = mine.length >= 3 && mine[0] !== 0n ? mine[2].toString() : "0";
    } catch { /* keep null = unread */ }
  }
  return out;
}

/* Pending round + last verification survive a reload on this device. */
const PENDING_KEY = "riser.pendingRound";
const VERIFY_KEY = "riser.lastVerification";
const STEP_KEY = "riser.lastStepProof";

function loadStored<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

/**
 * Stored rounds/proofs are this device's convenience copy, never truth:
 * anything that does not match the exact shape (tampered storage, an
 * older build) is discarded instead of being shown or claimed from.
 */
const HEX64 = /^[0-9a-fA-F]{64}$/;
const DIGITS = /^\d+$/;
function validPending(value: PendingRound | null): PendingRound | null {
  if (!value || typeof value !== "object") return null;
  if (typeof value.playerSeed !== "string" || !HEX64.test(value.playerSeed)) return null;
  if (value.queryId != null && !DIGITS.test(String(value.queryId))) return null;
  if (value.commitmentBefore != null && !HEX64.test(String(value.commitmentBefore))) return null;
  if (!Number.isFinite(value.sentAt) || !Number.isFinite(value.stake)) return null;
  return value;
}
function validVerification(value: RoundVerification | null): RoundVerification | null {
  if (!value || typeof value !== "object") return null;
  if (!DIGITS.test(String(value.queryId))) return null;
  if (typeof value.beta !== "string" || !HEX64.test(value.beta)) return null;
  for (const field of [value.commitmentBefore, value.reveal, value.playerSeed]) {
    if (field != null && !HEX64.test(String(field))) return null;
  }
  return value;
}
function validStepProof(value: StepProof | null): StepProof | null {
  if (!value || typeof value !== "object") return null;
  if (typeof value.seed !== "string" || !HEX64.test(value.seed)) return null;
  if (value.commitmentBefore != null && !HEX64.test(String(value.commitmentBefore))) return null;
  if (![value.step, value.action, value.arg, value.game].every(Number.isFinite)) return null;
  return value;
}

function storeValue(key: string, value: unknown) {
  try {
    if (value == null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage is a convenience, never a requirement */
  }
}

/** Sequential cursor over a getter stack, for mixed int/address answers. */
function cursor(stack: StackValue[]) {
  let index = 0;
  return {
    address(): Address | null {
      const value = stack[index++];
      return value?.kind === "address" ? value.value : null;
    },
    int(): bigint {
      const value = stack[index++];
      if (value?.kind !== "int") throw new Error("The house answered in a shape we do not know.");
      return value.value;
    },
  };
}

/* ------------------------------------------------------------------ */
/* Sending messages through the connected wallet                       */
/* ------------------------------------------------------------------ */

function payloadBase64(cell: Cell) {
  const bytes = cell.toBoc();
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

let sendInFlight = false;

async function sendMessage(to: string, tonAmount: string, cell: Cell) {
  if (!tonConnectUI) throw new Error("The wallet connection is still opening. Try again in a moment.");
  // One wallet prompt at a time: a double tap (or two panels) must
  // never queue a second identical deposit/lock/play behind the first
  // for the player to approve by reflex.
  if (sendInFlight) {
    throw new Error("A wallet confirmation is already open. Finish that one first — nothing else was sent.");
  }
  const wantChain = NETWORK === "testnet" ? "-3" : "-239";
  if (tonConnectUI.account && tonConnectUI.account.chain !== wantChain) {
    throw new Error(`Your wallet is connected on the wrong network. Switch it to TON ${NETWORK}, reconnect, and try again — nothing was sent.`);
  }
  const nano = parseUnits(tonAmount);
  if (nano == null) throw new Error("That TON amount does not read.");
  sendInFlight = true;
  try {
    await tonConnectUI.sendTransaction({
      validUntil: Math.floor(Date.now() / 1000) + 300,
      network: wantChain,
      from: tonConnectUI.account?.address,
      messages: [{ address: to, amount: nano.toString(), payload: payloadBase64(cell) }],
    });
  } finally {
    sendInFlight = false;
  }
}

/**
 * House config re-read with both readers agreeing, for signing-time
 * decisions. Returns owner/keeper/token/houseJettonWallet/dead exactly
 * as houseData lays them out (see refresh).
 */
async function readHouseConfigVerified(): Promise<{
  owner: string | null;
  keeper: string | null;
  token: string | null;
  houseJettonWallet: string | null;
  dead: string | null;
}> {
  const house = houseAddress();
  if (!house) throw new Error("The house is not deployed on TON yet, so there is nowhere to send this.");
  const read = cursor(await runGetterVerified(house, "houseData"));
  const owner = read.address();
  const keeper = read.address();
  const tokenSet = read.int() !== 0n;
  const token = read.address();
  const walletSet = read.int() !== 0n;
  const houseJettonWallet = read.address();
  const deadSet = read.int() !== 0n;
  const dead = read.address();
  return {
    owner: owner ? friendlyAddress(owner) : null,
    keeper: keeper ? friendlyAddress(keeper) : null,
    token: tokenSet && token ? friendlyAddress(token) : null,
    houseJettonWallet: walletSet && houseJettonWallet ? friendlyAddress(houseJettonWallet) : null,
    dead: deadSet && dead ? friendlyAddress(dead) : null,
  };
}

/** Owner-only sends re-check ownership against both readers first. */
async function assertVerifiedOwner(account: string | null) {
  const config = await readHouseConfigVerified();
  if (!account || !sameAddress(account, config.owner)) {
    throw new Error("Only the house owner wallet can do this, and the connected wallet is not the owner both readers report. Nothing was sent.");
  }
  return config;
}

function sleep(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/**
 * Fallback desk read: every value through its own getter, one at a
 * time, so a houseData shape change can never blank the desk. Each
 * call already retries and falls back between readers (reads.ts).
 */
async function readHouseByGetters(house: Address, next: Partial<FloorState>) {
  const addressOf = async (method: string) => {
    const addresses = stackAddresses(await runGetter(house, method));
    const found = [...addresses].reverse().find((a) => a != null) ?? null;
    return found ? friendlyAddress(found) : null;
  };
  const flaggedAddressOf = async (method: string) => {
    const stack = await runGetter(house, method);
    const set = (stackInts(stack)[0] ?? 0n) !== 0n;
    const found = [...stackAddresses(stack)].reverse().find((a) => a != null) ?? null;
    return set && found ? friendlyAddress(found) : null;
  };
  next.owner = await addressOf("owner");
  next.keeper = await readKeeper(house).catch(() => null);
  next.token = await flaggedAddressOf("token");
  next.houseJettonWallet = await flaggedAddressOf("houseJettonWallet");
  next.dead = await flaggedAddressOf("deadWallet");
  next.bank = formatUnits(await readInt(house, "bank"));
  next.burned = formatUnits(await readInt(house, "burned"));
  next.nonce = (await readInt(house, "nonce")).toString();
  next.stakerPot = formatUnits(await readInt(house, "stakerPot"));
  next.buyback = formatUnits(await readInt(house, "buybackBalance"));
  next.reserved = formatUnits(await readInt(house, "reserved"));
  next.deadPending = formatUnits(await readInt(house, "deadPending").catch(() => 0n));
  next.pendingCount = Number(await readInt(house, "pendingCount").catch(() => 0n));
  next.chainCommitment = await readChainCommitment(house).catch(() => null);
  next.revealsLeft = await readRevealsLeft(house).catch(() => null);
  next.chainActive = next.chainCommitment != null && (next.revealsLeft ?? 0) > 0;
  next.nextChainSet = (await readInt(house, "nextChainSet").catch(() => 0n)) !== 0n;
  next.sessionCount = Number(await readInt(house, "activeSessionCount").catch(() => 0n));
  next.lockedTotal = formatUnits(await readInt(house, "lockedTotal").catch(() => 0n));
  next.totalWeighted = formatUnits(await readInt(house, "totalWeighted").catch(() => 0n));
  next.stakerUndistributed = formatUnits(await readInt(house, "stakerUndistributed").catch(() => 0n));
}

/* ------------------------------------------------------------------ */
/* The store                                                           */
/* ------------------------------------------------------------------ */

export const useFloor = create<FloorState>((set, get) => ({
  booted: false,
  account: null,
  hasWallet: true,
  ton: null,
  walletRiser: null,
  vault: null,
  vaultRaw: null,
  bank: null,
  reserved: null,
  houseTon: null,
  burned: null,
  nonce: null,
  stakerPot: null,
  buyback: null,
  dead: null,
  token: null,
  owner: null,
  keeper: null,
  chainCommitment: null,
  revealsLeft: null,
  chainActive: null,
  nextChainSet: null,
  nextReveals: null,
  paused: null,
  pendingCount: null,
  deadPending: null,
  pendingRound: validPending(loadStored<PendingRound>(PENDING_KEY)),
  lastVerification: validVerification(loadStored<RoundVerification>(VERIFY_KEY)),
  sessionCount: null,
  lockedTotal: null,
  totalWeighted: null,
  stakerUndistributed: null,
  session: null,
  locks: [],
  faith: null,
  scrolls: null,
  claimable: null,
  weighted: null,
  lottery: null,
  stepProof: validStepProof(loadStored<StepProof>(STEP_KEY)),
  houseJettonWallet: null,
  houseRead: HOUSE_ADDRESS ? "reading" : "not-deployed",
  notice: { tone: "idle", text: "" },

  boot: async () => {
    set({ booted: true });
    await get().refresh();
  },

  syncWallet: (raw) => {
    const account = raw ? friendlyAddress(raw) : null;
    if (account === get().account) return;
    set({
      account,
      ton: null,
      walletRiser: null,
      vault: null,
      vaultRaw: null,
      session: null,
      locks: [],
      faith: null,
      scrolls: null,
      claimable: null,
      weighted: null,
      notice: account
        ? { tone: "ok", text: `Wallet connected on TON ${NETWORK}.` }
        : get().notice,
    });
    void get().refresh();
  },

  connect: async () => {
    if (!tonConnectUI) {
      set({ notice: { tone: "err", text: "The wallet picker is still opening. Try again in a moment." } });
      return;
    }
    set({ notice: { tone: "pending", text: "Opening the wallet picker. Choose Tonkeeper or another TON wallet." } });
    try {
      await tonConnectUI.openModal();
    } catch (error) {
      set({ notice: { tone: "err", text: failText(error) } });
    }
  },

  disconnect: async () => {
    try {
      await tonConnectUI?.disconnect();
    } catch {
      /* the local forget below still holds */
    }
    set({
      account: null,
      ton: null,
      walletRiser: null,
      vault: null,
      vaultRaw: null,
      session: null,
      locks: [],
      faith: null,
      scrolls: null,
      claimable: null,
      weighted: null,
      notice: { tone: "idle", text: "Disconnected. Connect opens the wallet picker again." },
    });
  },

  refresh: async () => {
    const house = houseAddress();
    const account = get().account;
    // Keep showing the last good read while re-reading; only a first
    // read with nothing on screen says "reading".
    if (get().houseRead !== "live") set({ houseRead: house ? "reading" : "not-deployed" });

    const cleared: Partial<FloorState> = {
      bank: null,
      reserved: null,
      houseTon: null,
      burned: null,
      nonce: null,
      stakerPot: null,
      buyback: null,
      dead: null,
      token: null,
      owner: null,
      keeper: null,
      chainCommitment: null,
      revealsLeft: null,
      chainActive: null,
      nextChainSet: null,
      nextReveals: null,
      paused: null,
      pendingCount: null,
      deadPending: null,
      sessionCount: null,
      lockedTotal: null,
      totalWeighted: null,
      stakerUndistributed: null,
      session: null,
      locks: [],
      faith: null,
      scrolls: null,
      claimable: null,
      weighted: null,
      lottery: null,
      houseJettonWallet: null,
      vault: null,
      vaultRaw: null,
      walletRiser: null,
    };

    if (!house) {
      const next: Partial<FloorState> = { ...cleared, houseRead: "not-deployed" };
      if (account) {
        try {
          next.ton = formatUnits((await readAccount(Address.parse(account))).balance);
        } catch {
          next.ton = null;
        }
      }
      set(next);
      return;
    }

    try {
      // Account state first: "not deployed" is only said when the house
      // account really is uninitialized/nonexist. A deployed house whose
      // reads fail is "unread", never "not deployed".
      const houseAccount = await readAccount(house);
      if (houseAccount.state === "uninitialized" || houseAccount.state === "nonexist") {
        const next: Partial<FloorState> = { ...cleared, houseRead: "not-deployed" };
        if (account) {
          try {
            next.ton = formatUnits((await readAccount(Address.parse(account))).balance);
          } catch {
            next.ton = null;
          }
        }
        set(next);
        return;
      }

      // One getter for the whole desk — no nine-call burst to rate-limit.
      // houseData, exact order: (owner, keeper, tokenSet, token,
      // walletSet, houseJettonWallet, deadSet, dead, bank, burned,
      // nonce, stakerPot, buybackBalance, reserved, deadPending,
      // chainActive, chainCommitment, revealsLeft, nextChainSet,
      // nextCommitment, nextReveals, pendingCount, headNonce,
      // sessionCount, lockedTotal, totalWeighted, stakerUndistributed,
      // lotteryPot, lotteryRound, lotteryState, lotteryTotalScrolls).
      // The keeper, commitment and reveals-left are
      // then confirmed through their own getters, and if houseData
      // ever answers in a shape we do not know, the desk falls back
      // to reading every value through its own getter, one at a time.
      const next: Partial<FloorState> = {
        houseTon: formatUnits(houseAccount.balance),
        houseRead: "live",
      };
      try {
        const stack = await runGetter(house, "houseData");
        const read = cursor(stack);
        const owner = read.address();
        const keeper = read.address();
        const tokenSet = read.int() !== 0n;
        const token = read.address();
        const walletSet = read.int() !== 0n;
        const houseJettonWallet = read.address();
        const deadSet = read.int() !== 0n;
        const dead = read.address();
        next.owner = owner ? friendlyAddress(owner) : null;
        next.keeper = keeper ? friendlyAddress(keeper) : null;
        next.token = tokenSet && token ? friendlyAddress(token) : null;
        next.houseJettonWallet =
          walletSet && houseJettonWallet ? friendlyAddress(houseJettonWallet) : null;
        next.dead = deadSet && dead ? friendlyAddress(dead) : null;
        next.bank = formatUnits(read.int());
        next.burned = formatUnits(read.int());
        next.nonce = read.int().toString();
        next.stakerPot = formatUnits(read.int());
        next.buyback = formatUnits(read.int());
        next.reserved = formatUnits(read.int());
        next.deadPending = formatUnits(read.int());
        next.chainActive = read.int() !== 0n;
        const commitment = read.int();
        next.chainCommitment = commitment === 0n ? null : uint256Hex(commitment);
        next.revealsLeft = Number(read.int());
        next.nextChainSet = read.int() !== 0n;
        read.int(); // nextCommitment: the desk only needs that it is set
        next.nextReveals = Number(read.int());
        next.pendingCount = Number(read.int());
        read.int(); // headNonce
        // Fields 23-30 (absent on an older house: keep nulls then).
        try {
          next.sessionCount = Number(read.int());
          next.lockedTotal = formatUnits(read.int());
          next.totalWeighted = formatUnits(read.int());
          next.stakerUndistributed = formatUnits(read.int());
          read.int(); // lotteryPot (read in full by refreshV4)
          read.int(); // lotteryRound
          read.int(); // lotteryState
          read.int(); // lotteryTotalScrolls
          try { next.paused = read.int() !== 0n; } catch { next.paused = false; }
        } catch { /* older house shape */ }
      } catch {
        await readHouseByGetters(house, next);
      }
      // The fairness chain, confirmed through its own getters. A
      // failed confirmation keeps whatever houseData said.
      try {
        next.keeper = await readKeeper(house);
      } catch { /* keep the houseData value */ }
      try {
        next.chainCommitment = await readChainCommitment(house);
      } catch { /* keep the houseData value */ }
      try {
        next.revealsLeft = await readRevealsLeft(house);
      } catch { /* keep the houseData value */ }

      if (account) {
        // Sequential, small reads — each already retries/falls back.
        try {
          next.ton = formatUnits((await readAccount(Address.parse(account))).balance);
        } catch {
          next.ton = null;
        }
        try {
          const vault = await readInt(house, "vaultOf", [Address.parse(account)]);
          next.vault = formatUnits(vault);
          next.vaultRaw = vault.toString();
        } catch {
          next.vault = null;
          next.vaultRaw = null;
        }
        if (next.token) {
          try {
            const wallet = await jettonWalletOf(next.token, account);
            next.walletRiser = wallet ? formatUnits(await jettonBalance(wallet)) : null;
          } catch {
            next.walletRiser = null;
          }
        } else {
          next.walletRiser = null;
        }
      }
      set(next);
      await get().refreshV4();
    } catch {
      // Deployed-or-unknown, but reading failed. Say so honestly and
      // keep the last good figures if we have them.
      if (get().houseRead === "live" && get().bank != null) return;
      set({ ...cleared, houseRead: "unread" });
    }
  },

  deposit: async (amount) => {
    await jettonMove(get, set, amount, OPCODES.Deposit, "Deposit into the vault.");
  },

  fundBank: async (amount) => {
    await jettonMove(get, set, amount, OPCODES.FundBank, "Fund the house bank.");
  },

  withdrawBank: async (amount) => {
    const units = parseUnits(amount);
    if (units == null || units <= 0n) {
      set({ notice: { tone: "err", text: "Enter a RISER amount greater than zero." } });
      return;
    }
    await houseMessage(
      get,
      set,
      `Take ${formatUnits(units)} RISER out of the house bank into your wallet. Money set aside for rounds still playing stays in the bank. The 0.02 GRAM attached is gas only — your wallet preview shows just that GRAM leg; the RISER leg moves inside the house, from its jetton wallet to yours.`,
      "0.02",
      beginCell().storeUint(OPCODES.OwnerWithdrawBank, 32).storeCoins(units).endCell(),
    );
  },

  withdrawHouseTon: async (amount) => {
    const units = parseUnits(amount);
    if (units == null || units <= 0n) {
      set({ notice: { tone: "err", text: "Enter a TON amount greater than zero." } });
      return;
    }
    await houseMessage(
      get,
      set,
      `Take ${formatUnits(units)} TON out of the house into your wallet. At least 0.1 TON always stays in the house for gas.`,
      "0.05",
      beginCell().storeUint(OPCODES.OwnerWithdrawTon, 32).storeCoins(units).endCell(),
    );
  },

  withdraw: async (amount) => {
    const units = parseUnits(amount);
    if (units == null || units <= 0n) {
      set({ notice: { tone: "err", text: "Enter a RISER amount greater than zero." } });
      return;
    }
    await houseMessage(
      get,
      set,
      `Withdraw ${formatUnits(units)} RISER from the vault to your wallet. The 0.02 GRAM attached is gas only; the RISER leg moves inside the house to your jetton wallet.`,
      "0.02",
      beginCell().storeUint(OPCODES.Withdraw, 32).storeCoins(units).endCell(),
    );
  },

  setToken: async (token) => {
    const address = parseAddress(token);
    if (!address) {
      set({ notice: { tone: "err", text: "That is not a TON address. Paste the full RISER jetton address." } });
      return;
    }
    const forbidden =
      forbiddenConfigAddress(address, get().account, get().keeper) ??
      (sameAddress(address.toRawString(), get().dead) ? "the dead wallet" : null) ??
      (sameAddress(address.toRawString(), get().houseJettonWallet)
        ? "the house jetton wallet"
        : null);
    if (forbidden) {
      set({
        notice: {
          tone: "err",
          text: `That is ${forbidden}, not the RISER jetton. Paste the jetton master address — nothing was sent.`,
        },
      });
      return;
    }
    if (RISER_TOKEN_ADDRESS && !sameAddress(address.toRawString(), RISER_TOKEN_ADDRESS)) {
      set({
        notice: {
          tone: "err",
          text: "That is not the RISER token this site is pinned to, so it was not set. Paste the pinned RISER jetton master address.",
        },
      });
      return;
    }
    set({ notice: { tone: "pending", text: "Checking that address really is a jetton token…" } });
    try {
      await validateJettonMaster(token);
    } catch (error) {
      set({ notice: { tone: "err", text: failText(error) } });
      return;
    }
    try {
      await assertVerifiedOwner(get().account);
    } catch (error) {
      set({ notice: { tone: "err", text: failText(error) } });
      return;
    }
    await houseMessage(
      get,
      set,
      `Set the RISER jetton address on the house to ${friendlyAddress(address)}. Your wallet preview shows only the house and the gas — check this address character for character before approving.`,
      "0.05",
      beginCell().storeUint(OPCODES.SetToken, 32).storeAddress(address).endCell(),
    );
  },

  setDead: async (dead) => {
    const address = parseAddress(dead);
    if (!address) {
      set({ notice: { tone: "err", text: "That is not a TON address. Paste the full dead wallet address." } });
      return;
    }
    // The dead wallet receives the 15% burn cut. The contract only
    // refuses the house itself, so this desk refuses every address
    // that would quietly un-burn it: your own/owner wallet (the cut
    // would come back to you), the keeper, the token, and the house
    // jetton wallet (the cut would recycle into the house).
    const forbidden =
      forbiddenConfigAddress(address, get().account, get().keeper) ??
      (sameAddress(address.toRawString(), get().token) ? "the RISER token itself" : null) ??
      (sameAddress(address.toRawString(), get().houseJettonWallet)
        ? "the house jetton wallet"
        : null);
    if (forbidden) {
      set({
        notice: {
          tone: "err",
          text: `That is ${forbidden}, not a dead wallet — the 15% burn cut would not be burned. Use a burn address nobody controls. Nothing was sent.`,
        },
      });
      return;
    }
    try {
      await assertVerifiedOwner(get().account);
    } catch (error) {
      set({ notice: { tone: "err", text: failText(error) } });
      return;
    }
    await houseMessage(
      get,
      set,
      `Set the dead wallet to ${friendlyAddress(address)}. 15% of every net loss will be sent there to burn. Your wallet preview shows only the house and the gas — check this address character for character before approving.`,
      "0.05",
      beginCell().storeUint(OPCODES.SetDeadWallet, 32).storeAddress(address).endCell(),
    );
  },

  setJettonWallet: async (wallet) => {
    const address = parseAddress(wallet);
    if (!address) {
      set({ notice: { tone: "err", text: "That is not a TON address. Paste the full house jetton wallet address." } });
      return;
    }
    const forbidden = forbiddenConfigAddress(address, get().account, get().keeper);
    if (forbidden || sameAddress(address.toRawString(), get().token)) {
      set({
        notice: {
          tone: "err",
          text: `That is ${forbidden ?? "the RISER token itself"}, not the house jetton wallet. Use “Read it from the token” — nothing was sent.`,
        },
      });
      return;
    }
    // The one correct value is whatever the token says the house's
    // jetton wallet is. Anything else would strand every deposit.
    // The token comes from the both-readers house config, never only
    // from a possibly stale screen read, and no token = no set.
    set({ notice: { tone: "pending", text: "Checking that wallet against the RISER token…" } });
    {
      try {
        const config = await assertVerifiedOwner(get().account);
        if (!config.token) {
          set({
            notice: {
              tone: "err",
              text: "Set the RISER token first — the house jetton wallet comes from that token. Nothing was sent.",
            },
          });
          return;
        }
        const expected = await jettonWalletOf(config.token, HOUSE_ADDRESS, true);
        if (!expected || !sameAddress(address.toRawString(), expected)) {
          set({
            notice: {
              tone: "err",
              text: "That is not the house jetton wallet the RISER token reports. Use “Read it from the token” and set exactly what it fills in — nothing was sent.",
            },
          });
          return;
        }
      } catch (error) {
        set({
          notice: {
            tone: "err",
            text: failText(error),
          },
        });
        return;
      }
    }
    await houseMessage(
      get,
      set,
      `Set the house jetton wallet to ${friendlyAddress(address)}. This locks the token and wallet forever. Your wallet preview shows only the house and the gas — check this address character for character before approving.`,
      "0.05",
      beginCell().storeUint(OPCODES.SetHouseJettonWallet, 32).storeAddress(address).endCell(),
    );
  },

  setKeeper: async (keeper) => {
    const address = parseAddress(keeper);
    if (!address) {
      set({ notice: { tone: "err", text: "That is not a TON address. Paste the full keeper wallet address." } });
      return;
    }
    if (sameAddress(address.toRawString(), HOUSE_ADDRESS)) {
      set({ notice: { tone: "err", text: "That is the house itself, not a keeper wallet. Nothing was sent." } });
      return;
    }
    if (sameAddress(address.toRawString(), get().token)) {
      set({ notice: { tone: "err", text: "That is the RISER token, not a keeper wallet. Nothing was sent." } });
      return;
    }
    if (sameAddress(address.toRawString(), get().houseJettonWallet)) {
      set({ notice: { tone: "err", text: "That is the house jetton wallet, not a keeper wallet. Nothing was sent." } });
      return;
    }
    if (sameAddress(address.toRawString(), get().dead)) {
      set({ notice: { tone: "err", text: "That is the dead wallet, not a keeper wallet — nobody could reveal rounds from it. Nothing was sent." } });
      return;
    }
    try {
      await assertVerifiedOwner(get().account);
    } catch (error) {
      set({ notice: { tone: "err", text: failText(error) } });
      return;
    }
    await houseMessage(
      get,
      set,
      `Set the keeper wallet to ${friendlyAddress(address)}. The keeper reveals the house secret for each round, so only set a wallet you control. Your wallet preview shows only the house and the gas — check this address character for character before approving.`,
      "0.05",
      beginCell().storeUint(OPCODES.SetKeeper, 32).storeAddress(address).endCell(),
    );
  },

  commitChain: async (commitmentHex, reveals, force) => {
    const text = commitmentHex.trim().replace(/^0x/i, "");
    if (!/^[0-9a-fA-F]{64}$/.test(text) || /^0+$/.test(text)) {
      set({ notice: { tone: "err", text: "Paste the full 64-character prepared commitment from the keeper health page. Nothing was sent." } });
      return;
    }
    if (!Number.isInteger(reveals) || reveals < 1 || reveals > 100000) {
      set({ notice: { tone: "err", text: "Reveals must be a whole number from 1 to 100,000 — copy it from the keeper health page. Nothing was sent." } });
      return;
    }
    try {
      await assertVerifiedOwner(get().account);
    } catch (error) {
      set({ notice: { tone: "err", text: failText(error) } });
      return;
    }
    const body = beginCell()
      .storeUint(OPCODES.CommitChain, 32)
      .storeUint(BigInt(`0x${text}`), 256)
      .storeUint(reveals, 32);
    if (force) body.storeBit(true);
    await houseMessage(
      get,
      set,
      force
        ? `Force-commit this fairness chain (${reveals.toLocaleString()} reveals) and drop any queued next chain. Only do this when no round is pending — it is the leak-recovery path. Check the commitment character for character against the keeper health page before approving.`
        : `Commit this fairness chain (${reveals.toLocaleString()} reveals). It becomes live now if no chain is running, otherwise it queues as the next chain. Check the commitment character for character against the keeper health page before approving.`,
      "0.05",
      body.endCell(),
    );
  },

  setPaused: async (paused) => {
    try {
      await assertVerifiedOwner(get().account);
    } catch (error) {
      set({ notice: { tone: "err", text: failText(error) } });
      return;
    }
    await houseMessage(
      get,
      set,
      paused
        ? "Pause new rounds and entries. Rounds already pending still settle normally; nobody new can bet until you unpause. Use this first if a chain secret may have leaked."
        : "Unpause the house. New rounds and entries open again.",
      "0.05",
      beginCell().storeUint(OPCODES.SetPaused, 32).storeBit(paused).endCell(),
    );
  },

  timeoutSettle: async (queryId) => {
    const text = queryId.trim();
    if (!/^\d+$/.test(text)) {
      set({ notice: { tone: "err", text: "Enter the round number." } });
      return;
    }
    const account = get().account;
    const sent = await houseMessage(
      get,
      set,
      "Claim the maximum payout. The house did not reveal in time, so it pays its maximum into your vault. 0.02 GRAM is attached for gas and the unused part comes back.",
      "0.02",
      beginCell().storeUint(OPCODES.TimeoutSettle, 32).storeUint(BigInt(text), 64).endCell(),
    );
    // When this round is the one on screen, the play watcher is
    // already polling and will show the settlement. Otherwise watch
    // briefly here so the claim still lands on screen.
    if (!sent || !account || get().pendingRound?.queryId === text) return;
    for (let i = 0; i < 40; i += 1) {
      await sleep(1500);
      try {
        const last = await readLast(account, { fast: true });
        if (last && last.queryId === BigInt(text)) {
          const verification: RoundVerification = {
            queryId: text,
            commitmentBefore: get().pendingRound?.commitmentBefore ?? null,
            reveal: last.reveal != null ? uint256Hex(last.reveal) : null,
            playerSeed: last.playerSeed != null ? uint256Hex(last.playerSeed) : null,
            beta: uint256Hex(last.beta),
            payout: formatUnits(last.payout),
            player: account,
            game: Number(last.game),
            choice: Number(last.choice),
            timedOut: last.timedOut,
          };
          storeValue(VERIFY_KEY, verification);
          set({
            lastVerification: verification,
            notice: {
              tone: "ok",
              text: `Settled at the maximum. Payout ${formatUnits(last.payout)} RISER returned to your vault.`,
            },
          });
          void get().refresh();
          return;
        }
      } catch {
        /* keep watching; one failed read settles nothing */
      }
    }
  },


  refreshV4: async () => {
    const house = houseAddress();
    const account = get().account;
    if (!house || get().houseRead !== "live") return;
    const next: Partial<FloorState> = {};
    try {
      next.lottery = await readLottery(account);
    } catch { /* keep the last good lottery read */ }
    if (account) {
      const player = Address.parse(account);
      try { next.session = await readSession(account); } catch { /* keep last */ }
      try { next.locks = await readLocks(account); } catch { /* keep last */ }
      try { next.faith = (await readInt(house, "faithOf", [player])).toString(); } catch { /* keep */ }
      try { next.scrolls = (await readInt(house, "scrollsOf", [player])).toString(); } catch { /* keep */ }
      try {
        next.claimable = formatUnits(await readInt(house, "claimableOf", [player]));
      } catch { /* keep */ }
      try {
        const stake = stackInts(await runGetter(house, "stakeOf", [player]));
        if (stake.length >= 1) next.weighted = formatUnits(stake[0]);
      } catch { /* keep */ }
    }
    if (Object.keys(next).length) set(next);
  },

  startSession: async (table, stake, arg = 0) => {
    const account = get().account;
    const house = houseAddress();
    if (!account || !house || !isSessionTable(table)) {
      set({ notice: { tone: "err", text: "This table cannot start on TON yet. Check the wallet and the house first." } });
      return false;
    }
    if (get().session) {
      set({ notice: { tone: "err", text: "You already have a live hand on TON. Finish that hand first — one live hand per wallet." } });
      return false;
    }
    const stakeUnits = parseUnits(String(stake));
    if (stakeUnits == null || stakeUnits <= 0n) {
      set({ notice: { tone: "err", text: "Enter a RISER stake greater than zero." } });
      return false;
    }
    const escrow = table === "two-seat" ? stakeUnits * 2n : stakeUnits;
    if (get().vaultRaw == null || BigInt(get().vaultRaw as string) < escrow) {
      set({ notice: { tone: "err", text: `Your vault needs ${formatUnits(escrow)} RISER for this hand. Deposit first, then play.` } });
      return false;
    }
    if (get().paused) {
      set({ notice: { tone: "err", text: "The house is paused right now — no new rounds until the owner unpauses it. Rounds already pending still settle." } });
      return false;
    }
    if (!get().chainCommitment || get().chainActive === false || (get().revealsLeft ?? 0) <= (get().pendingCount ?? 0)) {
      set({ notice: { tone: "err", text: "House is preparing the next fairness chain. Live hands open again as soon as the owner commits it." } });
      return false;
    }
    // The bank must cover this hand's maximum payout on top of what is
    // already set aside, or the house will refuse the hand.
    // Maximum payout per stake, x100, exactly as the contract reserves
    // it: mines cap 1,000x — except 24 mines, whose only safe tile pays
    // 23.75x, so it reserves 23.75x — hi-lo streak cap 20x, casino
    // hold'em royal 105x, heads-up win 1.90x, blackjack/two-seat 5x.
    const reserveX100 =
      table === "mines" ? (arg === 24 ? 2_375n : 100_000n)
      : table === "hilo" ? 2_000n
      : table === "holdem" ? 10_500n
      : table === "heads-up" ? 190n
      : 500n;
    const bankUnits = get().bank != null ? parseUnits(get().bank as string) : null;
    const reservedUnits = get().reserved != null ? parseUnits(get().reserved as string) : null;
    const maxPayout = (stakeUnits * reserveX100) / 100n;
    if (bankUnits != null && reservedUnits != null && bankUnits + escrow < reservedUnits + maxPayout) {
      set({
        notice: {
          tone: "err",
          text: `The house bank cannot cover the maximum payout for a ${formatUnits(stakeUnits)} RISER hand at this table yet. Try a smaller stake.`,
        },
      });
      return false;
    }
    const seed = randomPlayerSeed();
    let commitmentBefore = get().chainCommitment;
    try { commitmentBefore = (await readChainCommitment(house)) ?? commitmentBefore; } catch { /* last good */ }
    const proof: StepProof = {
      account,
      sessionId: null,
      step: table === "mines" ? 0 : 1,
      action: ACTION.Deal,
      arg: 0,
      game: sessionGameId(table),
      seed: uint256Hex(seed),
      commitmentBefore,
    };
    storeValue(STEP_KEY, proof);
    set({ stepProof: proof });
    const sent = await houseMessage(
      get, set,
      `Start this hand on TON. ${formatUnits(escrow)} RISER leaves your vault${table === "holdem" ? " as the ante" : ""}. 0.005 GRAM network fee, unused part returned. Every next move is its own wallet confirmation.`,
      SESSION_ATTACH,
      beginCell().storeUint(OPCODES.StartSession, 32).storeUint(sessionGameId(table), 8).storeCoins(stakeUnits).storeUint(seed, 256).storeUint(arg, 16).endCell(),
      { sleepMs: 1500 },
    );
    if (sent) await get().refreshV4();
    return sent;
  },

  sessionAction: async (action, arg = 0) => {
    const account = get().account;
    const house = houseAddress();
    const session = get().session;
    if (!account || !house || !session) {
      set({ notice: { tone: "err", text: "No live hand was read from the house. Refresh in a few seconds." } });
      return false;
    }
    if (session.phase !== 1) {
      set({ notice: { tone: "err", text: "The house is still revealing this step. Wait for your cards, then move." } });
      return false;
    }
    const activeB = (session.flags & 4) !== 0;
    const isSplit = (session.flags & 2) !== 0;
    const immediate =
      action === ACTION.Cashout ||
      action === ACTION.Fold ||
      (action === ACTION.Stand && !activeB && (session.game === 11 || (session.game === 8 && isSplit)));
    // Extra escrow the contract will take from the vault for this move.
    const stakeRaw = BigInt(session.stakeRaw);
    const extra =
      action === ACTION.Double || action === ACTION.Split ? stakeRaw
      : action === ACTION.Call && session.game === 9 ? stakeRaw * 2n
      : 0n;
    if (extra > 0n && (get().vaultRaw == null || BigInt(get().vaultRaw as string) < extra)) {
      set({ notice: { tone: "err", text: `This move needs another ${formatUnits(extra)} RISER in your vault. Deposit first, or choose a move that needs no extra stake.` } });
      return false;
    }
    if (!immediate && (!get().chainCommitment || get().chainActive === false || (get().revealsLeft ?? 0) <= (get().pendingCount ?? 0))) {
      set({ notice: { tone: "err", text: "House is preparing the next fairness chain, so this move cannot be revealed yet. Your hand stays as it is." } });
      return false;
    }
    const seed = randomPlayerSeed();
    let commitmentBefore = get().chainCommitment;
    try { commitmentBefore = (await readChainCommitment(house)) ?? commitmentBefore; } catch { /* last good */ }
    const proof: StepProof = {
      account,
      sessionId: session.id,
      step: immediate ? session.step : session.step + 1,
      action,
      arg,
      game: session.game,
      seed: uint256Hex(seed),
      commitmentBefore,
    };
    storeValue(STEP_KEY, proof);
    set({ stepProof: proof });
    const sent = await houseMessage(
      get, set,
      `Confirm this move in your wallet. 0.005 GRAM network fee, unused part returned.${extra > 0n ? ` Another ${formatUnits(extra)} RISER leaves your vault for this move.` : ""}`,
      SESSION_ATTACH,
      beginCell().storeUint(OPCODES.SessionAction, 32).storeUint(action, 8).storeUint(arg, 16).storeUint(seed, 256).endCell(),
      { sleepMs: 1200 },
    );
    if (sent) await get().refreshV4();
    return sent;
  },

  closeAbandoned: async (player) => {
    const who = parseAddress(player ?? get().account);
    if (!who) {
      set({ notice: { tone: "err", text: "Connect a TON wallet first." } });
      return false;
    }
    const sent = await houseMessage(
      get, set,
      "Close this hand as abandoned. The hour to move has passed: mines and a hi-lo streak with a hit pay their cash-out value; other hands, and a streak with no hit yet, forfeit the wager.",
      "0.05",
      beginCell().storeUint(OPCODES.CloseAbandoned, 32).storeAddress(who).endCell(),
      { sleepMs: 2000 },
    );
    if (sent) await get().refreshV4();
    return sent;
  },

  lockRiser: async (amount, days, kind) => {
    const units = parseUnits(amount);
    if (units == null || units <= 0n) {
      set({ notice: { tone: "err", text: "Enter a RISER amount greater than zero." } });
      return false;
    }
    if (kind === "pilgrimage" && units < 1_000_000_000_000_000n) {
      set({ notice: { tone: "err", text: "A pilgrimage locks at least 1,000,000 RISER from your vault." } });
      return false;
    }
    if (get().vaultRaw == null || BigInt(get().vaultRaw as string) < units) {
      set({ notice: { tone: "err", text: `Your vault needs ${formatUnits(units)} RISER for this lock. Deposit first.` } });
      return false;
    }
    const beforeIds = new Set(get().locks.map((row) => row.id));
    const beforeFaith = BigInt(get().faith ?? "0");
    const sent = await houseMessage(
      get, set,
      kind === "pilgrimage"
        ? `Begin the pilgrimage on TON. ${amount} RISER leaves your vault and stays locked for ${days} days; faith is credited to your wallet straight away. There is no early unlock.`
        : `Lock ${amount} RISER from your vault for ${days} days on TON. It cannot come back early; rewards can be claimed while it is locked.`,
      "0.05",
      beginCell().storeUint(kind === "pilgrimage" ? OPCODES.Pilgrimage : OPCODES.Lock, 32).storeCoins(units).storeUint(days, 16).endCell(),
      { sleepMs: 2500 },
    );
    if (!sent) return false;
    // Wallet confirmation only means the message was sent. The house
    // takes a few seconds to take it in, so poll the chain until the
    // new lock (and faith, for a pilgrimage) actually reads back —
    // otherwise the page keeps showing the old "none open / faith 0"
    // and a landed lock looks like a preview.
    set({ notice: { tone: "pending", text: "Sent. Waiting for the house to record your lock on TON…" } });
    for (let i = 0; i < 20; i += 1) {
      await get().refreshV4();
      const fresh = get().locks.find(
        (row) => !beforeIds.has(row.id) && row.kind === (kind === "pilgrimage" ? 1 : 0),
      );
      if (fresh) {
        await get().refresh();
        set({
          notice: {
            tone: "ok",
            text: kind === "pilgrimage"
              ? `Pilgrimage recorded on TON — lock #${fresh.id}, ${formatUnits(BigInt(fresh.amountRaw))} RISER for ${fresh.days} days, faith now ${get().faith ?? fresh.faith}.`
              : `Lock recorded on TON — lock #${fresh.id}, ${formatUnits(BigInt(fresh.amountRaw))} RISER for ${fresh.days} days.`,
          },
        });
        return true;
      }
      if (kind === "pilgrimage" && BigInt(get().faith ?? "0") > beforeFaith) {
        await get().refresh();
        set({ notice: { tone: "ok", text: `Pilgrimage recorded on TON — faith now ${get().faith}.` } });
        return true;
      }
      await sleep(3000);
    }
    set({
      notice: {
        tone: "err",
        text: "Your wallet sent it, but the house has not recorded a new lock after a minute. Check your vault balance covers the amount, then refresh — do not send again until you have checked, or you may lock twice.",
      },
    });
    return false;
  },

  unlockRiser: async (lockId) => {
    if (!/^\d+$/.test(lockId)) return false;
    const sent = await houseMessage(
      get, set,
      "Return this lock's principal to your vault. The term has ended, so the house releases it in full.",
      "0.05",
      beginCell().storeUint(OPCODES.Unlock, 32).storeUint(BigInt(lockId), 64).endCell(),
      { sleepMs: 2500 },
    );
    if (sent) await get().refreshV4();
    return sent;
  },

  claimStaker: async () => {
    const sent = await houseMessage(
      get, set,
      "Claim your staker rewards into your vault. Your locks stay locked and keep earning.",
      "0.05",
      beginCell().storeUint(OPCODES.ClaimStakerRewards, 32).endCell(),
      { sleepMs: 2500 },
    );
    if (sent) await get().refreshV4();
    return sent;
  },

  distributeStaker: async () => {
    const sent = await houseMessage(
      get, set,
      "Share out the staker rewards that built up while no locks were active, across the locks active now.",
      "0.05",
      beginCell().storeUint(OPCODES.DistributeStakerPot, 32).endCell(),
      { sleepMs: 2500 },
    );
    if (sent) await get().refreshV4();
    return sent;
  },

  tithe: async (paidScrolls) => {
    if (!Number.isInteger(paidScrolls) || paidScrolls < TITHE_MIN_PAID || paidScrolls > TITHE_MAX_PAID) {
      set({
        notice: {
          tone: "err",
          text: `A tithe prepays a whole number of scrolls from ${TITHE_MIN_PAID} to ${TITHE_MAX_PAID.toLocaleString()} (0.05 to 10,000 RISER).`,
        },
      });
      return false;
    }
    // The keeper wallet may never enter the lottery (it knows the draw
    // secrets), so scrolls tithed from it could never be spent, moved or
    // refunded. Stop it here instead of stranding them.
    if (sameAddress(get().account, get().keeper)) {
      set({
        notice: {
          tone: "err",
          text: "This is the keeper wallet. It is not allowed to enter the lottery, so scrolls tithed from it could never be used. Connect a different wallet to tithe — nothing was sent.",
        },
      });
      return false;
    }
    await get().refreshV4();
    const cost = BigInt(paidScrolls) * 10_000_000n;
    if (get().vaultRaw == null || BigInt(get().vaultRaw as string) < cost) {
      set({ notice: { tone: "err", text: `Your vault needs ${formatUnits(cost)} RISER for this tithe. Deposit first.` } });
      return false;
    }
    const received = titheReceived(paidScrolls);
    const before = BigInt(get().scrolls ?? "0");
    const sent = await houseMessage(
      get, set,
      `Tithe ${paidScrolls.toLocaleString()} paid scrolls for ${formatUnits(cost)} RISER from your vault, and receive ${received.toLocaleString()} tithe scrolls. The RISER fills the lottery pot straight away. Your scrolls are recorded at the house under your wallet address (they do not appear as a token in your wallet app), they never expire, and they can only be entered in the holy lottery — they cannot be sent to another wallet or refunded. Your wallet also sends 0.05 GRAM for network and house costs; that part is not returned.`,
      "0.05",
      beginCell().storeUint(OPCODES.Tithe, 32).storeUint(BigInt(paidScrolls), 64).endCell(),
      { sleepMs: 2500 },
    );
    if (!sent) return false;
    // Wallet confirmation only means the message was sent. Poll the
    // house until the new scroll balance actually reads back, like the
    // lock flow — one early refresh can still show the old balance and
    // make a landed tithe look lost.
    set({ notice: { tone: "pending", text: "Sent. Waiting for the house to record your tithe scrolls on TON…" } });
    for (let i = 0; i < 20; i += 1) {
      await get().refreshV4();
      const now = BigInt(get().scrolls ?? "0");
      if (now >= before + BigInt(received)) {
        await get().refresh();
        set({
          notice: {
            tone: "ok",
            text: `Tithe recorded on TON — you received ${received.toLocaleString()} scrolls and now hold ${now.toLocaleString()}. Enter them above with the “Tithe scrolls” choice whenever you like; they do not expire.`,
          },
        });
        return true;
      }
      await sleep(3000);
    }
    set({
      notice: {
        tone: "err",
        text: "Your wallet sent it, but the house has not shown the new scrolls after a minute. Refresh and check your tithe scroll balance before sending again, or you may tithe twice.",
      },
    });
    return false;
  },

  lotteryEnter: async (scrolls, mode) => {
    if (!Number.isInteger(scrolls) || scrolls <= 0) {
      set({ notice: { tone: "err", text: "Enter a whole number of scrolls, at least 1." } });
      return false;
    }
    if (!Number.isInteger(mode) || mode < 0 || mode > 3) {
      set({ notice: { tone: "err", text: "Choose how to enter first: pay, burn, faith, or tithe scrolls." } });
      return false;
    }
    if (sameAddress(get().account, get().keeper)) {
      set({
        notice: {
          tone: "err",
          text: "This is the keeper wallet. It knows the draw secrets, so the house does not let it enter the lottery. Connect a different wallet — nothing was sent.",
        },
      });
      return false;
    }
    await get().refreshV4();
    if (get().lottery && get().lottery?.state !== 0) {
      set({ notice: { tone: "err", text: "This round is closed and the draw is queued. Entries open again for the next round." } });
      return false;
    }
    const cost = BigInt(scrolls) * 10_000_000n;
    if ((mode === 0 || mode === 1) && (get().vaultRaw == null || BigInt(get().vaultRaw as string) < cost)) {
      set({ notice: { tone: "err", text: `Your vault needs ${formatUnits(cost)} RISER for ${scrolls} scrolls. Deposit first.` } });
      return false;
    }
    if (mode === 2 && BigInt(get().faith ?? "0") < BigInt(scrolls)) {
      set({ notice: { tone: "err", text: "You do not hold that much faith. A pilgrimage credits faith when it starts." } });
      return false;
    }
    if (mode === 3 && BigInt(get().scrolls ?? "0") < BigInt(scrolls)) {
      set({ notice: { tone: "err", text: "You do not hold that many tithe scrolls. Tithe first, then enter them." } });
      return false;
    }
    const how = [
      `Pay ${formatUnits(cost)} RISER from your vault into the pot`,
      `Burn ${formatUnits(cost)} RISER from your vault — it still counts, and the pot does not rise`,
      `Spend ${scrolls} faith — the pot does not rise`,
      `Enter ${scrolls} of your tithe scrolls — the pot was already filled when you tithed`,
    ][mode];
    const beforeMine = BigInt(get().lottery?.myScrolls ?? "0");
    const beforeRound = get().lottery?.round ?? null;
    const sent = await houseMessage(
      get, set,
      `${how}. Each scroll is one chance in this round's draw, and entered scrolls are used up by the draw — win or lose, they do not come back. Your wallet also sends 0.05 GRAM for network and house costs; that part is not returned.`,
      "0.05",
      beginCell().storeUint(OPCODES.LotteryEnter, 32).storeUint(BigInt(scrolls), 64).storeUint(mode, 8).endCell(),
      { sleepMs: 2500 },
    );
    if (!sent) return false;
    // Poll until the entry reads back from the house (same reason as
    // the tithe/lock flows): one early refresh can miss it.
    set({ notice: { tone: "pending", text: "Sent. Waiting for the house to record your entry on TON…" } });
    for (let i = 0; i < 20; i += 1) {
      await get().refreshV4();
      const lot = get().lottery;
      const mine = BigInt(lot?.myScrolls ?? "0");
      if (lot && beforeRound != null && lot.round !== beforeRound) {
        set({
          notice: {
            tone: "ok",
            text: `That round has already been drawn and round ${lot.round} is open. Check the last-draw line above for the result.`,
          },
        });
        return true;
      }
      if (mine >= beforeMine + BigInt(scrolls)) {
        await get().refresh();
        set({
          notice: {
            tone: "ok",
            text: `Entry recorded on TON — you now hold ${mine.toLocaleString()} scrolls in round ${lot?.round ?? ""}. Tithe scrolls left: ${get().scrolls ?? "reading"}.`,
          },
        });
        return true;
      }
      await sleep(3000);
    }
    set({
      notice: {
        tone: "err",
        text: "Your wallet sent it, but the house has not shown your entry after a minute. Refresh and check your scrolls in this round before sending again, or you may enter twice.",
      },
    });
    return false;
  },

  closeLottery: async () => {
    const sent = await houseMessage(
      get, set,
      "Close this lottery round and queue the draw. The house reveals its next secret, one scroll wins 90% of the pot, and 10% carries into the next round. 0.005 GRAM network fee, unused part returned.",
      SESSION_ATTACH,
      beginCell().storeUint(OPCODES.CloseLottery, 32).endCell(),
      { sleepMs: 2500 },
    );
    if (sent) await get().refreshV4();
    return sent;
  },

  playOnChain: async (table, mark, stake, picks) => {
    const account = get().account;
    const house = houseAddress();
    const game = GAME_IDS[table];
    const choice = encodeChoice(table, mark, picks);
    if (!account || !house || game == null || choice == null) {
      set({ notice: { tone: "err", text: "This round cannot be sent to TON yet. Check the wallet and the house first." } });
      return null;
    }
    const stakeUnits = parseUnits(String(stake));
    if (stakeUnits == null || stakeUnits <= 0n) {
      set({ notice: { tone: "err", text: "Enter a RISER stake greater than zero." } });
      return null;
    }
    if (get().paused) {
      set({ notice: { tone: "err", text: "The house is paused right now — no new rounds until the owner unpauses it. Rounds already pending still settle." } });
      return null;
    }
    if (
      !get().chainCommitment ||
      get().chainActive === false ||
      (get().revealsLeft ?? 0) <= (get().pendingCount ?? 0)
    ) {
      set({
        notice: {
          tone: "err",
          text: "House is preparing the next fairness chain. Live rounds open again as soon as the owner commits it.",
        },
      });
      return null;
    }

    // Your seed for this round, made here in the browser. It mixes
    // with the house reveal, so neither side can steer the result.
    const playerSeed = randomPlayerSeed();

    // Three independent reads before the wallet prompt — in parallel,
    // fast mode, so Play opens the wallet promptly instead of after
    // three sequential retrying reads. The chain head before this
    // round: the reveal must hash back to exactly this, which is how
    // the round is checked afterwards.
    const [beforeRead, commitmentRead, nonceRead] = await Promise.allSettled([
      readLast(account, { fast: true }),
      readChainCommitment(house, { fast: true }),
      readInt(house, "nonce", [], { fast: true }),
    ]);
    const before: bigint | null =
      beforeRead.status === "fulfilled" ? (beforeRead.value?.queryId ?? null) : null;
    const commitmentBefore =
      commitmentRead.status === "fulfilled" && commitmentRead.value
        ? commitmentRead.value
        : get().chainCommitment;
    const nonceBefore: bigint | null =
      nonceRead.status === "fulfilled"
        ? nonceRead.value
        : get().nonce != null
          ? BigInt(get().nonce as string)
          : null;

    const cell = beginCell()
      .storeUint(OPCODES.Play, 32)
      .storeUint(game, 8)
      .storeUint(choice, 16)
      .storeCoins(stakeUnits)
      .storeUint(picksMask(picks), 64)
      .storeUint(playerSeed, 256)
      .endCell();

    set({
      notice: {
        tone: "pending",
        text: `Confirm the round in your wallet: ${formatUnits(stakeUnits)} RISER stake from your vault. 0.005 GRAM network fee, unused part returned. Your wallet preview shows only the house and that fee — the stake moves inside the house.`,
      },
    });
    try {
      await sendMessage(HOUSE_ADDRESS, PLAY_ATTACH, cell);
    } catch (error) {
      set({ notice: { tone: "err", text: failText(error) } });
      return null;
    }

    const sentAt = Date.now();
    const pending: PendingRound = {
      account,
      queryId: null,
      deadline: Math.floor(sentAt / 1000) + REVEAL_TIMEOUT_SECONDS,
      playerSeed: uint256Hex(playerSeed),
      commitmentBefore,
      table,
      stake,
      maxPayout: null,
      sentAt,
    };
    storeValue(PENDING_KEY, pending);
    set({
      pendingRound: pending,
      notice: {
        tone: "pending",
        text: "Sent to TON. Waiting for the house reveal — usually under 10 seconds.",
      },
    });

    // Poll for the settlement. The keeper normally reveals within
    // seconds; if the deadline passes with no reveal, the round can
    // be claimed at its maximum payout and this watcher keeps
    // listening a little past the deadline for that claim to land.
    //
    // Latency shape (this loop is what stops the rolling animation):
    // first look after ~1.5s, then every ~1.2s while the round is
    // young, backing off if it drags. Each look is parallel fast
    // reads (commitment + lastOf + round-number discovery), never
    // sequential retrying reads — the old loop slept 3s, then made
    // 2–4 sequential reads with retry backoff, so a settled round
    // could sit unseen for 5s+ while the table kept rolling.
    const watchUntil = sentAt + (REVEAL_TIMEOUT_SECONDS + 180) * 1000;
    // The commitment advances with every reveal ahead of this round,
    // so keep the latest one seen while waiting: the last value
    // before this round settles is the one its reveal must hash to.
    let latestCommitment = commitmentBefore;
    let lastWalkAt = 0;
    while (Date.now() < watchUntil) {
      const elapsedMs = Date.now() - sentAt;
      await sleep(elapsedMs < 1500 ? 1500 - elapsedMs : elapsedMs < 30000 ? 1200 : elapsedMs < 120000 ? 2500 : 5000);
      try {
        const current = get().pendingRound;
        const discoverId =
          current && current.queryId == null && nonceBefore != null ? nonceBefore + 1n : null;
        const [seen, last, discovered] = await Promise.all([
          readChainCommitment(house, { fast: true }).catch(() => null),
          readLast(account, { fast: true }).catch(() => null),
          discoverId != null
            ? readPending(discoverId, { fast: true }).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (seen) latestCommitment = seen;
        // Find our round number and its true deadline, once. Usually
        // it is simply nonceBefore + 1 (checked above, in parallel).
        // If that entry is someone else's, or ours still has not been
        // found after 10s, walk the issued range like before.
        if (current && current.queryId == null && nonceBefore != null) {
          const adopt = (id: bigint, found: NonNullable<typeof discovered>) => {
            const updated: PendingRound = {
              ...current,
              queryId: id.toString(),
              deadline: found.deadline ?? current.deadline,
              maxPayout: formatUnits(found.maxPayout),
            };
            storeValue(PENDING_KEY, updated);
            set({ pendingRound: updated });
          };
          const isOurs = (found: NonNullable<typeof discovered>) =>
            found.playerSeed === playerSeed ||
            (found.playerSeed == null && sameAddress(found.player, account));
          if (discovered && discoverId != null && isOurs(discovered)) {
            adopt(discoverId, discovered);
          } else if (
            (discovered != null || Date.now() - sentAt > 10000) &&
            Date.now() - lastWalkAt > 5000
          ) {
            lastWalkAt = Date.now();
            const nonceNow = await readInt(house, "nonce", [], { fast: true }).catch(
              () => nonceBefore,
            );
            for (let id = nonceBefore + 1n; id <= nonceNow && id <= nonceBefore + 10n; id += 1n) {
              if (id === discoverId) continue;
              const found = await readPending(id, { fast: true }).catch(() => null);
              if (found && isOurs(found)) {
                adopt(id, found);
                break;
              }
            }
          }
        }
        // Ours only if the seed the house settled with is the seed
        // this browser sent. A reader returning a different seed (with
        // a matching beta/reveal of its own invention) must not be
        // adopted as this round's proof.
        const ours =
          last != null &&
          (before == null || last.queryId !== before) &&
          last.playerSeed === playerSeed;
        if (last && ours) {
          const timedOut = last.timedOut;
          const revealHex =
            last.reveal != null && last.reveal !== 0n ? uint256Hex(last.reveal) : null;
          const expectedCommitment =
            last.reveal != null && last.reveal !== 0n ? chainHashHex(last.reveal) : null;
          const verification: RoundVerification = {
            queryId: last.queryId.toString(),
            // A commitment read after the reveal already equals the
            // reveal itself; that is "not captured", not a mismatch.
            commitmentBefore:
              expectedCommitment != null &&
              (latestCommitment === expectedCommitment ||
                commitmentBefore === expectedCommitment)
                ? expectedCommitment
                : latestCommitment === revealHex
                  ? null
                  : latestCommitment,
            reveal: revealHex,
            playerSeed: uint256Hex(playerSeed),
            beta: uint256Hex(last.beta),
            payout: formatUnits(last.payout),
            player: account,
            game: Number(last.game),
            choice: Number(last.choice),
            timedOut,
          };
          storeValue(VERIFY_KEY, verification);
          storeValue(PENDING_KEY, null);
          set({ pendingRound: null, lastVerification: verification });
          const payout = Number(formatUnits(last.payout));
          const shown = timedOut ? null : showFromBeta(table, mark, stake, picks, last.beta);
          set({
            notice: {
              tone: "ok",
              text: timedOut
                ? `House didn't reveal in time, so the round paid its maximum. Payout ${formatUnits(last.payout)} RISER returned to your vault.`
                : `Settled on TON. Payout ${formatUnits(last.payout)} RISER returned to your vault.`,
            },
          });
          // Return the result NOW so the table stops rolling and
          // shows it. Balances refresh in the background — awaiting
          // the full desk refresh (a dozen sequential reads) here
          // kept the animation spinning seconds after settlement.
          void get().refresh();
          if (shown) return applyChainPayout(shown, payout);
          return {
            stake,
            result: timedOut ? "Maximum payout — house did not reveal" : "Settled on TON",
            payout,
            tone: payout > stake ? "gain" : payout === stake ? "push" : "loss",
          };
        }
      } catch {
        /* keep waiting; a single failed read does not settle anything */
      }
    }
    set({
      notice: {
        tone: "err",
        text: "House didn't reveal in time — claim max payout with the button on this table. Your stake and the maximum payout stay set aside in the house until you claim.",
      },
    });
    await get().refresh();
    return null;
  },
}));

async function houseMessage(
  get: () => FloorState,
  set: (partial: Partial<FloorState>) => void,
  label: string,
  tonAmount: string,
  cell: Cell,
  opts: { sleepMs?: number } = {},
): Promise<boolean> {
  if (!get().account) {
    set({ notice: { tone: "err", text: "Connect a TON wallet first." } });
    return false;
  }
  if (!houseAddress()) {
    set({ notice: { tone: "err", text: "The house is not deployed on TON yet, so there is nowhere to send this." } });
    return false;
  }
  set({ notice: { tone: "pending", text: `${label} Confirm it in your wallet.` } });
  try {
    await sendMessage(HOUSE_ADDRESS, tonAmount, cell);
    set({
      notice: {
        tone: "ok",
        text: "Sent to TON. Balances refresh in a few seconds, once the house has taken it in.",
      },
    });
    await sleep(opts.sleepMs ?? 4000);
    await get().refresh();
    return true;
  } catch (error) {
    set({ notice: { tone: "err", text: failText(error) } });
    return false;
  }
}

async function jettonMove(
  get: () => FloorState,
  set: (partial: Partial<FloorState>) => void,
  amount: string,
  tag: number,
  label: string,
) {
  const account = get().account;
  const token = get().token;
  const units = parseUnits(amount);
  if (units == null || units <= 0n) {
    set({ notice: { tone: "err", text: "Enter a RISER amount greater than zero." } });
    return;
  }
  if (!account) {
    set({ notice: { tone: "err", text: "Connect a TON wallet first." } });
    return;
  }
  if (!houseAddress()) {
    set({ notice: { tone: "err", text: "The house is not deployed on TON yet, so RISER cannot move yet." } });
    return;
  }
  if (!token) {
    set({ notice: { tone: "err", text: "RISER is not set on the house yet, so RISER cannot move yet." } });
    return;
  }
  set({ notice: { tone: "pending", text: `${label} Confirming the RISER token and your jetton wallet with two independent readers.` } });
  try {
    // Signing-time trust: the token this transfer moves and the
    // jetton wallet it is sent to both come from network reads. A
    // single lying reader could name a different token (or point at
    // your wallet for a more valuable jetton) and the wallet prompt
    // would carry that substitution. So: house config from both
    // readers agreeing, the pinned token when one is set, the wallet
    // derived from that token by both readers, and that wallet's own
    // data confirming it belongs to you and to this token.
    const config = await readHouseConfigVerified();
    if (!config.token || !sameAddress(config.token, token)) {
      throw new Error("The RISER token on the house could not be confirmed just now, so nothing was sent. Refresh and try again.");
    }
    if (RISER_TOKEN_ADDRESS && !sameAddress(config.token, RISER_TOKEN_ADDRESS)) {
      throw new Error("The token set on the house is not the RISER token this site is pinned to, so nothing was sent. Do not deposit until the house token is checked.");
    }
    const wallet = await jettonWalletOf(config.token, account, true);
    if (!wallet) throw new Error("Your RISER jetton wallet could not be found from the token address.");
    const walletAddress = parseAddress(wallet);
    if (!walletAddress) throw new Error("Your RISER jetton wallet could not be read, so nothing was sent.");
    let walletData: StackValue[];
    try {
      walletData = await runGetterVerified(walletAddress, "get_wallet_data");
    } catch {
      throw new Error("Your RISER jetton wallet could not be confirmed by two readers. Check this wallet actually holds RISER, then try again — nothing was sent.");
    }
    const walletOwner = stackAddresses(walletData)[0];
    const walletMaster = stackAddresses(walletData)[1];
    if (
      !walletOwner ||
      !walletMaster ||
      !sameAddress(walletOwner.toRawString(), account) ||
      !sameAddress(walletMaster.toRawString(), config.token)
    ) {
      throw new Error("That jetton wallet does not belong to you and the RISER token, so nothing was sent. Do not sign a transfer from it.");
    }
    const forwardPayload = beginCell().storeUint(tag, 32).endCell();
    const cell = beginCell()
      .storeUint(OPCODES.JettonTransfer, 32)
      .storeUint(BigInt(Date.now()), 64)
      .storeCoins(units)
      .storeAddress(Address.parse(HOUSE_ADDRESS))
      .storeAddress(Address.parse(account))
      .storeMaybeRef(null)
      .storeCoins(parseUnits("0.05") ?? 0n)
      .storeMaybeRef(forwardPayload)
      .endCell();
    set({
      notice: {
        tone: "pending",
        text: `${label} ${formatUnits(units)} RISER to the house. Confirm it in your wallet — check the wallet preview names RISER and this amount. It carries 0.15 TON for gas, and 0.05 TON is forwarded to the house.`,
      },
    });
    await sendMessage(wallet, "0.15", cell);
    set({
      notice: {
        tone: "ok",
        text: "Sent to TON. Balances refresh in a few seconds, once the house has taken it in.",
      },
    });
    await sleep(4000);
    await get().refresh();
  } catch (error) {
    set({ notice: { tone: "err", text: failText(error) } });
  }
}
