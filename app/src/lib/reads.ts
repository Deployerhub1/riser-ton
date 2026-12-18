import { Address, beginCell, Cell } from "@ton/core";
import { NETWORK } from "@/lib/chain";

/**
 * Robust read-only chain access.
 *
 * Why this exists: the house refresh used to fire nine toncenter getter
 * calls at once with no timeout and no retry. One rate-limited or slow
 * answer failed the whole batch, the store marked the house "unread",
 * and the UI then showed "Not deployed yet" for a house that was live
 * on-chain. Reads now:
 *   1. check the account state first, so "not deployed" is only ever
 *      said when the account really is uninitialized/nonexist;
 *   2. use the single `houseData` getter instead of nine calls;
 *   3. time out per call, retry with backoff, and fall back from
 *      toncenter to TonAPI when the primary keeps failing.
 */

export type StackValue =
  | { kind: "int"; value: bigint }
  | { kind: "address"; value: Address | null }
  | { kind: "null" };

export type AccountState = "active" | "uninitialized" | "nonexist" | "frozen";

const TONCENTER_BASE =
  NETWORK === "testnet" ? "https://testnet.toncenter.com/api/v2" : "https://toncenter.com/api/v2";
const TONAPI_BASE = NETWORK === "testnet" ? "https://testnet.tonapi.io/v2" : "https://tonapi.io/v2";

const CALL_TIMEOUT_MS = 8_000;
const PRIMARY_ATTEMPTS = 3;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) throw new Error(`Read failed (${response.status}).`);
    return (await response.json()) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

/** Run `attempt` with backoff; the last error is rethrown. */
async function withRetry<T>(attempt: () => Promise<T>, attempts: number): Promise<T> {
  let lastError: unknown = null;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await attempt();
    } catch (error) {
      lastError = error;
      if (i + 1 < attempts) await sleep(400 * 2 ** i + Math.floor(Math.random() * 200));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Read failed.");
}

function cellToAddress(cell: Cell): Address | null {
  try {
    return cell.beginParse().loadAddress();
  } catch {
    return null;
  }
}

function parseToncenterStack(raw: unknown): StackValue[] {
  if (!Array.isArray(raw)) throw new Error("The reader answered in a shape we do not know.");
  const out: StackValue[] = [];
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const [type, value] = entry as [string, unknown];
    if (type === "num") {
      out.push({ kind: "int", value: BigInt(value as string) });
    } else if (type === "cell" || type === "slice") {
      const bytes = (value as { bytes?: string })?.bytes;
      out.push({ kind: "address", value: bytes ? cellToAddress(Cell.fromBase64(bytes)) : null });
    } else if (type === "list" || type === "tuple") {
      const elements = (value as { elements?: unknown })?.elements;
      // An empty list is how toncenter renders a null address.
      if (Array.isArray(elements) && elements.length === 0) out.push({ kind: "null" });
      else out.push(...parseToncenterStack(elements));
    } else if (type === "null") {
      out.push({ kind: "null" });
    }
  }
  return out;
}

function parseTonapiStack(raw: unknown): StackValue[] {
  if (!Array.isArray(raw)) throw new Error("The reader answered in a shape we do not know.");
  const out: StackValue[] = [];
  for (const entry of raw) {
    const item = entry as { type?: string; num?: string; cell?: string; slice?: string; tuple?: unknown };
    if (item.type === "num" && item.num != null) {
      out.push({ kind: "int", value: BigInt(item.num) });
    } else if (item.type === "cell" && item.cell) {
      out.push({ kind: "address", value: cellToAddress(Cell.fromHex(item.cell)) });
    } else if (item.type === "slice" && item.slice) {
      out.push({ kind: "address", value: cellToAddress(Cell.fromHex(item.slice)) });
    } else if (item.type === "tuple") {
      out.push(...parseTonapiStack(item.tuple));
    } else if (item.type === "null") {
      out.push({ kind: "null" });
    }
  }
  return out;
}

async function getterToncenter(
  address: Address,
  method: string,
  args: (Address | bigint)[],
): Promise<StackValue[]> {
  const stack = args.map((arg) =>
    typeof arg === "bigint"
      ? ["num", arg.toString()]
      : ["tvm.Slice", beginCell().storeAddress(arg).endCell().toBoc().toString("base64")],
  );
  const data = (await fetchJson(`${TONCENTER_BASE}/runGetMethod`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ address: address.toRawString(), method, stack }),
  })) as { ok?: boolean; result?: { exit_code?: number; stack?: unknown } };
  if (!data.ok || data.result?.exit_code !== 0) throw new Error(`The house did not answer ${method}.`);
  return parseToncenterStack(data.result.stack);
}

async function getterTonapi(
  address: Address,
  method: string,
  args: (Address | bigint)[],
): Promise<StackValue[]> {
  const query = args
    .map((arg) => `args=${encodeURIComponent(typeof arg === "bigint" ? arg.toString() : arg.toRawString())}`)
    .join("&");
  const url = `${TONAPI_BASE}/blockchain/accounts/${address.toRawString()}/methods/${method}${query ? `?${query}` : ""}`;
  const data = (await fetchJson(url)) as { success?: boolean; exit_code?: number; stack?: unknown };
  if (!data.success || data.exit_code !== 0) throw new Error(`The house did not answer ${method}.`);
  return parseTonapiStack(data.stack);
}

/**
 * One getter call: toncenter with retries first, TonAPI as fallback.
 * Args are addresses or integers — all this app ever passes.
 */
export async function runGetter(
  address: Address,
  method: string,
  args: (Address | bigint)[] = [],
): Promise<StackValue[]> {
  try {
    return await withRetry(() => getterToncenter(address, method, args), PRIMARY_ATTEMPTS);
  } catch {
    return withRetry(() => getterTonapi(address, method, args), 2);
  }
}

export function stackInts(stack: StackValue[]): bigint[] {
  return stack.flatMap((v) => (v.kind === "int" ? [v.value] : []));
}

export function stackAddresses(stack: StackValue[]): (Address | null)[] {
  return stack.flatMap((v) =>
    v.kind === "address" ? [v.value] : v.kind === "null" ? [null] : [],
  );
}

async function accountToncenter(address: Address): Promise<{ state: AccountState; balance: bigint }> {
  const data = (await fetchJson(
    `${TONCENTER_BASE}/getAddressInformation?address=${encodeURIComponent(address.toRawString())}`,
  )) as { ok?: boolean; result?: { state?: string; balance?: string } };
  if (!data.ok || !data.result?.state) throw new Error("Account state could not be read.");
  return {
    state: data.result.state as AccountState,
    balance: BigInt(data.result.balance ?? "0"),
  };
}

async function accountTonapi(address: Address): Promise<{ state: AccountState; balance: bigint }> {
  const data = (await fetchJson(`${TONAPI_BASE}/accounts/${address.toRawString()}`)) as {
    status?: string;
    balance?: number;
  };
  if (!data.status) throw new Error("Account state could not be read.");
  return { state: data.status as AccountState, balance: BigInt(Math.trunc(data.balance ?? 0)) };
}

/** Account state + TON balance, toncenter first, TonAPI fallback. */
export async function readAccount(
  address: Address,
): Promise<{ state: AccountState; balance: bigint }> {
  try {
    return await withRetry(() => accountToncenter(address), PRIMARY_ATTEMPTS);
  } catch {
    return withRetry(() => accountTonapi(address), 2);
  }
}
