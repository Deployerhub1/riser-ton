import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { TonConnectUIProvider, useTonConnectUI } from "@tonconnect/ui-react";
import { Shell } from "@/components/shell";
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

function App() {
  return (
    <TonConnectUIProvider manifestUrl={`${window.location.origin}/tonconnect-manifest.json`}>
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
