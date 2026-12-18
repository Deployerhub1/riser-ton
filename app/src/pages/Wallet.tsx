import { useState } from "react";
import { Field, Figure, Ghost, Panel, Pill } from "@/components/ui";
import { rawAddress } from "@/lib/chain";
import { useFloor } from "@/lib/floor-store";
import { faithBalance, faithFor, formatWhen, useSeatStore, type Term } from "@/lib/seat";
import { PendingRoundBanner, VerifyPanel } from "@/components/fairness";

const TERMS: Term[] = [7, 30, 90];

export function WalletPage() {
  const account = useFloor((s) => s.account);
  const ton = useFloor((s) => s.ton);
  const vault = useFloor((s) => s.vault);
  const walletRiser = useFloor((s) => s.walletRiser);
  const token = useFloor((s) => s.token);
  const connect = useFloor((s) => s.connect);
  const deposit = useFloor((s) => s.deposit);
  const withdraw = useFloor((s) => s.withdraw);
  const timeoutSettle = useFloor((s) => s.timeoutSettle);
  const houseRead = useFloor((s) => s.houseRead);
  const locks = useSeatStore((s) => s.locks);
  const spent = useSeatStore((s) => s.spent);
  const lockStake = useSeatStore((s) => s.lockStake);
  const beginPilgrimage = useSeatStore((s) => s.beginPilgrimage);
  const claim = useSeatStore((s) => s.claim);
  const spendFaith = useSeatStore((s) => s.spendFaith);
  const [amount, setAmount] = useState("1");
  const [lockAmount, setLockAmount] = useState("1000");
  const [lockTerm, setLockTerm] = useState<Term>(7);
  const [pilgrimAmount, setPilgrimAmount] = useState("1000000");
  const [pilgrimTerm, setPilgrimTerm] = useState<Term>(7);
  const [faithSpend, setFaithSpend] = useState("1");
  const [note, setNote] = useState("");
  const [claimId, setClaimId] = useState("");
  const tokenSet = Boolean(token);
  const mine = rawAddress(account) ?? undefined;
  const faith = faithBalance(locks, spent, rawAddress(account));
  const stakes = locks.filter((lock) => lock.account === mine && lock.kind === "stake");
  const pilgrims = locks.filter((lock) => lock.account === mine && lock.kind === "pilgrimage");
  const weight = stakes.reduce((sum, lock) => sum + lock.weight, 0);

  return (
    <div className="grid gap-7">
      <section className="masthead">
        <div className="masthead-row">
          <h1 className="mega-title">
            Your <span className="mega-gold">Wallet</span>
          </h1>
          <p className="masthead-note">Your seat</p>
        </div>
        <div className="status-chips" aria-label="Wallet status">
          <span className="status-chip live">
            <span className="dot" aria-hidden="true" />
            {account ? "Wallet connected" : "No wallet connected"}
          </span>
          <span className="status-chip gold">
            ◆ Vault {account ? `${vault ?? "reading"} RISER` : "connect to read"}
          </span>
          <span className="status-chip">✦ Faith {faith}</span>
          <span className="status-chip">Locks weigh 1.0 · 1.5 · 2.0</span>
          <span className="status-chip gold">No APY — weight only</span>
        </div>
        <p className="lede masthead-lede">
          Vault RISER is what the tables spend. Locks and pilgrimage sit on this seat. Faith is recorded
          when a pilgrimage starts. Spending it enters the lottery and does not fill the pot.
        </p>
      </section>

      {!account ? (
        <Panel>
          <p>No account. Connect opens the picker. Disconnect forgets it.</p>
          <Pill className="mt-4 big-cta" onClick={() => void connect()}>
            Connect wallet
          </Pill>
        </Panel>
      ) : (
        <Panel>
          <div className="grid grid-cols-2 gap-5 sm:grid-cols-4">
            <Figure label="Vault" value={vault ?? "Reading"} hint="RISER" />
            <Figure label="Wallet" value={tokenSet ? (walletRiser ?? "Reading") : "Not set"} hint={tokenSet ? "RISER" : "Jetton token not written"} />
            <Figure label="Gas" value={ton ?? "Reading"} hint="TON, not a wager" />
            <Figure label="Faith" value={String(faith)} hint="Scrolls from pilgrimage" />
          </div>
          <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-end">
            <label className="grid flex-1 gap-1">
              <span className="label">Amount</span>
              <Field inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="RISER amount" />
            </label>
            <Pill disabled={!tokenSet} onClick={() => void deposit(amount)}>Deposit</Pill>
            <Ghost disabled={!tokenSet} onClick={() => void withdraw(amount)}>Withdraw</Ghost>
          </div>
          {!tokenSet ? (
            <p className="mt-3 text-xs text-muted">
              {houseRead === "not-deployed"
                ? "The house is not deployed on TON yet, so deposit and withdraw stay shut. Locks and pilgrimage are kept on this seat."
                : "Deposit and withdraw stay shut until the owner sets the RISER address. Locks and pilgrimage are kept on this seat."}
            </p>
          ) : null}
          <PendingRoundBanner />
          <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-end">
            <label className="grid flex-1 gap-1">
              <span className="label">Round number</span>
              <Field inputMode="numeric" value={claimId} onChange={(e) => setClaimId(e.target.value)} aria-label="Round number to claim" />
            </label>
            <Ghost disabled={!tokenSet || !claimId} onClick={() => void timeoutSettle(claimId)}>Claim max payout</Ghost>
          </div>
          <p className="mt-3 text-xs text-muted">
            If the house did not reveal within 10 minutes of your round, claim it here with its
            round number. It pays the maximum payout for that bet into your vault. A round that
            already settled cannot be claimed again.
          </p>
          <div className="mt-5">
            <VerifyPanel />
          </div>
        </Panel>
      )}

      <Panel>
        <p className="eyebrow">Stakes</p>
        <h2 className="panel-title">Covenant locks</h2>
        <p className="mt-2 text-sm text-muted">7, 30, and 90 days weigh 1.0, 1.5, and 2.0. One wallet may hold all three. The 10% staker share is divided by weight. There is no APY.</p>
        <TermRow current={lockTerm} onPick={setLockTerm} kind="stake" />
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="grid flex-1 gap-1">
            <span className="label">Principal · RISER</span>
            <Field inputMode="decimal" value={lockAmount} onChange={(e) => setLockAmount(e.target.value)} aria-label="Lock amount" />
          </label>
          <Pill
            onClick={() => {
              const error = lockStake(rawAddress(account) ?? "", Number(lockAmount), lockTerm);
              setNote(error ?? `Locked ${lockAmount} RISER for ${lockTerm} days at weight ${lockTerm === 7 ? "1.0" : lockTerm === 30 ? "1.5" : "2.0"}.`);
            }}
          >
            Lock
          </Pill>
        </div>
        <p className="mt-3 text-xs text-muted">Your weight on this seat: {weight || "0"}.</p>
        <LockList rows={stakes} claim={claim} onNote={setNote} />
      </Panel>

      <Panel>
        <p className="eyebrow">Faith</p>
        <h2 className="panel-title">Pilgrimage</h2>
        <p className="mt-2 text-sm text-muted">Minimum 1,000,000 RISER. A 7, 30, or 90 day lock records 20, 60, or 150 faith scrolls per million RISER when it starts. The RISER stays locked until the term ends.</p>
        <TermRow current={pilgrimTerm} onPick={setPilgrimTerm} kind="pilgrimage" />
        <p className="mono mt-3 text-xs text-lime">
          {Number(pilgrimAmount) >= 1_000_000
            ? `${Number(pilgrimAmount).toLocaleString()} RISER records ${faithFor(Number(pilgrimAmount), pilgrimTerm)} faith.`
            : "Below the 1,000,000 RISER minimum."}
        </p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="grid flex-1 gap-1">
            <span className="label">Lock · RISER</span>
            <Field inputMode="decimal" value={pilgrimAmount} onChange={(e) => setPilgrimAmount(e.target.value)} aria-label="Pilgrimage amount" />
          </label>
          <Pill
            onClick={() => {
              const error = beginPilgrimage(rawAddress(account) ?? "", Number(pilgrimAmount), pilgrimTerm);
              setNote(error ?? `Pilgrimage started. ${faithFor(Number(pilgrimAmount), pilgrimTerm)} faith recorded.`);
            }}
          >
            Begin
          </Pill>
        </div>
        <LockList rows={pilgrims} claim={claim} onNote={setNote} />
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="grid flex-1 gap-1">
            <span className="label">Spend faith · you hold {faith}</span>
            <Field inputMode="decimal" value={faithSpend} onChange={(e) => setFaithSpend(e.target.value)} aria-label="Faith to spend" />
          </label>
          <Ghost
            onClick={() => {
              const error = spendFaith(rawAddress(account) ?? "", Number(faithSpend));
              setNote(error ?? `${faithSpend} faith entered the lottery. The pot did not rise.`);
            }}
          >
            Enter lottery
          </Ghost>
        </div>
      </Panel>

      {note ? <p className="text-sm text-parchment">{note}</p> : null}
    </div>
  );
}

