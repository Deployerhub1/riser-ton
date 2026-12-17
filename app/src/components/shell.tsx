import type { ReactNode } from "react";
import { Link, usePath } from "@/lib/router";
import { useEffect, useState } from "react";
import { EXPLORER, HOUSE_ADDRESS, NETWORK, sameAddress } from "@/lib/chain";
import { useFloor } from "@/lib/floor-store";
import { cn, shortAddr } from "@/lib/utils";

const links = [
  { to: "/", label: "Floor", exact: true },
  { to: "/chapel", label: "Chapel", exact: false },
  { to: "/wallet", label: "Wallet", exact: false },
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
  const isOwner = sameAddress(account, owner);
  const items = isOwner ? [...links, { to: "/house" as const, label: "House", exact: false }] : [...links];

  useEffect(() => {
    void boot();
  }, [boot]);

  useEffect(() => {
    setOpen(false);
  }, [path]);

  return (
    <div className="app-shell">
      <aside className="rail">
        <Link to="/" className="brand">
          Covenant Floor
          <span>RISER · TON</span>
        </Link>
        <nav>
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
          Loss split 70 / 15 / 10 / 5
          <br />
          TON is gas. Value is RISER.
          <br />
          TON {NETWORK}
        </p>
      </aside>

      <div className="column">
        <header className="topbar">
          <button type="button" className="menu-btn" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
            {open ? "Close" : "Menu"}
          </button>
          <Link to="/" className="brand menu-btn" style={{ padding: 0 }}>
            Covenant
          </Link>
          <div className="ml-auto">
            {account ? (
              <button type="button" className="ghost" onClick={() => void disconnect()}>
                Disconnect {shortAddr(account)}
              </button>
            ) : (
              <button type="button" className="pill" onClick={() => void connect()}>
                Connect
              </button>
            )}
          </div>
        </header>

        <div className={cn("drawer", open && "is-open")}>
          {items.map((item, i) => (
            <NavLink key={item.to} {...item} index={i + 1} path={path} />
          ))}
        </div>

        {notice.text ? (
          <p className={cn("notice", notice.tone)} role="status">
            {notice.text}
          </p>
        ) : null}

        <main className="page">{children}</main>
      </div>
    </div>
  );
}

function NavLink({
  to,
  label,
  exact,
  path,
  index,
}: {
  to: "/" | "/chapel" | "/wallet" | "/house";
  label: string;
  exact: boolean;
  path: string;
  index: number;
}) {
  const on = active(path, to, exact);
  return (
    <Link to={to} className={cn("nav-row", on && "is-active")} aria-current={on ? "page" : undefined}>
      <span className="idx">{String(index).padStart(2, "0")}</span>
      {label}
    </Link>
  );
}

function active(path: string, to: string, exact: boolean) {
  if (exact) return path === to;
  return path === to || path.startsWith(`${to}/`);
}
