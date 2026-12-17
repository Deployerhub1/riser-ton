import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { enableQaMode, TonConnectUIProvider, useTonConnectUI } from "@tonconnect/ui-react";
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
const keeperWallet = (appName: string, jsBridgeKey: string) => ({
  name: "Keeper",
  appName,
  imageUrl: "https://config.ton.org/assets/tonkeeper.png",
  tondns: "tonkeeper.ton",
  aboutUrl: "https://tonkeeper.com",
  universalLink: "https://app.tonkeeper.com/ton-connect",
  deepLink: "tonkeeper-tc://",
  bridgeUrl: "https://bridge.tonapi.io/bridge",
  jsBridgeKey,
  platforms: ["ios", "android", "chrome", "firefox", "macos", "windows", "linux"] as (
    | "ios"
    | "android"
    | "chrome"
    | "firefox"
    | "macos"
    | "windows"
    | "linux"
  )[],
  features: [
    { name: "SendTransaction" as const, maxMessages: 255, extraCurrencySupported: true },
    { name: "SignData" as const, types: ["text", "binary", "cell"] as ("text" | "binary" | "cell")[] },
  ],
});

/**
 * Two more safety nets, because the modal saying "Seems you don't have
 * installed Keeper browser extension" while Keeper sits right there in the
 * toolbar is exactly the failure Ibrahim hit:
 *
 * 1. QA mode. Since @tonconnect/sdk 3.3, an injected bridge whose key is not
 *    in the public wallets registry is ignored unless QA mode is on. Keeper
 *    builds have injected under keys the registry does not list, so turn it
 *    on before the provider mounts and any injected TON Connect bridge on
 *    the page becomes connectable. (If the browser only allows Keeper
 *    "when clicked", nothing is injected at all — the shell's status line
 *    explains that case in plain words.)
 * 2. Startup scan. Extensions inject at document start, so scan window now
 *    and register any bridge found under an unexpected key explicitly.
 */
enableQaMode();

const detectedAtStartup = scanInjectedWallets().filter(
  (w) => w.key !== "keeper" && w.key !== "tonkeeper",
);

const walletsListConfiguration = {
  includeWallets: [
    keeperWallet("keeper", "keeper"),
    keeperWallet("tonkeeper", "tonkeeper"),
    ...detectedAtStartup.map((w) => ({ ...keeperWallet(w.key, w.key), name: w.name })),
  ],
};

function App() {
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
