import { EmptyState } from "@better-giving/ui";
import { format } from "date-fns";
import { href, Link } from "react-router";
import { humanize } from "@/helpers/decimal";
import type { Referred } from "@/types/referrals";

interface Props {
  classes?: string;
  npos: Referred[];
}

export function Nonprofits({ classes = "", npos }: Props) {
  const rows = npos.map((npo) => {
    const now = new Date();
    const expiry = new Date(npo.up_until);

    return (
      <tr key={npo.id}>
        <td className="text-sm">
          <Link
            to={href("/org/:org", { org: npo.id.toString() })}
            className="link"
          >
            {npo.name}
          </Link>
        </td>
        <td className="num text-sm">${humanize(npo.ltd)}</td>
        <td
          className={`text-sm ${now > expiry ? "text-destructive-subtle-fg" : "text-success-subtle-fg"}`}
        >
          {now > expiry ? "Ended" : `ends in ${format(expiry, "PP")}`}
        </td>
      </tr>
    );
  });
  return (
    <div className={classes}>
      <h2 className="text-2xl mb-4">Onboarded nonprofits</h2>
      {rows.length > 0 ? (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th className="num">Earnings</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>{rows}</tbody>
          </table>
        </div>
      ) : (
        <div className="bg-card rounded border border-hairline px-4">
          <EmptyState>No nonprofits onboarded yet</EmptyState>
        </div>
      )}
    </div>
  );
}
