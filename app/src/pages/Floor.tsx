import { Link } from "@/lib/router";
import { tables } from "@/data/tables";
import { explorerAddressUrl, FORTUNA_ADDRESS, NETWORK } from "@/lib/chain";
import { useFloor } from "@/lib/floor-store";
import { Figure, Panel } from "@/components/ui";

export function Floor() {
  const houseRead = useFloor((s) => s.houseRead);
  const bank = useFloor((s) => s.bank);
  const burned = useFloor((s) => s.burned);
  const stakerPot = useFloor((s) => s.stakerPot);
  const buyback = useFloor((s) => s.buyback);
  const token = useFloor((s) => s.token);
  const tokenLabel =
    houseRead === "not-deployed"
      ? "House not deployed yet"
      : houseRead !== "live"
        ? "Unread"
        : !token
          ? "Not set"
          : "Set on the house";

  return (
    <div className="grid gap-6">
      <div>
        <p className="eyebrow">TON {NETWORK}</p>
        <h1 className="page-title">The floor</h1>
        <p className="lede">
          Twelve tables. Wagers come out of the RISER vault. Wins return to that vault. The token is
          still a placeholder until the Jetton token address is written onto the house.
        </p>
      </div>

      <Panel>
        <div className="grid grid-cols-2 gap-5 sm:grid-cols-4">
          <Figure label="Bank" value={show(houseRead, bank)} hint={houseRead === "live" && bank === "0" ? "Empty" : "RISER"} />
          <Figure label="Burned" value={show(houseRead, burned)} hint="RISER" />
          <Figure label="Staker pot" value={show(houseRead, stakerPot)} hint="RISER" />
          <Figure label="Buyback" value={show(houseRead, buyback)} hint="RISER" />
        </div>
        <p className="mt-4 text-xs text-muted">
          RISER: {tokenLabel}.{" "}
          {houseRead === "not-deployed"
            ? "The house is not deployed on TON yet, so the tables below are preview rounds and no RISER moves."
            : "An empty bank stays empty. A failed read stays unread."}
        </p>
        <p className="mt-2 text-xs text-muted">
          Randomness by Fortuna, the threshold-BLS VRF on TON.{" "}
          <a className="text-lime" href={explorerAddressUrl(FORTUNA_ADDRESS)} target="_blank" rel="noreferrer">
            See Fortuna on the explorer
          </a>
          . Seven tables settle on TON once the house and token are live. The other five settle on
          this device for now, and say so on the table.
        </p>
      </Panel>

      <ul className="lobby">
        {tables.map((table, i) => (
          <li key={table.id}>
            <Link to={`/table/${table.id}`} className="lobby-card">
              <div className="lobby-art">{String(i + 1).padStart(2, "0")}</div>
              <div className="lobby-body">
                <div>
                  <div className="eyebrow">{table.min} – {table.max} RISER</div>
                  <div className="lobby-name">{table.name}</div>
                  <p className="lobby-line">{table.line}</p>
                </div>
                <span className="arrow" aria-hidden="true">
                  →
                </span>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function show(read: "reading" | "live" | "unread" | "not-deployed", value: string | null) {
  if (read === "reading") return "Reading";
  if (read === "not-deployed") return "Not deployed";
  if (read === "unread" || value == null) return "Unread";
  return value;
}
