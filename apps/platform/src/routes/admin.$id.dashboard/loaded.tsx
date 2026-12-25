import { EmptyState } from "@better-giving/ui";
import { to_usd } from "@better-giving/ui/helpers";
import {
  Arrow as HoverArrow,
  Content as HoverContent,
} from "@better-giving/ui/hover-card";
import { Arrow, Content } from "@better-giving/ui/tooltip";
import { format } from "date-fns";
import {
  ArrowDownToLineIcon,
  ArrowLeftRightIcon,
  ArrowUpFromLineIcon,
} from "lucide-react";
import { Link, NavLink } from "react-router";
import { Cell, Pie, PieChart } from "recharts";
import { WarningCallout } from "#/components/warning-callout";
import { category_colors } from "#/pages/admin/ticker-category-colors";
import { use_admin_data } from "#/pages/admin/use-admin-data";
import type { TickerCategory } from "@/nav/interfaces";
import { group_by_category } from "@/nav/interfaces";
import { min_payout_amount } from "@/npo/schema";
import type { IReturnedPayouts } from "$/pg/queries/payout";
import type { DashboardData } from "./api";
import { GrantsTable } from "./common/grants-table";
import { PayoutsTable } from "./common/payouts-table";
import { Figure } from "./figure";
import { Payout } from "./payout";

interface Props extends DashboardData {
  classes?: string;
}

