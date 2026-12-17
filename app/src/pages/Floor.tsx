import type { CSSProperties } from "react";
import { Link } from "@/lib/router";
import { tables } from "@/data/tables";
import { explorerAddressUrl, FORTUNA_ADDRESS, NETWORK } from "@/lib/chain";
import { useFloor } from "@/lib/floor-store";
import { Figure, Panel } from "@/components/ui";

/** Tables that settle on TON through Fortuna once the house and token are live. */
const ON_TON = new Set(["roulette", "dice", "slots", "plinko", "keno", "baccarat", "hilo"]);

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
    <div className="grid gap-8">
      <section className="hero">
        <p className="eyebrow">Covenant Floor · TON {NETWORK}</p>
        <h1 className="page-title">
          Twelve tables. <em>One covenant.</em>
        </h1>
        <p className="lede">
          Wagers come out of your RISER vault and wins return to that vault. Every live round is
          settled on TON with randomness from Fortuna, and every loss is split in the open: bank,
          burn, stakers, buyback.
        </p>
        <div className="hero-rule" aria-hidden="true" />
        <div className="hero-chips">
          <span className="chip">
            <span className="dot" aria-hidden="true" />
            {houseRead === "live"
              ? "House live on TON"
              : houseRead === "not-deployed"
                ? "Preview rounds — house not deployed yet"
                : "Reading the house"}
          </span>
          <span className="chip gold">Loss split 70 / 15 / 10 / 5</span>
          <span className="chip">Fortuna VRF randomness</span>
          <span className="chip">TON is gas · RISER is value</span>
        </div>
        <div className="split-bar">
          <p className="split-bar-label">
            <span>Every loss, split in the open</span>
            <b>70 / 15 / 10 / 5</b>
          </p>
          <div className="split-track" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </div>
          <p className="split-legend">
            <span>
              <i aria-hidden="true" /> Bank <b>70%</b>
            </span>
            <span>
              <i aria-hidden="true" /> Burn <b>15%</b>
            </span>
            <span>
              <i aria-hidden="true" /> Stakers <b>10%</b>
            </span>
            <span>
              <i aria-hidden="true" /> Buyback <b>5%</b>
            </span>
          </p>
        </div>
        <div className="hero-suits" aria-hidden="true">
          <span>♠</span>
          <span>♥</span>
          <span>♦</span>
          <span>♣</span>
          <span>♠</span>
        </div>
      </section>

      <Panel className="stats-panel">
        <div className="stats-head">
          <p className="eyebrow">The house, in the open</p>
          <span className="stats-head-note">Bank · Burn · Stakers · Buyback</span>
        </div>
        <div className="grid grid-cols-2 gap-x-5 gap-y-6 sm:grid-cols-4">
          <Figure label="Bank" value={show(houseRead, bank)} hint={houseRead === "live" && bank === "0" ? "Empty" : "RISER"} />
          <Figure label="Burned" value={show(houseRead, burned)} hint="RISER" />
          <Figure label="Staker pot" value={show(houseRead, stakerPot)} hint="RISER" />
          <Figure label="Buyback" value={show(houseRead, buyback)} hint="RISER" />
        </div>
        <p className="mt-5 text-[13px] leading-relaxed text-muted">
          RISER: {tokenLabel}.{" "}
          {houseRead === "not-deployed"
            ? "The house is not deployed on TON yet, so the tables below are preview rounds and no RISER moves."
            : "An empty bank stays empty. A failed read stays unread."}
        </p>
        <p className="mt-2 text-[13px] leading-relaxed text-muted">
          Randomness by Fortuna, the threshold-BLS VRF on TON.{" "}
          <a className="text-lime" href={explorerAddressUrl(FORTUNA_ADDRESS)} target="_blank" rel="noreferrer">
            See Fortuna on the explorer
          </a>
          . Seven tables settle on TON once the house and token are live. The other five settle on
          this device for now, and say so on the table.
        </p>
      </Panel>

      <section className="grid gap-5">
        <div className="section-head">
          <div>
            <p className="eyebrow">Take a seat</p>
            <h2 className="section-title">The tables</h2>
            <span className="count-chip">
              <b>12</b> tables · <b>7</b> settle on TON · <b>5</b> on this device
            </span>
          </div>
          <p className="section-note">
            Tables marked <span className="text-lime">On TON</span> settle through Fortuna once the
            house is live. Tables marked <span className="text-gold">On this device</span> are
            preview rounds for now — no RISER moves on them yet.
          </p>
        </div>

        <ul className="lobby">
          {tables.map((table, i) => {
            const onTon = ON_TON.has(table.id);
            return (
              <li key={table.id} style={{ "--i": i } as CSSProperties}>
                <Link to={`/table/${table.id}`} className="lobby-card">
                  <div className="lobby-art">
                    <span className="lobby-num">{String(i + 1).padStart(2, "0")}</span>
                    <span className={onTon ? "badge" : "badge device"}>
                      <span className="dot" aria-hidden="true" />
                      {onTon ? "On TON" : "On this device"}
                    </span>
                    <span className="lobby-mark" aria-hidden="true">
                      {table.mark}
                    </span>
                  </div>
                  <div className="lobby-body">
                    <div className="lobby-name">{table.name}</div>
                    <p className="lobby-line">{table.line}</p>
                    <div className="lobby-foot">
                      <span className="lobby-range">
                        <b>{table.min}</b> – <b>{table.max}</b> RISER
                      </span>
                      <span className="arrow" aria-hidden="true">
                        Play →
                      </span>
                    </div>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

function show(read: "reading" | "live" | "unread" | "not-deployed", value: string | null) {
  if (read === "reading") return "Reading";
  if (read === "not-deployed") return "Not deployed";
  if (read === "unread" || value == null) return "Unread";
  return value;
}
