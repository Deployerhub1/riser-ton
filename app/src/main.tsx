import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { TonConnectUIProvider, useTonConnectUI } from "@tonconnect/ui-react";
import { Shell } from "@/components/shell";
import { scanInjectedWallets } from "@/lib/wallet-detect";
import { registerTonConnectUI, useFloor } from "@/lib/floor-store";
import { Link, usePath } from "@/lib/router";
import { Chapel } from "@/pages/Chapel";
import { Floor } from "@/pages/Floor";
import { HousePage } from "@/pages/House";
import { TablePage } from "@/pages/TablePage";
import { WalletPage } from "@/pages/Wallet";
import "./styles.css";

/**
 * Hands the TonConnect instance to the floor store and keeps the store's
 * account in step with the connected wallet, including a wallet that was
 * already connected when the page opened.
 */
function TonConnectBridge() {
  const [tonConnectUI] = useTonConnectUI();
  const syncWallet = useFloor((s) => s.syncWallet);

  useEffect(() => {
    registerTonConnectUI(tonConnectUI);
    syncWallet(tonConnectUI.wallet?.account.address ?? null);
    const unsubscribe = tonConnectUI.onStatusChange((wallet) => {
      syncWallet(wallet?.account.address ?? null);
    });
    return () => {
      unsubscribe();
      registerTonConnectUI(null);
    };
  }, [tonConnectUI, syncWallet]);

  return null;
}

function Page() {
  const path = usePath();
  if (path === "/" || path === "") return <Floor />;
  if (path === "/chapel") return <Chapel />;
  if (path === "/wallet") return <WalletPage />;
  if (path === "/house") return <HousePage />;
  const table = path.match(/^\/table\/([^/]+)$/);
  if (table) return <TablePage id={decodeURIComponent(table[1])} />;
  return (
    <div>
      <h1 className="page-title">No such page</h1>
      <Link to="/" className="mt-4 inline-flex text-lime">
        Back to the floor
      </Link>
    </div>
  );
}

/**
 * Keeper (the rebranded Tonkeeper) extension builds inject their TON Connect
 * bridge under different window keys: older builds use `window.tonkeeper`,
 * newer Keeper builds use `window.keeper`. The public wallets registry only
 * lists the `tonkeeper` key, so a Keeper extension that injects `keeper`
 * is never detected as installed and the modal falls back to the desktop
 * deeplink, which spins forever. Register Keeper explicitly under BOTH js
 * bridge keys (same registry metadata, same SSE bridge for the mobile QR /
 * universal-link flow) so whichever key the extension injects, the modal
 * sees it and connects through the extension. Every other wallet from the
 * registry stays available untouched.
 */
/**
 * Injectable-only entry: no bridgeUrl/universalLink/deepLink, so the SDK
 * talks to the extension over its JS bridge (window.<key>.tonconnect) and
 * never tries the HTTP/SSE bridge for it. The registry's own Keeper entry
 * stays untouched for the mobile QR / universal-link flow — our entries
 * therefore carry an "extension" name suffix, because @tonconnect/ui
 * merges includeWallets into the registry list BY NAME and a plain
 * "Keeper" entry would replace the registry one (and its QR bridge).
 */
const keeperWallet = (appName: string, jsBridgeKey: string) => ({
  name: "Keeper extension",
  appName,
  imageUrl: "https://config.ton.org/assets/tonkeeper.png",
  tondns: "tonkeeper.ton",
  aboutUrl: "https://tonkeeper.com",
  jsBridgeKey,
  platforms: ["chrome", "firefox"] as ("chrome" | "firefox")[],
  features: [
    { name: "SendTransaction" as const, maxMessages: 255, extraCurrencySupported: true },
    { name: "SignData" as const, types: ["text", "binary", "cell"] as ("text" | "binary" | "cell")[] },
  ],
});

