import type { CSSProperties } from "react";
import { Link } from "@/lib/router";
import { tables, type TableId } from "@/data/tables";
import { NETWORK, OWNER_ADDRESS, sameAddress } from "@/lib/chain";
import { ChainChip, FairnessExplainer } from "@/components/fairness";
import { useFloor } from "@/lib/floor-store";
import { Figure, Panel } from "@/components/ui";
import { TableArt } from "@/components/table-art";

/** All twelve tables settle on TON once the house, token and chain are live. */
const ON_TON = new Set(["roulette", "dice", "slots", "plinko", "keno", "baccarat", "hilo", "mines", "blackjack", "holdem", "heads-up", "two-seat"]);

/**
 * Lobby copy per table: subtitle, headline payout badge, payout chips and
 * the call-to-action verb. Every number here comes from the stated rules in
 * src/data/tables.ts — nothing invented for the card.
 */
const META: Record<TableId, { sub: string; badge: string; chips: string[]; cta: string }> = {
  roulette: {
    sub: "The wheel, 0 to 36",
    badge: "35× straight",
    chips: ["35× straight", "1.95× outside", "2.93× dozen or column"],
    cta: "Spin the wheel",
  },
  dice: {
    sub: "Two dice, one call",
    badge: "5.70× seven",
    chips: ["2.28× under / over", "5.70× exact seven", "Exact sum returns more"],
    cta: "Cast the dice",
  },
  slots: {
    sub: "Three reels",
    badge: "60× triple 7",
    chips: ["60× three 7s", "15× three BARs", "1.5× any pair"],
    cta: "Pull the lever",
  },
  plinko: {
    sub: "Eight even steps",
    badge: "Edge returns most",
    chips: ["Low · edge 5.37×", "Medium · edge 20.17×", "High · edge 27.81×"],
    cta: "Drop the ball",
  },
  keno: {
    sub: "Pick from 40, draw 10",
    badge: "Partial hits pay too",
    chips: ["Pick 1–10", "Partial hits pay", "Up to 10,000×"],
    cta: "Pick your numbers",
  },
  baccarat: {
    sub: "Player, banker, tie",
    badge: "10.10× tie",
    chips: ["1.91× player", "1.86× banker", "10.10× tie"],
    cta: "Deal the cards",
  },
  hilo: {
    sub: "Higher or lower",
    badge: "Streak to 20×",
    chips: ["Streak — cash out any hit", "Up to 20×", "Or one blind call at 1.9×"],
    cta: "Make the call",
  },
  mines: {
    sub: "25 tiles, you choose the mines",
    badge: "Cash out safe",
    chips: ["25 tiles", "3 to 24 mines", "Cash out up to 1,000×"],
    cta: "Walk the field",
  },
  blackjack: {
    sub: "Beat the dealer to 21",
    badge: "3:2 natural",
    chips: ["Win returns 1.88×", "3:2 natural", "Double · Split"],
    cta: "Take a seat",
  },
  holdem: {
    sub: "Ante, flop, call or fold",
    badge: "Royal 105× ante",
    chips: ["Call = 2× ante", "Royal returns 105× ante", "5,000 ante cap"],
    cta: "Post the ante",
  },
  "heads-up": {
    sub: "You against the house seat",
    badge: "1.90× a win",
    chips: ["20 – 50,000 stake", "Call or fold each street", "Win returns 1.90×"],
    cta: "Take on the seat",
  },
  "two-seat": {
    sub: "You play both seats",
    badge: "Two seats",
    chips: ["Same wager both seats", "Win returns 1.93×", "3:2 natural"],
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
          <ChainChip />
          <span className="status-chip">◆ RISER only</span>
          <span className="status-chip">12 tables on-chain</span>
          <span className="status-chip gold">Loss split 70 / 15 / 10 / 5</span>
        </div>
        <p className="lede masthead-lede">
          Wagers come out of your RISER vault and wins return to that vault. Every live round is
          settled on TON by a fairness chain the house commits to up front, mixed with a seed
          from your own browser, and every loss is split in the open: bank, burn, stakers,
          buyback.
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
              <b>12</b> tables · all settle on TON
            </span>
          </div>
          <p className="section-note">
            Every table settles through the fairness chain once the house, token and chain are
            live. Until then rounds are clearly labelled previews and no RISER moves. Interactive
            hands sign each move in your wallet. Every table returns about 95% over the long run
            — roughly a 5% house edge.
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
                      <span className="pay-chip">About 95% back long-run</span>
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
          All twelve tables settle on TON once the house, token and fairness chain are live.
          Locks, pilgrimage, tithe and the holy lottery are on TON too; the pay desk and
          competition are not yet, and say so in the Chapel.
        </p>
      </Panel>

      <FairnessExplainer />
    </div>
  );
}

function show(read: "reading" | "live" | "unread" | "not-deployed", value: string | null) {
  if (read === "reading") return "Reading";
  if (read === "not-deployed") return "Not deployed";
  if (read === "unread" || value == null) return "Unread";
  return value;
}
