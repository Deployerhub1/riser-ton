/**
 * Detects TON wallet browser extensions on this page.
 *
 * A TON Connect extension announces itself by injecting a bridge object at
 * `window.<key>.tonconnect` (with a `connect` function). The key differs by
 * wallet and build — Keeper has used both `keeper` and `tonkeeper`, My
 * Wallet injects `mytonwallet`, OKX `okxTonWallet`, HOT `hotWallet` and
 * Telegram `telegram`. If the
 * browser is set to only allow the extension "when clicked", nothing is
 * injected at all, which is why the connect popup then claims the extension
 * is not installed. Scanning for the bridge lets the site say plainly which
 * situation the visitor is in, and lets startup register any unexpected key
 * with TON Connect so the modal can actually use it.
 */

export interface DetectedWallet {
  /** The window key the bridge was injected under, e.g. "keeper". */
  key: string;
  /** Friendly display name, e.g. "Keeper". */
  name: string;
}

/**
 * Known injected window keys, spelled exactly as the extensions inject them
 * (camelCase included — `okxTonWallet` and `hotWallet` are not lowercase).
 * The scan checks every key here explicitly, so a wallet is found even when
 * its key contains none of "keeper"/"ton"/"wallet" (Telegram), and the
 * friendly name is the wallet's canonical display name.
 */
const FRIENDLY_NAMES: Record<string, string> = {
  keeper: "Keeper",
  tonkeeper: "Keeper",
  mytonwallet: "My Wallet",
  okxTonWallet: "OKX Wallet",
  hotWallet: "HOT",
  telegram: "Telegram",
  tonwallet: "TON Wallet",
  openmask: "OpenMask",
  tonhub: "Tonhub",
  wallet: "Wallet",
};

function friendlyName(key: string): string | undefined {
  if (FRIENDLY_NAMES[key]) return FRIENDLY_NAMES[key];
  const lower = key.toLowerCase();
  for (const [known, name] of Object.entries(FRIENDLY_NAMES)) {
    if (known.toLowerCase() === lower) return name;
  }
  return undefined;
}

function hasTonConnectBridge(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const bridge = (value as { tonconnect?: unknown }).tonconnect;
  if (!bridge || typeof bridge !== "object") return false;
  return typeof (bridge as { connect?: unknown }).connect === "function";
}

function bridgeWalletName(key: string, value: unknown): string {
  const info = (value as { tonconnect?: { walletInfo?: { name?: unknown } } }).tonconnect
    ?.walletInfo;
  if (info && typeof info.name === "string" && info.name.trim()) return info.name.trim();
  return friendlyName(key) ?? key;
}

/** Scan the page for injected TON Connect bridges. Safe to call repeatedly. */
export function scanInjectedWallets(): DetectedWallet[] {
  if (typeof window === "undefined") return [];
  const found = new Map<string, DetectedWallet>();
  const consider = (key: string) => {
    if (found.has(key)) return;
    let value: unknown;
    try {
      value = (window as unknown as Record<string, unknown>)[key];
    } catch {
      return;
    }
    if (hasTonConnectBridge(value)) {
      found.set(key, { key, name: bridgeWalletName(key, value) });
    }
  };

  // Known keys first, then anything that looks wallet-ish. Extensions inject
  // at document start, but some arrive a beat after load, so callers re-scan.
  for (const key of Object.keys(FRIENDLY_NAMES)) consider(key);
  let keys: string[] = [];
  try {
    keys = Object.keys(window);
  } catch {
    keys = [];
  }
  for (const key of keys) {
    if (/keeper|ton|wallet/i.test(key)) consider(key);
  }
  return [...found.values()];
}

/**
 * Keeper's extension also injects `window.tonapi` when it is allowed on the
 * page, even if its TON Connect bridge key is one we do not recognise. That
 * is a useful "Keeper is here" signal for the status line.
 */
export function keeperPresentOnPage(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return "tonapi" in window;
  } catch {
    return false;
  }
}
