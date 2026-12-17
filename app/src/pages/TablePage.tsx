import { Link } from "@/lib/router";
import { Board } from "@/components/boards";
import { tableById } from "@/data/tables";

export function TablePage({ id }: { id: string }) {
  const table = tableById(id);

  if (!table) {
    return (
      <div>
        <p className="eyebrow">Covenant Floor</p>
        <h1 className="page-title">No such table</h1>
        <p className="lede">That table is not on this floor. The twelve that are, are one tap away.</p>
        <Link to="/" className="pill mt-6">
          Back to the floor
        </Link>
      </div>
    );
  }

  return (
    <div className="grid gap-6">
      <div className="table-head">
        <div className="table-head-main">
          <Link to="/" className="back-link">
            ← The floor
          </Link>
          <h1 className="page-title">{table.name}</h1>
          <p className="lede">{table.line}</p>
          <div className="hero-chips" style={{ marginTop: 18 }}>
            <span className="chip gold">
              {table.min} – {table.max} RISER
            </span>
            <span className="chip">Wagers from your vault</span>
            <span className="chip">Wins return to your vault</span>
          </div>
        </div>
        <div className="table-orb" aria-hidden="true">
          {table.mark}
        </div>
      </div>
      <Board table={table} />
    </div>
  );
}
