import { create } from "zustand";
import { Address, beginCell, Dictionary, type Cell } from "@ton/core";
import { readAccount, runGetter, stackAddresses, stackInts, type StackValue } from "@/lib/reads";
import type { useTonConnectUI } from "@tonconnect/ui-react";
import {
  encodeChoice,
  friendlyAddress,
  GAME_IDS,
  HOUSE_ADDRESS,
  NETWORK,
  OPCODES,
  OWNER_ADDRESS,
  PLAY_ATTACH,
  REVEAL_TIMEOUT_SECONDS,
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
  /** Rounds waiting for a reveal; each one reserves a chain link. */
  pendingCount: number | null;
  deadPending: string | null;
  pendingRound: PendingRound | null;
  lastVerification: RoundVerification | null;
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
  timeoutSettle: (queryId: string) => Promise<void>;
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

function failText(error: unknown) {
  if (error instanceof Error && error.message) {
    if (/reject|declin|cancel/i.test(error.message)) {
      return "The wallet did not approve it, so nothing was sent.";
    }
    return error.message.length > 180 ? `${error.message.slice(0, 180)}…` : error.message;
  }
  return "That did not go through. Nothing was marked complete.";
}

/* ------------------------------------------------------------------ */
/* Reading the house                                                   */
/* ------------------------------------------------------------------ */

async function readInt(address: Address, method: string, args: (Address | bigint)[] = []) {
  const ints = stackInts(await runGetter(address, method, args));
  if (!ints.length) throw new Error(`The house did not answer ${method}.`);
  return ints[0];
}

/** The jetton wallet that belongs to an owner, asked from the token master. */
export async function jettonWalletOf(tokenMaster: string, owner: string): Promise<string | null> {
  const master = parseAddress(tokenMaster);
  const ownerAddress = parseAddress(owner);
  if (!master || !ownerAddress) return null;
  const wallet = stackAddresses(await runGetter(master, "get_wallet_address", [ownerAddress]))[0];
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
    stack = await runGetter(address, "get_jetton_data");
  } catch {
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
export async function readLast(account: string): Promise<LastRound | null> {
  const house = houseAddress();
  const player = parseAddress(account);
  if (!house || !player) return null;
  const ints = stackInts(await runGetter(house, "lastOf", [player]));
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
};

/**
 * One round still waiting for its reveal, by round number. The house
 * answers exactly: (found, player, stake, game, choice, deadline,
 * playerSeed, attached, maxPayout, linkIndex) — `pendingOf`.
 */
export async function readPending(queryId: bigint): Promise<PendingRead | null> {
  const house = houseAddress();
  if (!house) return null;
  const stack = await runGetter(house, "pendingOf", [queryId]);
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
  };
}

/** The fairness chain head right now, hex, or null when none is committed. */
async function readChainCommitment(house: Address): Promise<string | null> {
  const ints = stackInts(await runGetter(house, "chainCommitment"));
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

/* Pending round + last verification survive a reload on this device. */
const PENDING_KEY = "riser.pendingRound";
const VERIFY_KEY = "riser.lastVerification";

function loadStored<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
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

async function sendMessage(to: string, tonAmount: string, cell: Cell) {
  if (!tonConnectUI) throw new Error("The wallet connection is still opening. Try again in a moment.");
  const nano = parseUnits(tonAmount);
  if (nano == null) throw new Error("That TON amount does not read.");
  await tonConnectUI.sendTransaction({
    validUntil: Math.floor(Date.now() / 1000) + 300,
    network: NETWORK === "testnet" ? "-3" : "-239",
    from: tonConnectUI.account?.address,
    messages: [{ address: to, amount: nano.toString(), payload: payloadBase64(cell) }],
  });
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
  pendingCount: null,
  deadPending: null,
  pendingRound: loadStored<PendingRound>(PENDING_KEY),
  lastVerification: loadStored<RoundVerification>(VERIFY_KEY),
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
      pendingCount: null,
      deadPending: null,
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
      // nextCommitment, nextReveals, pendingCount, headNonce).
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
      "Take RISER out of the house bank into your wallet. Money set aside for rounds still playing stays in the bank.",
      "0.2",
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
      "Take TON out of the house into your wallet. At least 0.1 TON always stays in the house for gas.",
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
      "Withdraw from the vault to your wallet.",
      "0.2",
      beginCell().storeUint(OPCODES.Withdraw, 32).storeCoins(units).endCell(),
    );
  },

  setToken: async (token) => {
    const address = parseAddress(token);
    if (!address) {
      set({ notice: { tone: "err", text: "That is not a TON address. Paste the full RISER jetton address." } });
      return;
    }
    const forbidden = forbiddenConfigAddress(address, get().account, get().keeper);
    if (forbidden) {
      set({
        notice: {
          tone: "err",
          text: `That is ${forbidden}, not the RISER jetton. Paste the jetton master address — nothing was sent.`,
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
    await houseMessage(
      get,
      set,
      "Set the RISER jetton address on the house.",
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
    await houseMessage(
      get,
      set,
      "Set the dead wallet.",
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
    const token = get().token;
    if (token && HOUSE_ADDRESS) {
      set({ notice: { tone: "pending", text: "Checking that wallet against the RISER token…" } });
      try {
        const expected = await jettonWalletOf(token, HOUSE_ADDRESS);
        if (!expected || !sameAddress(address.toRawString(), expected)) {
          set({
            notice: {
              tone: "err",
              text: "That is not the house jetton wallet the RISER token reports. Use “Read it from the token” and set exactly what it fills in — nothing was sent.",
            },
          });
          return;
        }
      } catch {
        set({
          notice: {
            tone: "err",
            text: "The RISER token could not be read just now, so the wallet was not set. Try again in a few seconds.",
          },
        });
        return;
      }
    }
    await houseMessage(
      get,
      set,
      "Set the house jetton wallet.",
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
    await houseMessage(
      get,
      set,
      "Set the keeper wallet. The keeper reveals the house secret for each round, so only set a wallet you control.",
      "0.05",
      beginCell().storeUint(OPCODES.SetKeeper, 32).storeAddress(address).endCell(),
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
      "Claim the maximum payout for that round. The house did not reveal in time, so the round pays its maximum into the vault.",
      PLAY_ATTACH,
      beginCell().storeUint(OPCODES.TimeoutSettle, 32).storeUint(BigInt(text), 64).endCell(),
    );
    // When this round is the one on screen, the play watcher is
    // already polling and will show the settlement. Otherwise watch
    // briefly here so the claim still lands on screen.
    if (!sent || !account || get().pendingRound?.queryId === text) return;
    for (let i = 0; i < 20; i += 1) {
      await sleep(3000);
      try {
        const last = await readLast(account);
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
          await get().refresh();
          return;
        }
      } catch {
        /* keep watching; one failed read settles nothing */
      }
    }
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
    if (
      !get().chainCommitment ||
      get().chainActive === false ||
      (get().revealsLeft ?? 0) <= (get().pendingCount ?? 0)
    ) {
      set({
        notice: {
          tone: "err",
          text: "House is preparing the next fairness chain. Live rounds open again as soon as it is committed.",
        },
      });
      return null;
    }

    // Your seed for this round, made here in the browser. It mixes
    // with the house reveal, so neither side can steer the result.
    const playerSeed = randomPlayerSeed();

    let before: bigint | null = null;
    try {
      before = (await readLast(account))?.queryId ?? null;
    } catch {
      before = null;
    }
    // The chain head before this round: the reveal must hash back to
    // exactly this, which is how the round is checked afterwards.
    let commitmentBefore = get().chainCommitment;
    try {
      commitmentBefore = (await readChainCommitment(house)) ?? commitmentBefore;
    } catch {
      /* the last good read stands */
    }
    let nonceBefore: bigint | null = null;
    try {
      nonceBefore = await readInt(house, "nonce");
    } catch {
      nonceBefore = get().nonce != null ? BigInt(get().nonce as string) : null;
    }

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
        text: "Confirm the round in your wallet. 0.005 GRAM network fee, unused part returned. The stake itself comes out of your vault in RISER.",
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
      notice: { tone: "pending", text: "Waiting for the house reveal…" },
    });

    // Poll for the settlement. The keeper normally reveals within
    // seconds; if the deadline passes with no reveal, the round can
    // be claimed at its maximum payout and this watcher keeps
    // listening a little past the deadline for that claim to land.
    const watchUntil = sentAt + (REVEAL_TIMEOUT_SECONDS + 180) * 1000;
    // The commitment advances with every reveal ahead of this round,
    // so keep the latest one seen while waiting: the last value
    // before this round settles is the one its reveal must hash to.
    let latestCommitment = commitmentBefore;
    while (Date.now() < watchUntil) {
      await sleep(3000);
      try {
        const seen = await readChainCommitment(house).catch(() => null);
        if (seen) latestCommitment = seen;
        // Find our round number and its true deadline, once.
        const current = get().pendingRound;
        if (current && current.queryId == null && nonceBefore != null) {
          const nonceNow = await readInt(house, "nonce").catch(() => nonceBefore);
          for (let id = nonceBefore + 1n; id <= nonceNow && id <= nonceBefore + 10n; id += 1n) {
            const found = await readPending(id).catch(() => null);
            if (
              found &&
              (found.playerSeed === playerSeed ||
                (found.playerSeed == null && sameAddress(found.player, account)))
            ) {
              const updated: PendingRound = {
                ...current,
                queryId: id.toString(),
                deadline: found.deadline ?? current.deadline,
                maxPayout: formatUnits(found.maxPayout),
              };
              storeValue(PENDING_KEY, updated);
              set({ pendingRound: updated });
              break;
            }
          }
        }

        const last = await readLast(account);
        const ours =
          last != null &&
          (before == null || last.queryId !== before) &&
          (last.playerSeed == null ||
            last.playerSeed === playerSeed ||
            get().pendingRound?.queryId === last.queryId.toString());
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
            playerSeed: uint256Hex(last.playerSeed ?? playerSeed),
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
          await get().refresh();
          set({
            notice: {
              tone: "ok",
              text: timedOut
                ? `House didn't reveal in time, so the round paid its maximum. Payout ${formatUnits(last.payout)} RISER returned to your vault.`
                : `Settled on TON. Payout ${formatUnits(last.payout)} RISER returned to your vault.`,
            },
          });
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
    await sleep(4000);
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
  set({ notice: { tone: "pending", text: `${label} Finding your RISER jetton wallet.` } });
  try {
    const wallet = await jettonWalletOf(token, account);
    if (!wallet) throw new Error("Your RISER jetton wallet could not be found from the token address.");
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
        text: `${label} Confirm it in your wallet. It carries 0.15 TON for gas, and 0.05 TON is forwarded to the house.`,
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
