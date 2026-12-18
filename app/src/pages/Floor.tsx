import type { CSSProperties } from "react";
import { Link } from "@/lib/router";
import { tables, type TableId } from "@/data/tables";
import { explorerAddressUrl, FORTUNA_ADDRESS, NETWORK, OWNER_ADDRESS, sameAddress } from "@/lib/chain";
import { useFloor } from "@/lib/floor-store";
import { Figure, Panel } from "@/components/ui";
import { TableArt } from "@/components/table-art";

/** Tables that settle on TON through Fortuna once the house and token are live. */
const ON_TON = new Set(["roulette", "dice", "slots", "plinko", "keno", "baccarat", "hilo"]);

/**
 * Lobby copy per table: subtitle, headline payout badge, payout chips and
 * the call-to-action verb. Every number here comes from the stated rules in
 * src/data/tables.ts — nothing invented for the card.
 */
const META: Record<TableId, { sub: string; badge: string; chips: string[]; cta: string }> = {
  roulette: {
    sub: "The wheel, 0 to 36",
    badge: "36× straight",
    chips: ["36× straight", "2× outside", "3× dozen"],
    cta: "Spin the wheel",
  },
  dice: {
    sub: "Two dice, one call",
    badge: "5.76× seven",
    chips: ["2.30× under / over", "5.76× exact seven", "Exact sum pays more"],
    cta: "Cast the dice",
  },
  slots: {
    sub: "Three reels",
    badge: "25× triple 7",
    chips: ["25× three 7s", "10× three BARs", "1.5× any pair"],
    cta: "Pull the lever",
  },
  plinko: {
    sub: "Eight even steps",
    badge: "Edge pays most",
    chips: ["Low board", "Medium board", "High board"],
    cta: "Drop the ball",
  },
  keno: {
    sub: "Pick from 40, draw 10",
    badge: "80× full card",
    chips: ["Pick 1–10", "80× full card", "10,000 cap"],
    cta: "Pick your numbers",
  },
  baccarat: {
    sub: "Player, banker, tie",
    badge: "9× tie",
    chips: ["2× player", "2× banker", "9× tie"],
    cta: "Deal the cards",
  },
  hilo: {
    sub: "Higher or lower",
    badge: "1.9× a hit",
    chips: ["1.9× a hit", "Capped at 20×", "Cash out anytime"],
    cta: "Call the next card",
  },
  mines: {
    sub: "25 tiles, 3 mines",
    badge: "Cash out safe",
    chips: ["25 tiles", "3 mines", "Safe path raises it"],
    cta: "Walk the field",
  },
  blackjack: {
    sub: "Beat the dealer to 21",
    badge: "3:2 natural",
    chips: ["3:2 natural", "Dealer stands 17", "Double · Split"],
    cta: "Take a seat",
  },
  holdem: {
    sub: "Ante, flop, call or fold",
    badge: "100:1 royal",
    chips: ["Call = 2× ante", "100:1 royal", "5,000 ante cap"],
    cta: "Post the ante",
  },
  "heads-up": {
    sub: "Two players, matched stacks",
    badge: "2% rake",
    chips: ["20 – 50,000 stacks", "Host is small blind", "2% winner rake"],
    cta: "Face your opponent",
  },
  "two-seat": {
    sub: "Both seats, same wager",
    badge: "Two seats",
    chips: ["Same wager both seats", "Blackjack rules"],
    cta: "Fill both seats",
  },
};

export function Floor() {
  const account = useFloor((s) => s.account);
  const owner = useFloor((s) => s.owner);
  const houseRead = useFloor((s) => s.houseRead);
  const showDeployLink =
    !OWNER_ADDRESS || sameAddress(account, OWNER_ADDRESS) || sameAddress(account, owner);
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
  const houseChip =
    houseRead === "live"
      ? `House live · bank ${bank ?? "unread"} RISER`
      : houseRead === "not-deployed"
        ? "House not deployed yet"
        : houseRead === "reading"
          ? "Reading the house"
          : "House deployed · reading failed";

  return (
    <div className="grid gap-8">
      <section className="masthead">
        <div className="masthead-row">
          <h1 className="mega-title">
            Covenant <span className="mega-gold">Floor</span>
          </h1>
          <p className="masthead-note">
            Twelve tables. <em>One covenant.</em>
          </p>
        </div>
        <div className="status-chips" aria-label="Floor status">
          <span className="status-chip live">
            <span className="dot" aria-hidden="true" />
            TON {NETWORK}
          </span>
          <span className="status-chip">{houseChip}</span>
          <span className="status-chip gold">✦ Fortuna VRF</span>
          <span className="status-chip">◆ RISER only</span>
          <span className="status-chip">7 tables on-chain</span>
          <span className="status-chip gold">Loss split 70 / 15 / 10 / 5</span>
        </div>
        <p className="lede masthead-lede">
          Wagers come out of your RISER vault and wins return to that vault. Every live round is
          settled on TON with randomness from Fortuna, and every loss is split in the open: bank,
          burn, stakers, buyback.
          {houseRead === "not-deployed" ? (
            <>
              {" "}
              The house is not deployed yet, so rounds are previews for now
              {showDeployLink ? (
                <>
                  {" "}
                  —{" "}
                  <Link to="/house" className="text-lime underline">
                    deploy it from the House tab
                  </Link>
                </>
              ) : null}
              .
            </>
          ) : houseRead === "unread" ? (
            <>
              {" "}
              The house is deployed, but reading it failed just now, so rounds stay previews
              until it answers. Refresh in a few seconds.
            </>
          ) : null}
        </p>
      </section>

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
            const meta = META[table.id];
            return (
              <li key={table.id} style={{ "--i": i } as CSSProperties}>
                <Link to={`/table/${table.id}`} className="game-card">
                  <div className="game-art">
                    <TableArt id={table.id} />
                    <span className={onTon ? "badge" : "badge device"}>
                      <span className="dot" aria-hidden="true" />
                      {onTon ? "On TON" : "On this device"}
                    </span>
                    <span className="payout-badge">{meta.badge}</span>
                  </div>
                  <div className="game-body">
                    <div className="game-name-row">
                      <span className="game-mark" aria-hidden="true">
                        {table.mark}
                      </span>
                      <span>
                        <span className="game-name">{table.name}</span>
                        <span className="game-sub">{meta.sub}</span>
                      </span>
                      <span className="game-num">{String(i + 1).padStart(2, "0")}</span>
                    </div>
                    <p className="game-line">{table.line}</p>
                    <div className="pay-chips">
                      {meta.chips.map((chip) => (
                        <span key={chip} className="pay-chip">
                          {chip}
                        </span>
                      ))}
                      <span className="pay-chip range">
                        {table.min} – {table.max} RISER
                      </span>
                    </div>
                    <span className={onTon ? "game-cta" : "game-cta device"}>
                      {meta.cta} <span aria-hidden="true">→</span>
                    </span>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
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
        <p className="mt-5 text-[13px] leading-relaxed text-muted">
          RISER: {tokenLabel}.{" "}
          {houseRead === "not-deployed"
            ? "The house is not deployed on TON yet, so the tables above are preview rounds and no RISER moves."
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
    </div>
  );
}

function show(read: "reading" | "live" | "unread" | "not-deployed", value: string | null) {
  if (read === "reading") return "Reading";
  if (read === "not-deployed") return "Not deployed";
  if (read === "unread" || value == null) return "Unread";
  return value;
}
