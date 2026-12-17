import { create } from "zustand";

export type Term = 7 | 30 | 90;

export type SeatLock = {
  id: string;
  account: string;
  kind: "stake" | "pilgrimage";
  amount: number;
  days: Term;
  weight: number;
  faith: number;
  started: number;
  unlocks: number;
};

type SeatState = {
  locks: SeatLock[];
  spent: { account: string; faith: number; at: number }[];
  lockStake: (account: string, amount: number, days: Term) => string | null;
  beginPilgrimage: (account: string, amount: number, days: Term) => string | null;
  claim: (id: string) => string | null;
  spendFaith: (account: string, faith: number) => string | null;
};

const KEY = "covenant-seat-v1";

const WEIGHT: Record<Term, number> = { 7: 1, 30: 1.5, 90: 2 };
const FAITH: Record<Term, number> = { 7: 20, 30: 60, 90: 150 };

function load(): Pick<SeatState, "locks" | "spent"> {
  if (typeof localStorage === "undefined") return { locks: [], spent: [] };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { locks: [], spent: [] };
    const parsed = JSON.parse(raw) as Pick<SeatState, "locks" | "spent">;
    return { locks: parsed.locks ?? [], spent: parsed.spent ?? [] };
  } catch {
    return { locks: [], spent: [] };
  }
}

function save(locks: SeatLock[], spent: SeatState["spent"]) {
  localStorage.setItem(KEY, JSON.stringify({ locks, spent }));
}

export function faithFor(amount: number, days: Term) {
  return (amount / 1_000_000) * FAITH[days];
}

export function useSeat() {
  return useSeatStore();
}

export const useSeatStore = create<SeatState>((set, get) => ({
  ...load(),

  lockStake: (account, amount, days) => {
    if (!account) return "Connect a wallet first.";
    if (!(amount > 0)) return "Enter the RISER to lock.";
    const row: SeatLock = {
      id: crypto.randomUUID(),
      account: account.toLowerCase(),
      kind: "stake",
      amount,
      days,
      weight: WEIGHT[days],
      faith: 0,
      started: Date.now(),
      unlocks: Date.now() + days * 86_400_000,
    };
    const locks = [...get().locks, row];
    set({ locks });
    save(locks, get().spent);
    return null;
  },

  beginPilgrimage: (account, amount, days) => {
    if (!account) return "Connect a wallet first.";
    if (amount < 1_000_000) return "A pilgrimage locks at least 1,000,000 RISER.";
    const faith = faithFor(amount, days);
    const row: SeatLock = {
      id: crypto.randomUUID(),
      account: account.toLowerCase(),
      kind: "pilgrimage",
      amount,
      days,
      weight: 0,
      faith,
      started: Date.now(),
      unlocks: Date.now() + days * 86_400_000,
    };
    const locks = [...get().locks, row];
    set({ locks });
    save(locks, get().spent);
    return null;
  },

  claim: (id) => {
    const row = get().locks.find((lock) => lock.id === id);
    if (!row) return "That lock is gone.";
    if (Date.now() < row.unlocks) return "Early claim reverts. The RISER stays locked until the term ends.";
    const locks = get().locks.filter((lock) => lock.id !== id);
    set({ locks });
    save(locks, get().spent);
    return null;
  },

  spendFaith: (account, faith) => {
    if (!account) return "Connect a wallet first.";
    if (!(faith > 0)) return "Enter the faith to spend.";
    const have = faithBalance(get().locks, get().spent, account);
    if (faith > have) return "Not enough faith.";
    const spent = [...get().spent, { account: account.toLowerCase(), faith, at: Date.now() }];
    set({ spent });
    save(get().locks, spent);
    return null;
  },
}));

export function faithBalance(locks: SeatLock[], spent: { account: string; faith: number }[], account: string | null) {
  if (!account) return 0;
  const key = account.toLowerCase();
  const earned = locks
    .filter((lock) => lock.account === key && lock.kind === "pilgrimage")
    .reduce((sum, lock) => sum + lock.faith, 0);
  const used = spent.filter((row) => row.account === key).reduce((sum, row) => sum + row.faith, 0);
  return earned - used;
}

export function formatWhen(ms: number) {
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
