import { Link } from "@/lib/router";
import { Board } from "@/components/boards";
import { tableById } from "@/data/tables";
import { ChainChip } from "@/components/fairness";

/** Tables that settle on TON through the hash-chain house once it and the token are live. */
const ON_TON = new Set(["roulette", "dice", "slots", "plinko", "keno", "baccarat", "hilo"]);

export function TablePage({ id }: { id: string }) {
  const table = tableById(id);

  if (!table) {
    return (
      <div>
        <p className="eyebrow">Covenant Floor</p>
        <h1 className="mega-title">No such table</h1>
        <p className="lede">That table is not on this floor. The twelve that are, are one tap away.</p>
        <Link to="/" className="pill mt-6 big-cta">
          Back to the floor
        </Link>
      </div>
    );
  }

  const onTon = ON_TON.has(table.id);

  return (
    <div className="grid gap-6">
      <section className="masthead table-masthead">
        <Link to="/" className="back-link">
          ← The floor
        </Link>
        <div className="masthead-row">
          <h1 className="mega-title">{table.name}</h1>
          <p className="masthead-note">{table.line}</p>
        </div>
        <div className="status-chips" aria-label="Table status">
          <span className={onTon ? "status-chip live" : "status-chip gold"}>
            <span className="dot" aria-hidden="true" />
            {onTon ? "Settles on TON · fairness chain" : "On this device for now — preview round"}
          </span>
          {onTon ? <ChainChip /> : null}
          <span className="status-chip gold">
            {table.min} – {table.max} RISER
          </span>
          <span className="status-chip">Wagers from your vault</span>
          <span className="status-chip">Wins return to your vault</span>
          <span className="status-chip">Loss split 70 / 15 / 10 / 5</span>
        </div>
      </section>
      <Board table={table} />
    </div>
  );
}
