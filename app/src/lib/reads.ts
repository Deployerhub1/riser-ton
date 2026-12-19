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
  // `cell` keeps the raw cell: jetton metadata lives in a content cell
  // that is not an address, and validation needs to read it.
  | { kind: "address"; value: Address | null; cell: Cell | null }
  | { kind: "null" };

/**
 * Stack integers arrive as hex strings, and TVM booleans are -1, which
 * both APIs render as "-0x1". BigInt("-0x1") throws — that one throw
 * killed every houseData read (tokenSet=true) and the desk showed
 * "reading failed" for a live house. Parse the sign separately.
 */
export function parseStackInt(raw: unknown): bigint {
  const text = String(raw).trim();
  if (/^-0x/i.test(text)) return -BigInt(`0x${text.slice(3)}`);
  return BigInt(text);
}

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

export function parseToncenterStack(raw: unknown): StackValue[] {
  if (!Array.isArray(raw)) throw new Error("The reader answered in a shape we do not know.");
  const out: StackValue[] = [];
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const [type, value] = entry as [string, unknown];
    if (type === "num") {
      out.push({ kind: "int", value: parseStackInt(value) });
    } else if (type === "cell" || type === "slice") {
      const bytes = (value as { bytes?: string })?.bytes;
      const cell = bytes ? Cell.fromBase64(bytes) : null;
      out.push({ kind: "address", value: cell ? cellToAddress(cell) : null, cell });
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

export function parseTonapiStack(raw: unknown): StackValue[] {
  if (!Array.isArray(raw)) throw new Error("The reader answered in a shape we do not know.");
  const out: StackValue[] = [];
  for (const entry of raw) {
    const item = entry as { type?: string; num?: string; cell?: string; slice?: string; tuple?: unknown };
    if (item.type === "num" && item.num != null) {
      out.push({ kind: "int", value: parseStackInt(item.num) });
    } else if (item.type === "cell" && item.cell) {
      const cell = Cell.fromHex(item.cell);
      out.push({ kind: "address", value: cellToAddress(cell), cell });
    } else if (item.type === "slice" && item.slice) {
      const cell = Cell.fromHex(item.slice);
      out.push({ kind: "address", value: cellToAddress(cell), cell });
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

export type GetterOptions = {
  /**
   * Fast poll mode: one toncenter attempt, one TonAPI attempt, no
   * retry backoff. For settlement polling, where the poll loop itself
   * is the retry — the normal 3-attempts-with-backoff path could add
   * seconds inside a single poll iteration before the loop ever saw
   * the settled round, while the table kept rolling.
   */
  fast?: boolean;
};

/**
 * One getter call: toncenter with retries first, TonAPI as fallback.
 * Args are addresses or integers — all this app ever passes.
 */
export async function runGetter(
  address: Address,
  method: string,
  args: (Address | bigint)[] = [],
  opts: GetterOptions = {},
): Promise<StackValue[]> {
  if (opts.fast) {
    try {
      return await getterToncenter(address, method, args);
    } catch {
      return getterTonapi(address, method, args);
    }
  }
  try {
    return await withRetry(() => getterToncenter(address, method, args), PRIMARY_ATTEMPTS);
  } catch {
    return withRetry(() => getterTonapi(address, method, args), 2);
  }
}

function stackFingerprint(stack: StackValue[]): string {
  return stack
    .map((v) =>
      v.kind === "int"
        ? `i:${v.value.toString()}`
        : v.kind === "address"
          ? `a:${v.value ? v.value.toRawString().toLowerCase() : "unreadable"}`
          : "null",
    )
    .join("|");
}

/**
 * One getter call that BOTH independent readers must answer identically.
 * For reads that decide where money or a one-time config value goes
 * (the RISER token, a jetton wallet, the house owner): a single
 * compromised or lying reader could otherwise substitute an address
 * and the wallet prompt would carry the substitution. Fail-closed —
 * if either reader is down or they disagree, nothing is signed.
 * Note the fingerprint covers integers and addresses; opaque cells
 * (jetton metadata/content) are compared only as present-but-unparsed,
 * so callers must not treat metadata as verified by this alone.
 */
export async function runGetterVerified(
  address: Address,
  method: string,
  args: (Address | bigint)[] = [],
): Promise<StackValue[]> {
  const [primary, secondary] = await Promise.allSettled([
    withRetry(() => getterToncenter(address, method, args), 2),
    withRetry(() => getterTonapi(address, method, args), 2),
  ]);
  if (primary.status !== "fulfilled" || secondary.status !== "fulfilled") {
    throw new Error(
      "Two independent network readers could not both confirm this, so nothing was sent. Try again in a few seconds.",
    );
  }
  if (stackFingerprint(primary.value) !== stackFingerprint(secondary.value)) {
    throw new Error(
      "Two independent network readers disagree about this address, so nothing was sent. Do not sign anything until they agree.",
    );
  }
  return primary.value;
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
