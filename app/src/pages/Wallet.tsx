import { useEffect, useState } from "react";
import { Field, Figure, Ghost, Panel, Pill } from "@/components/ui";
import { formatUnits, parseUnits, useFloor, type LockRow } from "@/lib/floor-store";
import { PendingRoundBanner, VerifyPanel } from "@/components/fairness";

type Term = 7 | 30 | 90;
const TERMS: Term[] = [7, 30, 90];
const FAITH_RATE: Record<Term, number> = { 7: 20, 30: 60, 90: 150 };

function faithFor(amount: string, days: Term): bigint | null {
  const units = parseUnits(amount);
  if (units == null) return null;
  // floor(amount x rate / 1,000,000 RISER), exactly as the house credits it.
  return (units * BigInt(FAITH_RATE[days])) / 1_000_000_000_000_000n;
}

function untilText(unlock: number, now: number) {
  const left = unlock - now;
  if (left <= 0) return "mature — principal can return to your vault";
  const days = Math.floor(left / 86400);
  const hours = Math.floor((left % 86400) / 3600);
  const mins = Math.floor((left % 3600) / 60);
  const when = new Date(unlock * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  return `unlocks ${when} (${days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${mins}m` : `${mins}m`} to go)`;
}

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
  const locks = useFloor((s) => s.locks);
  const faith = useFloor((s) => s.faith);
  const scrolls = useFloor((s) => s.scrolls);
  const claimable = useFloor((s) => s.claimable);
  const weighted = useFloor((s) => s.weighted);
  const stakerUndistributed = useFloor((s) => s.stakerUndistributed);
  const totalWeighted = useFloor((s) => s.totalWeighted);
  const lockRiser = useFloor((s) => s.lockRiser);
  const unlockRiser = useFloor((s) => s.unlockRiser);
  const claimStaker = useFloor((s) => s.claimStaker);
  const distributeStaker = useFloor((s) => s.distributeStaker);
  const refreshV4 = useFloor((s) => s.refreshV4);
  const [amount, setAmount] = useState("1");
  const [lockAmount, setLockAmount] = useState("1000");
  const [lockTerm, setLockTerm] = useState<Term>(7);
  const [pilgrimAmount, setPilgrimAmount] = useState("1000000");
  const [pilgrimTerm, setPilgrimTerm] = useState<Term>(7);
  const [claimId, setClaimId] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const tokenSet = Boolean(token);
  const live = houseRead === "live" && tokenSet && Boolean(account);
  const stakes = locks.filter((lock) => lock.kind === 0);
  const pilgrims = locks.filter((lock) => lock.kind === 1);
  const pilgrimFaith = faithFor(pilgrimAmount, pilgrimTerm);
  const vaultUnits = vault == null ? null : parseUnits(vault);
  const lockUnits = parseUnits(lockAmount);
  const pilgrimUnits = parseUnits(pilgrimAmount);
  const lockShort = vaultUnits != null && lockUnits != null && vaultUnits < lockUnits;
  const pilgrimShort = vaultUnits != null && pilgrimUnits != null && vaultUnits < pilgrimUnits;
  const canDistribute =
    stakerUndistributed != null && Number(stakerUndistributed) > 0 &&
    totalWeighted != null && Number(totalWeighted) > 0;

  useEffect(() => {
    // Old preview locks/faith lived only in this browser and never moved
    // RISER. They do not carry over — clear them so nothing reads them again.
    try {
      window.localStorage.removeItem("covenant-seat-v1");
    } catch {
      /* nothing to clear */
    }
    void refreshV4();
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 30000);
    // Locks/faith land on-chain seconds after the wallet confirms;
    // keep reading them back so a landed lock never looks like a preview.
    const poll = window.setInterval(() => void refreshV4(), 15000);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(poll);
    };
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
            Your <span className="mega-gold">Wallet</span>
          </h1>
          <p className="masthead-note">Your seat, on TON</p>
        </div>
        <div className="status-chips" aria-label="Wallet status">
          <span className="status-chip live">
            <span className="dot" aria-hidden="true" />
            {account ? "Wallet connected" : "No wallet connected"}
          </span>
          <span className="status-chip gold">
            ◆ Vault {account ? `${vault ?? "reading"} RISER` : "connect to read"}
          </span>
          <span className="status-chip">✦ Faith {account ? (faith ?? "reading") : "connect to read"}</span>
          <span className="status-chip">Tithe scrolls {account ? (scrolls ?? "reading") : "connect to read"}</span>
          <span className="status-chip">Locks weigh amount × 1.0 · 1.5 · 2.0</span>
          <span className="status-chip gold">No APY — weight only</span>
        </div>
        <p className="lede masthead-lede">
          Vault RISER is what the tables spend. Locks and pilgrimage now live on TON: the RISER
          leaves your vault, stays locked for the term, and returns to your vault at the end.
          Faith is credited on-chain when a pilgrimage starts and stays yours after the principal
          returns.
        </p>
        <p className="mt-3 text-xs text-muted">
          Locks and faith used to be kept on this device only, as a preview — no RISER ever moved
          for them, so they do not carry over. Anything locked from here is real and read back
          from the house.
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
          <div className="grid grid-cols-2 gap-5 sm:grid-cols-3 lg:grid-cols-5">
            <Figure label="Vault" value={vault ?? "Reading"} hint="RISER" />
            <Figure label="Wallet" value={tokenSet ? (walletRiser ?? "Reading") : "Not set"} hint={tokenSet ? "RISER" : "Jetton token not written"} />
            <Figure label="Gas" value={ton ?? "Reading"} hint="TON, not a wager" />
            <Figure label="Faith" value={faith ?? "Reading"} hint="From pilgrimage; spends in the Chapel" />
            <Figure label="Tithe scrolls" value={scrolls ?? "Reading"} hint="Bonus scrolls held at the house; enter them in the Chapel" />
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
                ? "The house is not deployed on TON yet, so deposit, withdraw, locks and pilgrimage stay shut. Nothing here is kept on this device any more."
                : "Deposit and withdraw stay shut until the owner sets the RISER address."}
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
            If the house did not reveal within 10 minutes of your round or hand step, claim it
            here with its round number. It pays the maximum payout for that bet into your vault.
            A round that already settled cannot be claimed again.
          </p>
          <div className="mt-5">
            <VerifyPanel />
          </div>
        </Panel>
      )}

      <Panel>
        <p className="eyebrow">Stakes · on TON</p>
        <h2 className="panel-title">Covenant locks</h2>
        <p className="mt-2 text-sm text-muted">
          Lock RISER from your vault for 7, 30, or 90 days. Your weight is the amount locked
          times 1.0, 1.5, or 2.0, and the 10% staker share of every loss is divided by weight.
          There is no APY and no early unlock — rewards can be claimed while the principal stays
          locked.
        </p>
        <TermRow current={lockTerm} onPick={setLockTerm} kind="stake" />
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="grid flex-1 gap-1">
            <span className="label">Principal · RISER from your vault</span>
            <Field inputMode="decimal" value={lockAmount} onChange={(e) => setLockAmount(e.target.value)} aria-label="Lock amount" />
          </label>
          <Pill disabled={!live || busy || lockShort} onClick={() => void run(() => lockRiser(lockAmount, lockTerm, "stake"))}>
            {busy ? "Waiting for wallet…" : "Lock on TON"}
          </Pill>
        </div>
        <p className="mt-3 text-xs text-muted">
          Your vault holds {vault ?? "reading"} RISER — locks come out of the vault, not your
          wallet.
          {lockShort
            ? ` That is less than the ${lockAmount} RISER above, so this lock cannot start. Deposit RISER into your vault first (top of this page), then lock.`
            : ""}
        </p>
        {!live ? (
          <p className="mt-3 text-xs text-muted">
            Preview only until the house and RISER token are live on TON and your wallet is
            connected — no lock is recorded on this device.
          </p>
        ) : null}
        <p className="mt-3 text-xs text-muted">
          Your weighted stake on TON: {weighted ?? "reading"} · rewards ready to claim:{" "}
          {claimable ?? "reading"} RISER.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Pill disabled={!live || busy || !claimable || Number(claimable) <= 0} onClick={() => void run(claimStaker)}>
            Claim rewards to vault
          </Pill>
          {canDistribute ? (
            <Ghost disabled={!live || busy} onClick={() => void run(distributeStaker)}>
              Share out waiting staker rewards
            </Ghost>
          ) : null}
        </div>
        {canDistribute ? (
          <p className="mt-2 text-xs text-muted">
            {stakerUndistributed} RISER of staker share built up while no locks were active.
            Anyone may share it across the locks active now.
          </p>
        ) : null}
        <LockList rows={stakes} now={now} busy={busy} onUnlock={(id) => void run(() => unlockRiser(id))} />
      </Panel>

      <Panel>
        <p className="eyebrow">Faith · on TON</p>
        <h2 className="panel-title">Pilgrimage</h2>
        <p className="mt-2 text-sm text-muted">
          Lock at least 1,000,000 RISER from your vault. A 7, 30, or 90 day pilgrimage credits
          20, 60, or 150 faith per million RISER the moment it starts. Faith spends into the holy
          lottery in the Chapel, does not fill the pot, and is not taken back when the principal
          returns. There is no early unlock.
        </p>
        <TermRow current={pilgrimTerm} onPick={setPilgrimTerm} kind="pilgrimage" />
        <p className="mono mt-3 text-xs text-lime">
          {pilgrimFaith != null && pilgrimFaith > 0n
            ? `${pilgrimAmount} RISER for ${pilgrimTerm} days credits ${pilgrimFaith.toString()} faith at the start.`
            : "Below the 1,000,000 RISER minimum."}
        </p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="grid flex-1 gap-1">
            <span className="label">Lock · RISER from your vault</span>
            <Field inputMode="decimal" value={pilgrimAmount} onChange={(e) => setPilgrimAmount(e.target.value)} aria-label="Pilgrimage amount" />
          </label>
          <Pill disabled={!live || busy || pilgrimShort} onClick={() => void run(() => lockRiser(pilgrimAmount, pilgrimTerm, "pilgrimage"))}>
            {busy ? "Waiting for wallet…" : "Begin on TON"}
          </Pill>
        </div>
        <p className="mt-3 text-xs text-muted">
          Your vault holds {vault ?? "reading"} RISER — a pilgrimage locks out of the vault, not
          your wallet.
          {pilgrimShort
            ? ` That is less than the ${pilgrimAmount} RISER above, so this pilgrimage cannot start. Deposit RISER into your vault first (top of this page), then begin.`
            : ""}
        </p>
        <p className="mt-3 text-xs text-muted">
          Faith held on TON: {account ? (faith ?? "reading") : "connect to read"}. Spend it in
          the Chapel's holy lottery.
        </p>
        <LockList rows={pilgrims} now={now} busy={busy} onUnlock={(id) => void run(() => unlockRiser(id))} />
      </Panel>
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
  now,
  busy,
  onUnlock,
}: {
  rows: LockRow[];
  now: number;
  busy: boolean;
  onUnlock: (id: string) => void;
}) {
  if (!rows.length) return <p className="mt-4 text-xs text-muted">None open on TON.</p>;
  return (
    <ul className="mt-4 grid gap-2">
      {rows.map((row) => {
        const mature = now >= row.unlock;
        const amount = formatUnits(BigInt(row.amountRaw));
        const weight =
          row.kind === 0
            ? formatUnits((BigInt(row.amountRaw) * BigInt(row.weightX100)) / 100n)
            : null;
        return (
          <li key={row.id} className="seat flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="figure-value text-lg">{amount} RISER</div>
              <p className="figure-hint">
                Lock #{row.id} · {row.days} days
                {row.kind === 0 ? ` · weight ${weight}` : ` · ${row.faith} faith credited`}
                {" · "}
                {untilText(row.unlock, now)}
              </p>
            </div>
            <Ghost disabled={!mature || busy} onClick={() => onUnlock(row.id)}>
              {mature ? "Return principal to vault" : "Locked until term ends"}
            </Ghost>
          </li>
        );
      })}
    </ul>
  );
}
