import { useState } from "react";
import { Field, Ghost, Panel } from "@/components/ui";
import { rawAddress } from "@/lib/chain";
import { useFloor } from "@/lib/floor-store";
import { faithBalance, useSeatStore } from "@/lib/seat";

export function Chapel() {
  const account = useFloor((s) => s.account);
  const locks = useSeatStore((s) => s.locks);
  const spent = useSeatStore((s) => s.spent);
  const spendFaith = useSeatStore((s) => s.spendFaith);
  const faith = faithBalance(locks, spent, rawAddress(account));
  const [amount, setAmount] = useState("1");
  const [note, setNote] = useState("The pot is empty. Spending faith does not fill it.");

  return (
    <div className="grid gap-5">
      <div>
        <p className="eyebrow">Off the vault</p>
        <h1 className="page-title">Chapel</h1>
        <p className="lede">Scrolls and faith come out of the wallet, not the vault. A pilgrimage is opened on the wallet page. Faith spent here enters the draw and leaves the pot alone.</p>
      </div>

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
              Enter
            </Ghost>
          </div>
          <p className="mt-3 text-xs text-muted">{note}</p>
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Panel>
          <h2 className="text-base font-bold">Tithe</h2>
          <p className="mt-2 text-sm text-muted">Prepay scrolls. 5 paid receive 6, scaling to 500 paid receiving 1,100. Allocate some into the open round and queue the rest. Closing refunds every unused scroll.</p>
        </Panel>
        <Panel>
          <h2 className="text-base font-bold">Pilgrimage</h2>
          <p className="mt-2 text-sm text-muted">Open it on the wallet. Minimum 1,000,000 RISER. 7, 30, and 90 days record 20, 60, and 150 faith per million when the lock starts. Early claim reverts.</p>
        </Panel>
        <Panel>
          <h2 className="text-base font-bold">Pay desk</h2>
          <p className="mt-2 text-sm text-muted">Not a bet. Lock vault RISER on a written brief. The first other wallet to submit work can be paid. The poster has 48 hours. Silence pays the worker.</p>
        </Panel>
        <Panel>
          <h2 className="text-base font-bold">Competition</h2>
          <p className="mt-2 text-sm text-muted">The prize is locked before the first counted bet. The wallet ahead by the most RISER at the end takes it. A tie goes to the wallet with more winning rounds.</p>
        </Panel>
      </div>
    </div>
  );
}
