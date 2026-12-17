import type { ReactNode } from "react";
import { Link, usePath } from "@/lib/router";
import { useEffect, useState } from "react";
import { EXPLORER, HOUSE_ADDRESS, NETWORK, sameAddress } from "@/lib/chain";
import { useFloor } from "@/lib/floor-store";
import { cn, shortAddr } from "@/lib/utils";
import { keeperPresentOnPage, scanInjectedWallets } from "@/lib/wallet-detect";

const links = [
  { to: "/", label: "Floor", glyph: "♠", exact: true },
  { to: "/chapel", label: "Chapel", glyph: "✦", exact: false },
  { to: "/wallet", label: "Wallet", glyph: "◆", exact: false },
] as const;

export function Shell({ children }: { children: ReactNode }) {
  const path = usePath();
  const account = useFloor((s) => s.account);
  const owner = useFloor((s) => s.owner);
  const notice = useFloor((s) => s.notice);
  const boot = useFloor((s) => s.boot);
  const connect = useFloor((s) => s.connect);
  const disconnect = useFloor((s) => s.disconnect);
  const [open, setOpen] = useState(false);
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
  const isOwner = sameAddress(account, owner);
  const items = isOwner
    ? [...links, { to: "/house" as const, label: "House", glyph: "⌂", exact: false }]
    : [...links];

  useEffect(() => {
    void boot();
  }, [boot]);

  useEffect(() => {
    setOpen(false);
  }, [path]);

  return (
    <div className="app-shell">
      <aside className="rail">
        <Link to="/" className="brand" aria-label="Covenant Floor, back to the floor">
          <span className="brand-mark" aria-hidden="true">
            C
          </span>
          <span>
            <span className="brand-name">Covenant Floor</span>
            <span className="brand-sub">
              RISER · <b>TON</b>
            </span>
          </span>
        </Link>
        <p className="nav-label">The house</p>
        <nav aria-label="Main">
          {items.map((item, i) => (
            <NavLink key={item.to} {...item} index={i + 1} path={path} />
          ))}
        </nav>
        <p className="rail-foot">
          {HOUSE_ADDRESS ? (
            <>
              House{" "}
              <a href={`${EXPLORER}/${HOUSE_ADDRESS}`} target="_blank" rel="noreferrer">
                {shortAddr(HOUSE_ADDRESS)}
              </a>
            </>
          ) : (
            <>House not deployed yet</>
          )}
          <br />
          Loss split <span className="split">70 / 15 / 10 / 5</span>
          <br />
          TON is gas. Value is RISER.
          <br />
          TON {NETWORK}
        </p>
      </aside>

      <div className="column">
        <header className="topbar">
          <button
            type="button"
            className="menu-btn"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
          >
            {open ? "Close" : "Menu"}
          </button>
          <Link to="/" className="brand-mini" aria-label="Covenant Floor, back to the floor">
            <span className="brand-mark" aria-hidden="true">
              C
            </span>
            <span className="brand-mini-name">Covenant</span>
          </Link>
          <span className="net-chip" aria-label={`TON ${NETWORK}`}>
            <span className="dot" aria-hidden="true" />
            TON {NETWORK}
          </span>
          <div className="ml-auto">
            {account ? (
              <span className="wallet-chip">
                <span className="dot" aria-hidden="true" />
                {shortAddr(account)}
                <button type="button" onClick={() => void disconnect()}>
                  Disconnect
                </button>
              </span>
            ) : (
              <button type="button" className="pill" onClick={() => void connect()}>
                Connect wallet
              </button>
            )}
          </div>
        </header>

        <div className={cn("drawer", open && "is-open")}>
          {items.map((item, i) => (
            <NavLink key={item.to} {...item} index={i + 1} path={path} />
          ))}
        </div>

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
            <span>
              Twelve tables on TON. Randomness by Fortuna, the threshold-BLS VRF.
            </span>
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
        {items.map((item) => {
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
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

function NavLink({
  to,
  label,
  glyph,
  exact,
  path,
  index,
}: {
  to: "/" | "/chapel" | "/wallet" | "/house";
  label: string;
  glyph: string;
  exact: boolean;
  path: string;
  index: number;
}) {
  const on = active(path, to, exact);
  return (
    <Link to={to} className={cn("nav-row", on && "is-active")} aria-current={on ? "page" : undefined}>
      <span className="glyph" aria-hidden="true">
        {glyph}
      </span>
      {label}
      <span className="idx">{String(index).padStart(2, "0")}</span>
    </Link>
  );
}

function active(path: string, to: string, exact: boolean) {
  if (exact) return path === to;
  return path === to || path.startsWith(`${to}/`);
}
