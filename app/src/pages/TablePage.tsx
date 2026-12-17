import { Link } from "@/lib/router";
import { Board } from "@/components/boards";
import { tableById } from "@/data/tables";

export function TablePage({ id }: { id: string }) {
  const table = tableById(id);

  if (!table) {
    return (
      <div>
        <h1 className="page-title">No such table</h1>
        <Link to="/" className="mt-4 inline-flex text-lime">
          Back to the floor
        </Link>
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      <div>
        <Link to="/" className="eyebrow">
          Floor
        </Link>
        <h1 className="page-title">{table.name}</h1>
        <p className="lede">{table.line}</p>
      </div>
      <Board table={table} />
    </div>
  );
}
