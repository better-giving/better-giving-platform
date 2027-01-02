import { BareIconButton, SplitDonut } from "@better-giving/ui";
import { Link } from "react-router";
import type { IAllocation } from "@/donations";

interface Props {
  allocation: IAllocation;
  /** outer placement and display */
  classes?: string;
}

/** the donut's inks go by place: gray, warning, success */
export const shares = (x: IAllocation) => [x.cash, x.liq, x.lock] as const;

const link_name = (x: IAllocation) =>
  `Edit allocation: Grants ${x.cash}%, Savings ${x.liq}%, Investments ${x.lock}%`;

const link_props = {
  to: "edit-alloc",
  replace: true,
  preventScrollReset: true,
};

/** the donut alone, for the table's heading */
export function AllocationDonut({ allocation, classes }: Props) {
  return (
    <BareIconButton
      {...link_props}
      aria-label={link_name(allocation)}
      icon={<SplitDonut shares={shares(allocation)} />}
      size="xs-plus"
      tip={false}
      classes={classes}
    />
  );
}

/** the donut with its word, for a page too narrow to show the table's
 *  allocation column at once. a `Link`: `Button`'s link form takes neither
 *  `replace` nor `preventScrollReset` */
export function AllocationButton({ allocation, classes = "" }: Props) {
  return (
    <Link
      {...link_props}
      aria-label={link_name(allocation)}
      className={`btn btn-secondary ${classes}`}
    >
      <SplitDonut shares={shares(allocation)} />
      Allocation
    </Link>
  );
}
