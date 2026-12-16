import type { ICompareRow } from "#/content/compare/types";
import { SupRefs } from "./sup-refs";

interface IFeatureTable {
  competitor: string;
  rows: ICompareRow[];
  numbers: Map<string, number>;
}

const td_cls = "align-top px-4 py-3";

function Cells({
  row,
  numbers,
}: {
  row: ICompareRow;
  numbers: Map<string, number>;
}) {
  return (
    <tr>
      <th
        scope="row"
        className="px-4 py-3 align-top font-bold text-gray-12 w-1/4"
      >
        {row.feature}
      </th>
      {/* only Better Giving's column is tinted, with the ledger's
          tinted-component step; the other platform's is neutral, not muted */}
      <td className={`${td_cls} bg-secondary`}>
        {row.better_giving}
        <SupRefs ids={row.better_giving_sources} numbers={numbers} />
      </td>
      <td className={td_cls}>
        {row.competitor}
        <SupRefs ids={row.competitor_sources} numbers={numbers} />
      </td>
    </tr>
  );
}

export function FeatureTable({ competitor, rows, numbers }: IFeatureTable) {
  const core = rows.filter((r) => r.core);
  const more = rows.filter((r) => !r.core);
  return (
    <div className="table-scroll">
      <table className="table">
        <thead>
          <tr>
            <th scope="col" className="min-w-36 px-4 py-3">
              Feature
            </th>
            <th
              scope="col"
              className="min-w-60 bg-secondary px-4 py-3 font-bold text-gray-12"
            >
              Better Giving
            </th>
            <th scope="col" className="min-w-60 px-4 py-3">
              {competitor}
            </th>
          </tr>
        </thead>
        <tbody>
          {core.map((r) => (
            <Cells key={r.feature} row={r} numbers={numbers} />
          ))}
          {more.length > 0 && (
            <tr>
              <th
                scope="colgroup"
                colSpan={3}
                className="bg-panel px-4 py-2 font-medium text-gray-11"
              >
                More on {competitor}
              </th>
            </tr>
          )}
          {more.map((r) => (
            <Cells key={r.feature} row={r} numbers={numbers} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