function TermRow({ current, onPick, kind }: { current: Term; onPick: (term: Term) => void; kind: "stake" | "pilgrimage" }) {
  const tiers =
    kind === "stake"
      ? [
          { term: 7 as Term, name: "Seat", glyph: "♠", big: "1.0×", small: "weight" },
          { term: 30 as Term, name: "Table", glyph: "✦", big: "1.5×", small: "weight" },
          { term: 90 as Term, name: "House", glyph: "⌂", big: "2.0×", small: "weight" },
        ]
      : [
          { term: 7 as Term, name: "Pilgrim", glyph: "♠", big: "20", small: "faith / million" },
          { term: 30 as Term, name: "Devout", glyph: "✦", big: "60", small: "faith / million" },
          { term: 90 as Term, name: "Elder", glyph: "◆", big: "150", small: "faith / million" },
        ];
  return (
    <div className="term-tiers" role="group" aria-label={kind === "stake" ? "Lock term" : "Pilgrimage term"}>
      {tiers.map((tier) => (
        <button
          key={tier.term}
          type="button"
          className={current === tier.term ? "term-tier is-on" : "term-tier"}
          aria-pressed={current === tier.term}
          onClick={() => onPick(tier.term)}
        >
          <span className="tier-glyph" aria-hidden="true">
            {tier.glyph}
          </span>
          <span className="term-tier-name">{tier.name}</span>
          <span className="term-tier-days">{tier.term} days</span>
          <span className="term-tier-big">{tier.big}</span>
          <span className="term-tier-small">{tier.small}</span>
        </button>
      ))}
    </div>
  );
}

function LockList({
  rows,
  claim,
  onNote,
}: {
  rows: { id: string; amount: number; days: Term; weight: number; faith: number; unlocks: number; kind: string }[];
  claim: (id: string) => string | null;
  onNote: (text: string) => void;
}) {
  if (!rows.length) return <p className="mt-4 text-xs text-muted">None open.</p>;
  return (
    <ul className="mt-4 grid gap-2">
      {rows.map((row) => {
        const open = Date.now() < row.unlocks;
        return (
          <li key={row.id} className="seat flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="figure-value text-lg">{row.amount.toLocaleString()} RISER</div>
              <p className="figure-hint">
                {row.days} days
                {row.kind === "stake" ? ` · weight ${row.weight}` : ` · ${row.faith} faith`}
                {" · "}
                {open ? `unlocks ${formatWhen(row.unlocks)}` : "mature"}
              </p>
            </div>
            <Ghost
              onClick={() => {
                const error = claim(row.id);
                onNote(error ?? "Principal returned. The term had ended.");
              }}
            >
              {open ? "Claim" : "Return"}
            </Ghost>
          </li>
        );
      })}
    </ul>
  );
}
