import { useEffect, useState } from "react";
import { Field, Ghost, Panel, Pill } from "@/components/ui";
import { Link } from "@/lib/router";
import { sameAddress } from "@/lib/chain";
import { formatUnits, useFloor } from "@/lib/floor-store";
import { shortAddr } from "@/lib/utils";

/** Tithe scrolls received for `paid` paid scrolls — the house formula, exact. */
export function titheReceived(paid: number): number {
  if (!Number.isInteger(paid) || paid < 5) return 0;
  const capped = Math.min(paid, 500);
  return Math.floor((paid * 120) / 100) + Math.floor((paid * (capped - 5)) / 495);
}

const MODES = [
  { mode: 0, name: "Pay", line: "0.01 RISER per scroll from your vault, into the pot." },
  { mode: 1, name: "Burn", line: "0.01 RISER per scroll from your vault, destroyed. Still counts; the pot does not rise." },
  { mode: 2, name: "Faith", line: "1 faith per scroll. The pot does not rise." },
  { mode: 3, name: "Tithe scrolls", line: "Scrolls you already tithed for. The pot was filled when you tithed." },
] as const;

export function Chapel() {
  const account = useFloor((s) => s.account);
  const owner = useFloor((s) => s.owner);
  const keeper = useFloor((s) => s.keeper);
  const houseRead = useFloor((s) => s.houseRead);
  const token = useFloor((s) => s.token);
  const vault = useFloor((s) => s.vault);
  const faith = useFloor((s) => s.faith);
  const scrolls = useFloor((s) => s.scrolls);
  const lottery = useFloor((s) => s.lottery);
  const tithe = useFloor((s) => s.tithe);
  const lotteryEnter = useFloor((s) => s.lotteryEnter);
  const closeLottery = useFloor((s) => s.closeLottery);
  const refreshV4 = useFloor((s) => s.refreshV4);
  const [enterAmount, setEnterAmount] = useState("10");
  const [mode, setMode] = useState(0);
  const [titheAmount, setTitheAmount] = useState("100");
  const [busy, setBusy] = useState(false);
  const live = houseRead === "live" && Boolean(token) && Boolean(account);
  const canClose = live && (sameAddress(account, owner) || sameAddress(account, keeper));
  const paid = Number(titheAmount);
  const received = titheReceived(paid);
  const pot = lottery ? formatUnits(BigInt(lottery.potRaw)) : null;
  const closed = lottery?.state === 1;

  useEffect(() => {
    void refreshV4();
    const timer = window.setInterval(() => void refreshV4(), 15000);
    return () => window.clearInterval(timer);
  }, [refreshV4]);

  async function run(work: () => Promise<boolean>) {
    if (busy) return;
    setBusy(true);
    await work();
    setBusy(false);
  }

  return (
    <div className="grid gap-7">
      <section className="masthead">
        <div className="masthead-row">
          <h1 className="mega-title">
            The <span className="mega-gold">Chapel</span>
          </h1>
          <p className="masthead-note">Tithe and the holy lottery, on TON</p>
        </div>
        <div className="status-chips" aria-label="Chapel status">
          <span className="status-chip live">
            <span className="dot" aria-hidden="true" />
            Holy lottery {lottery ? `· round ${lottery.round}${closed ? " · draw queued" : " · open"}` : ""}
          </span>
          <span className="status-chip gold">✦ Faith {account ? (faith ?? "reading") : "connect to read"}</span>
          <span className="status-chip">Tithe scrolls {account ? (scrolls ?? "reading") : "connect to read"}</span>
          <span className="status-chip">1 scroll = 0.01 RISER</span>
          <span className="status-chip">Draw pays 90% · carries 10%</span>
        </div>
        <p className="lede masthead-lede">
          The tithe and the holy lottery settle on TON, out of your vault. A pilgrimage is opened
          on the{" "}
          <Link to="/wallet" className="text-lime underline">
            wallet page
          </Link>
          ; its faith spends here and leaves the pot alone.
        </p>
      </section>

      <div className="lotto">
        <div className="lotto-mark">L</div>
        <div className="min-w-0 flex-1">
          <p className="eyebrow">Holy lottery{lottery ? ` · round ${lottery.round}` : ""}</p>
          <p className="figure-value">{pot == null ? "Reading the house…" : `${pot} RISER`}</p>
          <p className="lede" style={{ marginTop: 8 }}>
            One scroll is 0.01 RISER and one chance in the draw. Paying fills the pot. Burning
            destroys the RISER and still counts. Faith and tithe scrolls count without raising
            the pot. When the round is closed, the house reveals its next secret, one scroll
            wins 90% of the pot into its vault, and 10% carries into the next round.
          </p>
          {lottery ? (
            <p className="mt-3 text-sm text-parchment">
              {lottery.totalScrolls} scrolls entered by {lottery.entryCount}{" "}
              {lottery.entryCount === 1 ? "wallet" : "wallets"} this round
              {account && lottery.myScrolls != null ? ` · yours: ${lottery.myScrolls}` : ""}.
              {closed ? " This round is closed and the draw is queued — entries reopen for the next round." : ""}
            </p>
          ) : null}
          {lottery && lottery.lastWinnerEntryId !== "0" ? (
            <p className="mt-2 text-xs text-muted">
              Last draw paid {formatUnits(BigInt(lottery.lastPrizeRaw))} RISER
              {lottery.lastWinner ? ` to ${shortAddr(lottery.lastWinner)}` : ""}
              {lottery.lastWinnerScrolls ? `, who held ${lottery.lastWinnerScrolls} scrolls` : ""}.
              The carried 10% is already in this pot.
            </p>
          ) : null}
          <div className="mt-4 grid gap-2" role="group" aria-label="How to enter">
            {MODES.map((entry) => (
              <button
                key={entry.mode}
                type="button"
                className={mode === entry.mode ? "pick is-on text-left" : "pick text-left"}
                aria-pressed={mode === entry.mode}
                onClick={() => setMode(entry.mode)}
              >
                <b>{entry.name}</b> — {entry.line}
              </button>
            ))}
          </div>
          <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end">
            <label className="grid flex-1 gap-1">
              <span className="label">Scrolls to enter</span>
              <Field inputMode="numeric" value={enterAmount} onChange={(e) => setEnterAmount(e.target.value)} aria-label="Scrolls to enter" />
            </label>
            <Pill disabled={!live || busy || closed} onClick={() => void run(() => lotteryEnter(Number(enterAmount), mode))}>
              {busy ? "Waiting for wallet…" : closed ? "Round closed" : "Enter the draw on TON"}
            </Pill>
          </div>
          <p className="mt-3 text-xs text-muted">
            {!live
              ? "Preview only until the house and RISER token are live on TON and your wallet is connected — no entry is recorded on this device."
              : `Your vault holds ${vault ?? "reading"} RISER, faith ${faith ?? "reading"}, tithe scrolls ${scrolls ?? "reading"}. Entries merge into your one entry for this round.`}
          </p>
          {canClose ? (
            <div className="mt-3">
              <Ghost
                disabled={busy || closed || !lottery || lottery.totalScrolls === "0"}
                onClick={() => void run(closeLottery)}
              >
                Close this round and draw (owner / keeper)
              </Ghost>
              <p className="mt-2 text-xs text-muted">
                Closing queues the draw reveal. If the house does not reveal within 10 minutes,
                the round reopens with every entry and the pot intact.
              </p>
            </div>
          ) : null}
        </div>
      </div>

      <Panel>
        <p className="eyebrow">Tithe · on TON</p>
        <h2 className="panel-title">Prepay scrolls, receive more</h2>
        <p className="mt-2 text-sm text-muted">
          Prepay at least 5 scrolls from your vault at 0.01 RISER each. The RISER fills the
          lottery pot straight away, and you receive bonus scrolls to enter when you like: 5 paid
          receive 6, scaling to 500 paid receiving 1,100. Scrolls wait in your wallet across
          rounds until you enter them. Tithe scrolls are not refundable — the pot is already
          filled.
        </p>
        <p className="mono mt-3 text-xs text-lime">
          {received > 0
            ? `${paid} paid scrolls cost ${(paid / 100).toFixed(2)} RISER and receive ${received.toLocaleString()} scrolls.`
            : "A tithe prepays at least 5 scrolls (0.05 RISER)."}
        </p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="grid flex-1 gap-1">
            <span className="label">Scrolls to prepay</span>
            <Field inputMode="numeric" value={titheAmount} onChange={(e) => setTitheAmount(e.target.value)} aria-label="Scrolls to prepay" />
          </label>
          <Pill disabled={!live || busy || received === 0} onClick={() => void run(() => tithe(paid))}>
            {busy ? "Waiting for wallet…" : "Tithe on TON"}
          </Pill>
        </div>
        <p className="mt-3 text-xs text-muted">
          Tithe scrolls held: {account ? (scrolls ?? "reading") : "connect to read"}. Enter them
          above with the “Tithe scrolls” choice.
        </p>
      </Panel>

      <section className="grid gap-5">
        <div className="section-head">
          <div>
            <p className="eyebrow">Around the chapel</p>
            <h2 className="section-title">More desks</h2>
          </div>
        </div>
        <div className="tier-grid">
          <article className="tier-card">
            <span className="payout-badge">On TON</span>
            <span className="tier-glyph" aria-hidden="true">◆</span>
            <h3 className="tier-name">Pilgrimage</h3>
            <p className="tier-sub">Lock, record faith</p>
            <p className="tier-body">
              Open it on the wallet page. Minimum 1,000,000 RISER from your vault; 7, 30, and 90
              days credit 20, 60, and 150 faith per million when the lock starts. No early unlock.
            </p>
          </article>
          <article className="tier-card">
            <span className="payout-badge">Off-chain · not yet</span>
            <span className="tier-glyph" aria-hidden="true">♠</span>
            <h3 className="tier-name">Pay desk</h3>
            <p className="tier-sub">Work for RISER</p>
            <p className="tier-body">
              Not on TON yet, and not settled by the house contract. The idea: lock vault RISER on
              a written brief, the first other wallet to submit work can be paid, the poster has
              48 hours, and silence pays the worker. Until it is built, no RISER moves here.
            </p>
          </article>
          <article className="tier-card">
            <span className="payout-badge">Off-chain · not yet</span>
            <span className="tier-glyph" aria-hidden="true">♣</span>
            <h3 className="tier-name">Competition</h3>
            <p className="tier-sub">Ahead by the most</p>
            <p className="tier-body">
              Not on TON yet, and not settled by the house contract. The idea: the prize is locked
              before the first counted bet, and the wallet ahead by the most RISER at the end
              takes it, ties going to more winning rounds. Until it is built, no prize is locked
              and no bet is counted.
            </p>
          </article>
        </div>
      </section>
    </div>
  );
}
