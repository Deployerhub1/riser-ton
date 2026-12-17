import { create } from "zustand";
import { Address, beginCell, type Cell, type TupleItem } from "@ton/core";
import { TonClient } from "@ton/ton";
import type { useTonConnectUI } from "@tonconnect/ui-react";
import {
  encodeChoice,
  FORTUNA_ADDRESS,
  friendlyAddress,
  GAME_IDS,
  HOUSE_ADDRESS,
  NETWORK,
  OPCODES,
  parseAddress,
  picksMask,
  RISER_DECIMALS,
  TONCENTER_ENDPOINT,
} from "@/lib/chain";
import type { TableId } from "@/data/tables";
import { applyChainPayout, showFromBeta, type Show } from "@/lib/play";

type TonConnectUI = ReturnType<typeof useTonConnectUI>[0];

export type Notice = { tone: "idle" | "pending" | "ok" | "err"; text: string };
export type HouseRead = "reading" | "live" | "unread" | "not-deployed";

export type LastRound = {
  queryId: bigint;
  payout: bigint;
  beta: bigint;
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
  fortuna: string | null;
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
  reclaim: (queryId: string) => Promise<void>;
  playOnChain: (
    table: TableId,
    mark: string,
    stake: number,
    picks: number[],
  ) => Promise<Show | null>;
  /** Called by the TonConnect bridge when the connected wallet changes. */
  syncWallet: (rawAddress: string | null) => void;
};

const client = new TonClient({ endpoint: TONCENTER_ENDPOINT });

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

type TupleReaderLike = { items?: TupleItem[] };

function tupleItems(stack: unknown): TupleItem[] {
  const items = (stack as TupleReaderLike)?.items;
  return Array.isArray(items) ? items : [];
}

function intItems(items: TupleItem[]): bigint[] {
  const out: bigint[] = [];
  for (const item of items) {
    if (item.type === "int") out.push(item.value);
    else if (item.type === "tuple") out.push(...intItems(item.items));
  }
  return out;
}

function addressItems(items: TupleItem[]): (Address | null)[] {
  const out: (Address | null)[] = [];
  for (const item of items) {
    if (item.type === "null") out.push(null);
    else if (item.type === "slice" || item.type === "builder") {
      try {
        out.push(item.cell.beginParse().loadAddress());
      } catch {
        out.push(null);
      }
    } else if (item.type === "tuple") out.push(...addressItems(item.items));
  }
  return out;
}

async function runGetter(
  address: Address,
  method: string,
  args: TupleItem[] = [],
): Promise<TupleItem[]> {
  const result = await client.runMethod(address, method, args);
  return tupleItems(result.stack);
}

async function readInt(address: Address, method: string, args: TupleItem[] = []) {
  const ints = intItems(await runGetter(address, method, args));
  if (!ints.length) throw new Error(`The house did not answer ${method}.`);
  return ints[0];
}

async function readAddress(address: Address, method: string) {
  const addresses = addressItems(await runGetter(address, method));
  if (!addresses.length) throw new Error(`The house did not answer ${method}.`);
  return addresses[0];
}

function addressArg(address: Address): TupleItem {
  return { type: "slice", cell: beginCell().storeAddress(address).endCell() };
}

/** The jetton wallet that belongs to an owner, asked from the token master. */
export async function jettonWalletOf(tokenMaster: string, owner: string): Promise<string | null> {
  const master = parseAddress(tokenMaster);
  const ownerAddress = parseAddress(owner);
  if (!master || !ownerAddress) return null;
  const items = await runGetter(master, "get_wallet_address", [addressArg(ownerAddress)]);
  const wallet = addressItems(items)[0];
  return wallet ? friendlyAddress(wallet) : null;
}

async function jettonBalance(wallet: string): Promise<bigint> {
  const address = parseAddress(wallet);
  if (!address) throw new Error("That jetton wallet address does not read.");
  return readInt(address, "get_wallet_data");
}

/**
 * The last settled round for a player. The house answers exactly:
 * (found, queryId, beta, game, choice, stake, payout, multX100) — see
 * CovenantHouse.tolk `lastOf`. Payout is in the smallest RISER units.
 */
export async function readLast(account: string): Promise<LastRound | null> {
  const house = houseAddress();
  const player = parseAddress(account);
  if (!house || !player) return null;
  const ints = intItems(await runGetter(house, "lastOf", [addressArg(player)]));
  if (ints.length < 8 || ints[0] === 0n) return null;
  return { queryId: ints[1], beta: ints[2], payout: ints[6] };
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
    validUntil: Math.floor(Date.now() / 1000) + 600,
    network: NETWORK === "testnet" ? "-3" : "-239",
    from: tonConnectUI.account?.address,
    messages: [{ address: to, amount: nano.toString(), payload: payloadBase64(cell) }],
  });
}

