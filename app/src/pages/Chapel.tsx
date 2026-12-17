import { useState } from "react";
import { Field, Ghost } from "@/components/ui";
import { Link } from "@/lib/router";
import { rawAddress } from "@/lib/chain";
import { useFloor } from "@/lib/floor-store";
import { faithBalance, useSeatStore } from "@/lib/seat";

const CARDS = [
  {
    glyph: "✦",
    name: "Tithe",
    sub: "Prepay scrolls",
    badge: "5 → 6 scrolls",
    body: "Prepay scrolls. 5 paid receive 6, scaling to 500 paid receiving 1,100. Allocate some into the open round and queue the rest. Closing refunds every unused scroll.",
  },
  {
    glyph: "◆",
    name: "Pilgrimage",
    sub: "Lock, record faith",
    badge: "150 faith / million",
    body: "Open it on the wallet. Minimum 1,000,000 RISER. 7, 30, and 90 days record 20, 60, and 150 faith per million when the lock starts. Early claim reverts.",
  },
  {
    glyph: "♠",
    name: "Pay desk",
    sub: "Work for RISER",
    badge: "48h to answer",
    body: "Not a bet. Lock vault RISER on a written brief. The first other wallet to submit work can be paid. The poster has 48 hours. Silence pays the worker.",
  },
  {
    glyph: "♣",
    name: "Competition",
    sub: "Ahead by the most",
    badge: "Prize locked first",
    body: "The prize is locked before the first counted bet. The wallet ahead by the most RISER at the end takes it. A tie goes to the wallet with more winning rounds.",
  },
] as const;

export function Chapel() {
  const account = useFloor((s) => s.account);
  const locks = useSeatStore((s) => s.locks);
  const spent = useSeatStore((s) => s.spent);
  const spendFaith = useSeatStore((s) => s.spendFaith);
  const faith = faithBalance(locks, spent, rawAddress(account));
  const [amount, setAmount] = useState("1");
  const [note, setNote] = useState("The pot is empty. Spending faith does not fill it.");

  return (
    <div className="grid gap-7">
      <section className="masthead">
        <div className="masthead-row">
          <h1 className="mega-title">
            The <span className="mega-gold">Chapel</span>
          </h1>
          <p className="masthead-note">Off the vault</p>
        </div>
        <div className="status-chips" aria-label="Chapel status">
          <span className="status-chip live">
            <span className="dot" aria-hidden="true" />
            Holy lottery
          </span>
          <span className="status-chip gold">✦ Faith on this seat: {faith}</span>
          <span className="status-chip">1 scroll = 0.01 RISER</span>
          <span className="status-chip">Draw pays 90% · carries 10%</span>
        </div>
        <p className="lede masthead-lede">
          Scrolls and faith come out of the wallet, not the vault. A pilgrimage is opened on the{" "}
          <Link to="/wallet" className="text-lime underline">
            wallet page
          </Link>
          . Faith spent here enters the draw and leaves the pot alone.
        </p>
      </section>

      <div className="lotto">
        <div className="lotto-mark">L</div>
        <div className="min-w-0 flex-1">
          <p className="eyebrow">Holy lottery</p>
          <p className="figure-value">Empty</p>
          <p className="lede" style={{ marginTop: 8 }}>
            One scroll is 0.01 RISER. Paying would fill the pot. Burning destroys 0.01 RISER and still counts. The draw pays 90% to one scroll and carries 10%. An empty pot does not invent a prize.
          </p>
          <p className="mt-3 text-sm text-parchment">Faith on this seat: {faith}</p>
          <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end">
            <label className="grid flex-1 gap-1">
              <span className="label">Faith</span>
              <Field inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Faith to enter" />
            </label>
            <Ghost
              onClick={() => {
                const error = spendFaith(rawAddress(account) ?? "", Number(amount));
                setNote(error ?? `${amount} faith entered the lottery. The pot is still empty.`);
              }}
            >
              Enter the draw
            </Ghost>
          </div>
          <p className="mt-3 text-xs text-muted">{note}</p>
        </div>
      </div>

      <section className="grid gap-5">
        <div className="section-head">
          <div>
            <p className="eyebrow">Around the chapel</p>
            <h2 className="section-title">Four desks</h2>
          </div>
        </div>
        <div className="tier-grid">
          {CARDS.map((card) => (
            <article key={card.name} className="tier-card">
              <span className="payout-badge">{card.badge}</span>
              <span className="tier-glyph" aria-hidden="true">
                {card.glyph}
              </span>
              <h3 className="tier-name">{card.name}</h3>
              <p className="tier-sub">{card.sub}</p>
              <p className="tier-body">{card.body}</p>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