export function Loaded({ classes = "", ...props }: Props) {
  const data = use_admin_data();
  const payout_min = data?.endow.payout_minimum ?? min_payout_amount;

  return (
    <div className={classes}>
      {/* one notice at a time: awaiting repair, then charged back, then
          returned (with any bounced beside it), then bounced */}
      {props.awaiting_repair ? (
        <AwaitingNotice
          {...props.awaiting_repair}
          in_review={props.bank_in_review}
          classes="mb-4"
        />
      ) : props.charged_back ? (
        <ChargedBackNotice
          {...props.charged_back}
          in_review={props.bank_in_review}
          classes="mb-4"
        />
      ) : props.returned ? (
        <ReturnedNotice
          returned={props.returned}
          bounced={props.bounced}
          in_review={props.bank_in_review}
          classes="mb-4"
        />
      ) : (
        props.bounced &&
        props.bounce_hold && (
          <BouncedNotice
            bounced={props.bounced}
            in_review={props.bank_in_review}
            classes="mb-4"
          />
        )
      )}
      <div className="grid gap-4 @lg:grid-cols-2">
        <Figure
          title="Savings"
          to="../savings"
          tooltip={
            <Content className="text-sm max-w-xs">
              Savings earn variable interest. Better Giving is not a bank.
              <Arrow />
            </Content>
          }
          amount={to_usd(props.bal_liq, 2)}
        />
        <Figure
          title="Investments"
          to="../investments"
          hover_content={
            <HoverContent className="text-sm w-80 max-w-[calc(100vw-2rem)] max-h-(--available-height) flex flex-col">
              <div className="min-h-0 overflow-y-auto scrollbars">
                <span className="block mb-2 font-medium">
                  Portfolio composition
                </span>
                {(() => {
                  const groups = group_by_category(
                    props.composition,
                    props.total_inv_value
                  ).filter((g) => g.pct > 0);
                  const pie_data = groups.map((g) => ({
                    category: g.category,
                    pct: g.pct,
                  }));
                  return (
                    <>
                      <PieChart width={150} height={150} className="mx-auto">
                        <Pie
                          data={pie_data}
                          dataKey="pct"
                          nameKey="category"
                          cx="50%"
                          cy="50%"
                          innerRadius={30}
                          outerRadius={55}
                          strokeWidth={0}
                        >
                          {pie_data.map((d) => (
                            <Cell
                              key={d.category}
                              fill={
                                category_colors[d.category as TickerCategory] ??
                                category_colors.other
                              }
                            />
                          ))}
                        </Pie>
                      </PieChart>
                      {groups.map((g) => (
                        <div key={g.category} className="mb-2 last:mb-0">
                          <div className="flex items-center justify-between font-medium">
                            <span className="flex items-center gap-1.5 capitalize">
                              <span
                                className="inline-block size-2.5 rounded-full"
                                style={{
                                  backgroundColor:
                                    category_colors[
                                      g.category as TickerCategory
                                    ] ?? category_colors.other,
                                }}
                              />
                              {g.category.replace("_", " ")}
                            </span>
                            <span>{g.pct.toFixed(1)}%</span>
                          </div>
                        </div>
                      ))}
                    </>
                  );
                })()}
              </div>
              <HoverArrow />
            </HoverContent>
          }
          amount={to_usd(props.bal_lock, 2)}
        />
      </div>
      <div className="grid grid-cols-3 gap-2 sm:gap-3 mt-4">
        <NavLink
          to="deposit"
          className="btn btn-secondary min-w-0 flex-col gap-1 px-2 sm:flex-row sm:gap-2 sm:px-6"
        >
          <ArrowUpFromLineIcon className="icon-md" />
          Deposit
        </NavLink>
        <NavLink
          to="withdraw"
          className="btn btn-secondary min-w-0 flex-col gap-1 px-2 sm:flex-row sm:gap-2 sm:px-6"
        >
          <ArrowDownToLineIcon className="icon-md" />
          Withdraw
        </NavLink>
        <NavLink
          to="transfer"
          className="btn btn-secondary min-w-0 flex-col gap-1 px-2 sm:flex-row sm:gap-2 sm:px-6"
        >
          <ArrowLeftRightIcon className="icon-md" />
          Transfer
        </NavLink>
      </div>

      {/** div scopes when the sticky header ends */}
      <div className="@container/period mt-10 grid gap-8">
        <section>
          <div className="flex items-center gap-x-2 mb-2">
            <h4 className="text-lg">Grant items</h4>
            {props.recent_payouts.items.length > 0 && (
              <NavLink to="payouts" className="text-primary text-sm">
                see all
              </NavLink>
            )}
          </div>

          {props.recent_payouts.items.length > 0 ? (
            <PayoutsTable items={props.recent_payouts.items} />
          ) : (
            <div className="bg-card rounded border border-hairline px-4">
              <EmptyState>No grant items yet</EmptyState>
            </div>
          )}

          {/* no bank: what is held is news before any payout exists */}
          {(props.recent_payouts.items.length > 0 ||
            props.payout_to.kind !== "bank") && (
            <div className="mt-3">
              {props.payout_to.kind === "bank" && props.charged_back ? (
                <ChargedBackHold in_review={props.bank_in_review} />
              ) : props.payout_to.kind === "bank" &&
                ((props.return_hold && !props.bounce_hold) ||
                  (props.bounce_hold &&
                    (props.returned || props.bank_in_review))) ? (
                <ReturnHold />
              ) : props.payout_to.kind === "bank" && props.bounce_hold ? (
                <BounceHold count={props.bounced?.count ?? 1} />
              ) : (
                <Payout
                  next_payout={props.next_payout}
                  bal_cash={props.bal_cash}
                  threshold={payout_min}
                  to={props.payout_to}
                  bank_pending={props.bank_pending}
                  by_hand={props.by_hand}
                />
              )}
            </div>
          )}
        </section>

        <section>
          <div className="flex items-center gap-x-2 mb-2">
            <h4 className="text-lg">Payout history</h4>
            {props.recent_settlements.next &&
              props.recent_settlements.items.length > 0 && (
                <NavLink to="grants" className="text-primary text-sm">
                  see all
                </NavLink>
              )}
          </div>
          {props.recent_settlements.items.length > 0 ? (
            <GrantsTable items={props.recent_settlements.items} />
          ) : (
            <div className="bg-card rounded border border-hairline px-4">
              <EmptyState>No payout records yet</EmptyState>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

interface IReturnedNotice {
  returned: IReturnedPayouts;
  /** payouts still on their way back: the one notice counts them too */
  bounced?: IReturnedPayouts | null;
  /** new bank details are filed, so there is nothing left to update */
  in_review: boolean;
  classes?: string;
}

function ReturnedNotice({
  returned,
  bounced,
  in_review,
  classes = "",
}: IReturnedNotice) {
  const total = to_usd(returned.total + (bounced?.total ?? 0), 2);
  const one = returned.count === 1;
  const next = bounced
    ? `${in_review ? "Your new bank details are under review. Once they're" : "Update your bank details. Once the new ones are"} approved, each payout goes out again when its money is back in your balance.`
    : in_review
      ? `Your new bank details are under review. Once they're approved, the ${one ? "payout goes" : "payouts go"} out again.`
      : `Update your bank details, and ${one ? "it goes" : "they go"} out again once the new ones are approved.`;
  return (
    <WarningCallout
      title="Your bank sent a payout back"
      classes={classes}
      action={
        <Link to="../banking" className="btn btn-primary btn-sm">
          {in_review ? "View bank details" : "Update bank details"}
        </Link>
      }
    >
      {bounced
        ? `${returned.count + bounced.count} payouts (${total}) didn't reach your bank account: ${returned.count} back in your balance and ${bounced.count} still on the way back. ${next}`
        : returned.count === 1
          ? `${total} from ${format(returned.latest_date, "MMM d")} didn't reach your bank account, so it's back in your balance. ${next}`
          : `${returned.count} payouts (${total}) didn't reach your bank account, so they're back in your balance. ${next}`}
    </WarningCallout>
  );
}

interface IBouncedNotice {
  bounced: IReturnedPayouts;
  in_review: boolean;
  classes?: string;
}

/** wise reports a transfer bounced: the npo is held, and the bank may still be fixed */
function BouncedNotice({ bounced, in_review, classes = "" }: IBouncedNotice) {
  const total = to_usd(bounced.total, 2);
  const next = in_review
    ? "Your new bank details are under review."
    : "Update your bank details. Once the new ones are approved, the money goes out again when it's back in your balance.";
  return (
    <WarningCallout
      title="Your bank didn't accept a payout"
      classes={classes}
      action={
        <Link to="../banking" className="btn btn-primary btn-sm">
          {in_review ? "View bank details" : "Update bank details"}
        </Link>
      }
    >
      {bounced.count === 1
        ? `${total} from ${format(bounced.latest_date, "MMM d")} couldn't be delivered to your bank account and is on its way back to your balance. ${next}`
        : `${bounced.count} payouts (${total}) couldn't be delivered to your bank account and are on their way back to your balance. ${next}`}
    </WarningCallout>
  );
}

interface IAwaitingNotice {
  amount: number;
  date: string;
  in_review: boolean;
  classes?: string;
}

/** a transfer came back and which donations it covered is still being checked */
export function AwaitingNotice({
  amount,
  date,
  in_review,
  classes = "",
}: IAwaitingNotice) {
  return (
    <WarningCallout
      title="Your bank sent a payout back"
      classes={classes}
      action={
        <Link to="../banking" className="btn btn-primary btn-sm">
          {in_review ? "View bank details" : "Update bank details"}
        </Link>
      }
    >
      {`${to_usd(amount, 2)} from ${format(date, "MMM d")} didn't reach your bank account. We're checking which donations it covered and will add them back to your balance. ${
        in_review
          ? "Your new bank details are under review, and payouts are paused until they're approved."
          : "Payouts are paused until you update your bank details and the new ones are approved."
      }`}
    </WarningCallout>
  );
}

interface IBounceHold {
  count: number;
}

/** a bounce is open and no new bank details are filed: payouts wait on how it resolves */
function BounceHold({ count }: IBounceHold) {
  return (
    <p className="text-sm">
      {count === 1
        ? "Payouts are paused while this payout comes back to your balance."
        : "Payouts are paused while these payouts come back to your balance."}{" "}
      Donations wait in your Better Giving balance. Nothing is lost.
    </p>
  );
}

interface IChargedBackHold {
  in_review: boolean;
}

/** the transfer was reversed for good: the money is not accounted for, so no "nothing is lost" */
function ChargedBackHold({ in_review }: IChargedBackHold) {
  if (in_review) {
    return (
      <p className="text-sm">
        Payouts are on hold until your new{" "}
        <Link to="../banking" className="link font-medium">
          bank account
        </Link>{" "}
        is approved. Donations wait in your Better Giving balance.
      </p>
    );
  }
  return (
    <p className="text-sm">
      Payouts are on hold until you add a different{" "}
      <Link to="../banking" className="link font-medium">
        bank account
      </Link>{" "}
      and it's approved. Donations wait in your Better Giving balance.
    </p>
  );
}

interface IChargedBackNotice {
  amount: number;
  date: string;
  in_review: boolean;
  classes?: string;
}

/** a transfer was reversed after it was sent: nothing is credited, and ops sorts it out by hand */
function ChargedBackNotice({
  amount,
  date,
  in_review,
  classes = "",
}: IChargedBackNotice) {
  return (
    <WarningCallout
      title="A payout was reversed"
      classes={classes}
      action={
        <Link to="../banking" className="btn btn-primary btn-sm">
          {in_review ? "View bank details" : "Add bank account"}
        </Link>
      }
    >
      {`${to_usd(amount, 2)} from ${format(date, "MMM d")} was reversed after it was sent, and it hasn't come back to your balance. We're sorting it out by hand. ${
        in_review
          ? "Your new bank account is under review, and payouts stay paused until it's approved."
          : "Payouts stay paused until you add a different bank account and it's approved."
      }`}
    </WarningCallout>
  );
}

function ReturnHold() {
  return (
    <p className="text-sm">
      Payouts are on hold until your{" "}
      <Link to="../banking" className="link font-medium">
        new bank details
      </Link>{" "}
      are approved. Donations wait in your Better Giving balance. Nothing is
      lost.
    </p>
  );
}