function sleep(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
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
  fortuna: FORTUNA_ADDRESS,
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

    if (!house) {
      const next: Partial<FloorState> = {
        houseRead: "not-deployed",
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
        houseJettonWallet: null,
        vault: null,
        vaultRaw: null,
        walletRiser: null,
      };
      if (account) {
        try {
          const balance = await client.getBalance(Address.parse(account));
          next.ton = formatUnits(balance);
        } catch {
          next.ton = null;
        }
      }
      set(next);
      return;
    }

    try {
      const [bank, reserved, burned, nonce, stakerPot, buyback, dead, token, owner] = await Promise.all([
        readInt(house, "bank"),
        readInt(house, "reserved"),
        readInt(house, "burned"),
        readInt(house, "nonce"),
        readInt(house, "stakerPot"),
        readInt(house, "buybackBalance"),
        readAddress(house, "deadWallet"),
        readAddress(house, "token"),
        readAddress(house, "owner"),
      ]);
      const next: Partial<FloorState> = {
        bank: formatUnits(bank),
        reserved: formatUnits(reserved),
        burned: formatUnits(burned),
        nonce: nonce.toString(),
        stakerPot: formatUnits(stakerPot),
        buyback: formatUnits(buyback),
        dead: dead ? friendlyAddress(dead) : null,
        token: token ? friendlyAddress(token) : null,
        owner: owner ? friendlyAddress(owner) : null,
        houseRead: "live",
      };
      // These two are shown when the house answers them. Fortuna falls
      // back to the known deployment for this network, never to a guess
      // about balances.
      try {
        const fortuna = await readAddress(house, "fortuna");
        next.fortuna = fortuna ? friendlyAddress(fortuna) : FORTUNA_ADDRESS;
      } catch {
        next.fortuna = FORTUNA_ADDRESS;
      }
      try {
        const wallet = await readAddress(house, "houseJettonWallet");
        next.houseJettonWallet = wallet ? friendlyAddress(wallet) : null;
      } catch {
        next.houseJettonWallet = null;
      }

      try {
        next.houseTon = formatUnits(await client.getBalance(house));
      } catch {
        next.houseTon = null;
      }

      if (account) {
        try {
          const balance = await client.getBalance(Address.parse(account));
          next.ton = formatUnits(balance);
        } catch {
          next.ton = null;
        }
        try {
          const vault = await readInt(house, "vaultOf", [addressArg(Address.parse(account))]);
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
      set({
        houseRead: "unread",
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
        houseJettonWallet: null,
        vault: null,
        vaultRaw: null,
      });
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
    await houseMessage(
      get,
      set,
      "Set the house jetton wallet.",
      "0.05",
      beginCell().storeUint(OPCODES.SetHouseJettonWallet, 32).storeAddress(address).endCell(),
    );
  },

  reclaim: async (queryId) => {
    const text = queryId.trim();
    if (!/^\d+$/.test(text)) {
      set({ notice: { tone: "err", text: "Enter the round number you want to reclaim." } });
      return;
    }
    await houseMessage(
      get,
      set,
      "Reclaim that round. If Fortuna never answered, the stake returns to your vault.",
      "0.1",
      beginCell().storeUint(OPCODES.Reclaim, 32).storeUint(BigInt(text), 64).endCell(),
    );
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

    let before: bigint | null = null;
    try {
      before = (await readLast(account))?.queryId ?? null;
    } catch {
      before = null;
    }

    const cell = beginCell()
      .storeUint(OPCODES.Play, 32)
      .storeUint(game, 8)
      .storeUint(choice, 16)
      .storeCoins(stakeUnits)
      .storeUint(picksMask(picks), 64)
      .endCell();

    set({
      notice: {
        tone: "pending",
        text: "Confirm the round in your wallet. It carries 0.35 TON for the Fortuna VRF fee, the answer, and a small reserve.",
      },
    });
    try {
      await sendMessage(HOUSE_ADDRESS, "0.35", cell);
    } catch (error) {
      set({ notice: { tone: "err", text: failText(error) } });
      return null;
    }

    set({ notice: { tone: "pending", text: "Waiting for Fortuna VRF…" } });
    const deadline = Date.now() + 3 * 60_000;
    while (Date.now() < deadline) {
      await sleep(3000);
      try {
        const last = await readLast(account);
        if (last && last.beta !== 0n && (before == null || last.queryId !== before)) {
          const payout = Number(formatUnits(last.payout));
          const shown = showFromBeta(table, mark, stake, picks, last.beta);
          await get().refresh();
          set({
            notice: {
              tone: "ok",
              text: `Settled on TON. Payout ${formatUnits(last.payout)} RISER returned to your vault.`,
            },
          });
          if (shown) return applyChainPayout(shown, payout);
          return {
            stake,
            result: "Settled on TON",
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
        text: "Fortuna has not answered yet, so no result is shown. Your stake stays with the house until the round settles, and you can reclaim it from the wallet page if it never lands.",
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
) {
  if (!get().account) {
    set({ notice: { tone: "err", text: "Connect a TON wallet first." } });
    return;
  }
  if (!houseAddress()) {
    set({ notice: { tone: "err", text: "The house is not deployed on TON yet, so there is nowhere to send this." } });
    return;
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
  } catch (error) {
    set({ notice: { tone: "err", text: failText(error) } });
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