/**
 * Why we wait before mounting TonConnectUIProvider:
 *
 * With enableQaMode() the extension connected, without it the modal again
 * said "Seems you don't have installed Keeper browser extension" — and QA
 * mode paints a red "Unsafe for Production" banner, so it cannot ship.
 * Two things were defeating includeWallets registration:
 *
 * 1. Timing. The old startup scan ran once, synchronously, before Keeper
 *    had injected its bridge, so the detected-keys list was empty and only
 *    the guessed `keeper`/`tonkeeper` keys were registered — neither of
 *    which is necessarily the key Keeper actually injects under. The
 *    shell's detection line found Keeper later because it re-scans.
 * 2. Name merging. @tonconnect/ui merges includeWallets into the registry
 *    list BY NAME (mergeConcat('name', …)), so two entries both named
 *    "Keeper" collapse into the first one. Registering guessed keys under
 *    one name therefore kept only the first guess.
 *
 * Fix: poll scanInjectedWallets() every 100ms for up to ~2.5s before
 * mounting the provider. As soon as bridges appear we take a short grace
 * period to collect the rest (OKX/hotWallet may inject before Keeper),
 * then register EVERY detected key in includeWallets under a unique name.
 * If nothing injects (phone QR users, no extension, or the browser only
 * allows Keeper "when clicked"), we mount anyway after the timeout with
 * the explicit keeper/tonkeeper entries so the mobile QR flow works.
 */
function buildWalletsListConfiguration(detected: { key: string; name: string }[]) {
  if (detected.length === 0) {
    return {
      includeWallets: [keeperWallet("keeper", "keeper"), keeperWallet("tonkeeper", "tonkeeper")],
    };
  }
  const usedNames = new Set<string>();
  return {
    includeWallets: detected.map((w) => {
      // Unique names, or @tonconnect/ui's by-name merge drops entries.
      let name = `${w.name} extension`;
      for (let n = 2; usedNames.has(name.toLowerCase()); n += 1) name = `${w.name} extension (${n})`;
      usedNames.add(name.toLowerCase());
      return { ...keeperWallet(w.key, w.key), name };
    }),
  };
}

function OpeningFloor() {
  return (
    <div
      role="status"
      aria-label="Opening the floor"
      style={{
        minHeight: "100dvh",
        display: "grid",
        placeItems: "center",
        background: "#060a07",
        color: "#e8e3d5",
      }}
    >
      <div style={{ textAlign: "center", display: "grid", gap: 14, justifyItems: "center" }}>
        <span className="brand-mark" aria-hidden="true" style={{ width: 56, height: 56, fontSize: 26 }}>
          C
        </span>
        <p style={{ margin: 0, letterSpacing: "0.14em", textTransform: "uppercase", fontSize: 13 }}>
          Opening the floor…
        </p>
      </div>
    </div>
  );
}

function App() {
  const [walletsListConfiguration, setWalletsListConfiguration] = useState<ReturnType<
    typeof buildWalletsListConfiguration
  > | null>(null);

  useEffect(() => {
    let cancelled = false;
    const started = Date.now();
    let firstFoundAt: number | null = null;
    let latest = scanInjectedWallets();

    const finish = () => {
      if (!cancelled) setWalletsListConfiguration(buildWalletsListConfiguration(latest));
    };

    const timer = window.setInterval(() => {
      latest = scanInjectedWallets();
      const now = Date.now();
      if (latest.length > 0 && firstFoundAt === null) firstFoundAt = now;
      const collectedAll =
        firstFoundAt !== null && now - firstFoundAt >= 400; // grace for slower extensions
      if (collectedAll || now - started >= 2500) {
        window.clearInterval(timer);
        finish();
      }
    }, 100);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  if (!walletsListConfiguration) return <OpeningFloor />;

  return (
    <TonConnectUIProvider
      manifestUrl={`${window.location.origin}/tonconnect-manifest.json`}
      walletsListConfiguration={walletsListConfiguration}
    >
      <TonConnectBridge />
      <Shell>
        <Page />
      </Shell>
    </TonConnectUIProvider>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("The page is missing its root element.");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
