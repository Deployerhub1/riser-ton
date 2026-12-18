import type { ReactNode } from "react";
import { Link, usePath } from "@/lib/router";
import { useEffect, useState } from "react";
import { EXPLORER, HOUSE_ADDRESS, NETWORK, OWNER_ADDRESS, sameAddress } from "@/lib/chain";
import { useFloor } from "@/lib/floor-store";
import { cn, shortAddr } from "@/lib/utils";
import { keeperPresentOnPage, scanInjectedWallets } from "@/lib/wallet-detect";

/**
 * Tab navigation. The House tab is the owner's desk, always: with
 * VITE_OWNER_ADDRESS set it shows only when the connected wallet is the
 * owner (pre-deploy) or the on-chain owner (post-deploy). Unset (fresh
 * install), it shows until the house is live so deploy stays findable.
 */
const links = [
  { to: "/", label: "Floor", glyph: "♠", exact: true, hint: "" },
  { to: "/chapel", label: "Chapel", glyph: "✦", exact: false, hint: "" },
  { to: "/wallet", label: "Wallet", glyph: "◆", exact: false, hint: "" },
  { to: "/house", label: "House", glyph: "⌂", exact: false, hint: "Deploy" },
] as const;

export function Shell({ children }: { children: ReactNode }) {
  const path = usePath();
  const account = useFloor((s) => s.account);
  const owner = useFloor((s) => s.owner);
  const houseRead = useFloor((s) => s.houseRead);
  const isOwnerWallet = sameAddress(account, OWNER_ADDRESS) || sameAddress(account, owner);
  const showHouse = OWNER_ADDRESS ? isOwnerWallet : houseRead !== "live" || isOwnerWallet;
  const visibleLinks = links.filter((item) => item.to !== "/house" || showHouse);
  const notice = useFloor((s) => s.notice);
  const boot = useFloor((s) => s.boot);
  const connect = useFloor((s) => s.connect);
  const disconnect = useFloor((s) => s.disconnect);
  // null = still looking; otherwise the wallet names found on this page.
  const [extensions, setExtensions] = useState<string[] | null>(null);

  useEffect(() => {
    if (account) return;
    let alive = true;
    const scan = () => {
      if (!alive) return;
      const names = [...new Set(scanInjectedWallets().map((w) => w.name))];
      if (names.length === 0 && keeperPresentOnPage()) names.push("Keeper");
      setExtensions(names);
    };
    // Extensions inject at document start, but some arrive a beat late, and
    // the "not detected" message should not flash before they have had a
    // fair chance — first verdict after a short grace period, then re-check.
    const timers = [900, 2500, 6000].map((ms) => window.setTimeout(scan, ms));
    return () => {
      alive = false;
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [account]);

  useEffect(() => {
    void boot();
  }, [boot]);

  return (
    <div className="app-shell">
      <header className="site-head">
        <div className="head-inner">
          <Link to="/" className="brand" aria-label="Covenant Floor, back to the floor">
            <span className="brand-mark" aria-hidden="true">
              C
            </span>
            <span>
              <span className="brand-name">
                Covenant <b>Floor</b>
              </span>
              <span className="brand-sub">
                RISER · <b>TON</b> · casino
              </span>
            </span>
          </Link>

          <div className="head-actions">
            <span className="net-chip" aria-label={`TON ${NETWORK}`}>
              <span className="dot" aria-hidden="true" />
              TON {NETWORK}
            </span>
            {showHouse ? (
              <Link to="/house" className="head-house" aria-label="House page — owner desk">
                ⌂ House{houseRead === "not-deployed" ? " · Deploy" : ""}
              </Link>
            ) : null}
            {account ? (
              <span className="wallet-chip">
                <span className="dot" aria-hidden="true" />
                {shortAddr(account)}
                <button type="button" onClick={() => void disconnect()}>
                  Disconnect
                </button>
              </span>
            ) : (
              <button type="button" className="pill connect-pill" onClick={() => void connect()}>
                Connect wallet
              </button>
            )}
          </div>
        </div>

        <nav className="tab-nav" aria-label="Main">
          <div className="tab-nav-inner">
            {visibleLinks.map((item) => {
              const on = active(path, item.to, item.exact);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={cn("tab-link", on && "is-active")}
                  aria-current={on ? "page" : undefined}
                >
                  <span className="glyph" aria-hidden="true">
                    {item.glyph}
                  </span>
                  {item.label}
                  {item.hint && houseRead === "not-deployed" ? <span className="tab-hint">{item.hint}</span> : null}
                </Link>
              );
            })}
            <span className="tab-nav-note">
              {HOUSE_ADDRESS ? (
                <>
                  House{" "}
                  <a href={`${EXPLORER}/${HOUSE_ADDRESS}`} target="_blank" rel="noreferrer">
                    {shortAddr(HOUSE_ADDRESS)}
                  </a>
                </>
              ) : (
                <>{showHouse ? "House not deployed yet — deploy it from the House tab" : "House not deployed yet"}</>
              )}
            </span>
          </div>
        </nav>
      </header>

      <div className="column">
        {!account && extensions !== null ? (
          <p className={cn("notice", extensions.length > 0 ? "ok" : "info")} role="status">
            {extensions.length > 0
              ? `${extensions.join(" and ")} extension detected on this page — tap Connect wallet and pick ${extensions[0]}.`
              : "No TON wallet extension detected on this page. If Keeper is installed, allow it on all sites in your browser's extension settings, then refresh this page — or tap Connect wallet and connect by phone QR instead."}
          </p>
        ) : null}

        {notice.text ? (
          <p className={cn("notice", notice.tone)} role="status">
            {notice.text}
          </p>
        ) : null}

        <main className="page">{children}</main>

        <footer className="site-foot">
          <div className="foot-inner">
            <span className="foot-brand">Covenant Floor</span>
            <span>Twelve tables on TON. Fairness chain committed up front, your seed mixes in.</span>
            <span>
              Loss split <span className="gold">70 / 15 / 10 / 5</span> — bank, burn, stakers,
              buyback.
            </span>
            {HOUSE_ADDRESS ? (
              <a href={`${EXPLORER}/${HOUSE_ADDRESS}`} target="_blank" rel="noreferrer">
                House on the explorer
              </a>
            ) : (
              <span>House not deployed yet — tables are preview rounds.</span>
            )}
            <span>TON is gas. Value is RISER.</span>
          </div>
        </footer>
      </div>

      <nav className="bottom-nav" aria-label="Main">
        {visibleLinks.map((item) => {
          const on = active(path, item.to, item.exact);
          return (
            <Link
              key={item.to}
              to={item.to}
              className={cn(on && "is-active")}
              aria-current={on ? "page" : undefined}
            >
              <span className="glyph" aria-hidden="true">
                {item.glyph}
              </span>
              {item.label}
              {item.hint && houseRead === "not-deployed" ? <span className="bottom-hint">{item.hint}</span> : null}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

function active(path: string, to: string, exact: boolean) {
  if (exact) return path === to;
  // A table page still belongs to the Floor tab.
  if (to === "/" && path.startsWith("/table/")) return true;
  return path === to || path.startsWith(`${to}/`);
}
