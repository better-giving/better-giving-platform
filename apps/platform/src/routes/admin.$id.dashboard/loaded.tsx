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
import { PayoutsTable } from "#/routes/admin.$id.dashboard_.payouts/common/payouts-table";
import type { TickerCategory } from "@/nav/interfaces";
import { group_by_category } from "@/nav/interfaces";
import { min_payout_amount } from "@/npo/schema";
import type { IReturnedPayouts } from "$/pg/queries/payout";
import type { DashboardData } from "./api";
import { GrantsTable } from "./common/grants-table";
import { Figure } from "./figure";
import { Payout } from "./payout";

interface Props extends DashboardData {
  classes?: string;
}

export function Loaded({ classes = "", ...props }: Props) {
  const data = use_admin_data();
  const payout_min = data?.endow.payout_minimum ?? min_payout_amount;
  // a hosted nonprofit's landing is its balances, what is owed next and what
  // was paid: its other numbers are on its own site
  const hosted = !!data?.site_menu;
  const move_btn = hosted
    ? "btn btn-secondary min-w-0 max-[375px]:flex-col max-[375px]:gap-1 px-2 sm:px-6"
    : "btn btn-secondary min-w-0 flex-col gap-1 px-2 sm:flex-row sm:gap-2 sm:px-6";

  return (
    <div className={classes}>
      {/* one notice at a time: awaiting repair, then charged back, then
          returned (with any bounced beside it), then bounced */}
      {props.awaiting_repair ? (
        <AwaitingNotice {...props.awaiting_repair} classes="mb-4" />
      ) : props.charged_back ? (
        <ChargedBackNotice {...props.charged_back} classes="mb-4" />
      ) : props.returned ? (
        <ReturnedNotice
          returned={props.returned}
          bounced={props.bounced}
          classes="mb-4"
        />
      ) : (
        props.bounced &&
        props.bounce_hold && (
          <BouncedNotice bounced={props.bounced} classes="mb-4" />
        )
      )}
      <div className="grid gap-4 @lg:grid-cols-2">
        {hosted ? (
          <>
            <Figure title="Savings" amount={to_usd(props.bal_liq, 2)} />
            <Figure title="Investments" amount={to_usd(props.bal_lock, 2)} />
          </>
        ) : (
          <>
            <Figure
              title="Savings"
              to="../savings"
              tooltip={
                <Content className="text-sm max-w-xs">
                  Funds held in Fidelity Government Money Market (SPAXX)
                  consisting of cash, US Government Securities and Repurchase
                  Agreements
                  <Arrow />
                </Content>
              }
              amount={to_usd(props.bal_liq, 2)}
            />
            <Figure
              title="Investments"
              to="../investments"
              hover_content={
                <HoverContent className="text-sm w-80 max-w-[calc(100vw-2rem)] max-h-[calc(100vh-2rem)] overflow-y-auto scrollbars">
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
                                  category_colors[
                                    d.category as TickerCategory
                                  ] ?? category_colors.other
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
                  <HoverArrow />
                </HoverContent>
              }
              amount={to_usd(props.bal_lock, 2)}
            />
          </>
        )}
      </div>
      <div
        className={`grid grid-cols-3 gap-2 sm:gap-3 ${hosted ? "mt-5" : "mt-4"}`}
      >
        <NavLink to="deposit" className={move_btn}>
          <ArrowUpFromLineIcon className="icon-sm" />
          Deposit
        </NavLink>
        <NavLink to="withdraw" className={move_btn}>
          <ArrowDownToLineIcon className="icon-sm" />
          Withdraw
        </NavLink>
        <NavLink to="transfer" className={move_btn}>
          <ArrowLeftRightIcon className="icon-sm" />
          Transfer
        </NavLink>
      </div>

      {/** div scopes when the sticky header ends */}
      <div
        className={`@container/period grid ${hosted ? "mt-5 gap-6" : "mt-10 gap-8"}`}
      >
        <section>
          <div className="flex items-center gap-x-2 mb-2">
            <h4 className="text-lg">Grant items</h4>
            {props.recent_payouts.items.length > 0 && (
              <NavLink to="payouts" className="link text-sm">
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
                <ChargedBackHold />
              ) : props.payout_to.kind === "bank" &&
                ((props.return_hold && !props.bounce_hold) ||
                  (props.bounce_hold && props.returned)) ? (
                <ReturnHold />
              ) : props.payout_to.kind === "bank" && props.bounce_hold ? (
                <BounceHold count={props.bounced?.count ?? 1} />
              ) : hosted && props.payout_to.kind === "bank" ? (
                <NextPayout
                  date={props.next_payout}
                  bal_cash={props.bal_cash}
                  threshold={payout_min}
                />
              ) : (
                <Payout
                  next_payout={props.next_payout}
                  bal_cash={props.bal_cash}
                  threshold={payout_min}
                  to={props.payout_to}
                  bank_pending={props.bank_pending}
                />
              )}
            </div>
          )}
        </section>

        <section>
          <div className="flex items-center gap-x-2 mb-2">
            <h4 className="text-lg">Payout history</h4>
            {(hosted || props.recent_settlements.next) &&
              props.recent_settlements.items.length > 0 && (
                <NavLink to="grants" className="link text-sm">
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
  classes?: string;
}

function ReturnedNotice({ returned, bounced, classes = "" }: IReturnedNotice) {
  const total = to_usd(returned.total + (bounced?.total ?? 0), 2);
  return (
    <WarningCallout
      title="Your bank sent a payout back"
      classes={classes}
      action={
        <Link to="../banking" className="btn btn-primary btn-sm">
          Update bank details
        </Link>
      }
    >
      {bounced
        ? `${returned.count + bounced.count} payouts (${total}) didn't reach your bank account: ${returned.count} back in your balance and ${bounced.count} still on the way back. Update your bank details, and they go out again once the new ones are approved.`
        : returned.count === 1
          ? `${total} from ${format(returned.latest_date, "MMM d")} didn't reach your bank account, so it's back in your balance. Update your bank details, and it goes out again once the new ones are approved.`
          : `${returned.count} payouts (${total}) didn't reach your bank account, so they're back in your balance. Update your bank details, and they go out again once the new ones are approved.`}
    </WarningCallout>
  );
}

interface IBouncedNotice {
  bounced: IReturnedPayouts;
  classes?: string;
}

/** wise reports a transfer bounced: the npo is held, and the bank may still be fixed */
function BouncedNotice({ bounced, classes = "" }: IBouncedNotice) {
  const total = to_usd(bounced.total, 2);
  return (
    <WarningCallout
      title="Your bank didn't accept a payout"
      classes={classes}
      action={
        <Link to="../banking" className="btn btn-primary btn-sm">
          Check bank details
        </Link>
      }
    >
      {bounced.count === 1
        ? `${total} from ${format(bounced.latest_date, "MMM d")} couldn't be delivered to your bank account and is on its way back to your balance. Check your bank details and update them if they're wrong.`
        : `${bounced.count} payouts (${total}) couldn't be delivered to your bank account and are on their way back to your balance. Check your bank details and update them if they're wrong.`}
    </WarningCallout>
  );
}

interface IAwaitingNotice {
  amount: number;
  date: string;
  classes?: string;
}

/** a transfer came back and which donations it covered is still being checked */
export function AwaitingNotice({
  amount,
  date,
  classes = "",
}: IAwaitingNotice) {
  return (
    <WarningCallout
      title="Your bank sent a payout back"
      classes={classes}
      action={
        <Link to="../banking" className="btn btn-primary btn-sm">
          Update bank details
        </Link>
      }
    >
      {`${to_usd(amount, 2)} from ${format(date, "MMM d")} didn't reach your bank account. We're checking which donations it covered and will add them back to your balance. Payouts are paused until you update your bank details and the new ones are approved.`}
    </WarningCallout>
  );
}

interface IBounceHold {
  count: number;
}

/** a bounce is open: payouts wait on how it resolves, which needs nothing new approved yet */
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

/** the transfer was reversed for good: the money is not accounted for, so no "nothing is lost" */
function ChargedBackHold() {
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
  classes?: string;
}

/** a transfer was reversed after it was sent: nothing is credited, and ops sorts it out by hand */
function ChargedBackNotice({ amount, date, classes = "" }: IChargedBackNotice) {
  return (
    <WarningCallout
      title="A payout was reversed"
      classes={classes}
      action={
        <Link to="../banking" className="btn btn-primary btn-sm">
          Add bank account
        </Link>
      }
    >
      {`${to_usd(amount, 2)} from ${format(date, "MMM d")} was reversed after it was sent, and it hasn't come back to your balance. We're sorting it out by hand. Payouts stay paused until you add a different bank account and it's approved.`}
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

interface INextPayout {
  bal_cash: number;
  threshold: number;
  date: string;
}

/** when the next payout goes out and what it waits on, as one line. the
 * minimum opens its own edit, as the bar's pencil does for other nonprofits */
function NextPayout({ bal_cash, threshold, date }: INextPayout) {
  const day = format(date, "PP");
  const min = (
    <Link
      to={{ pathname: "payout-min", search: `?min=${threshold}` }}
      replace
      preventScrollReset
      className="link"
    >
      {to_usd(threshold, 2)} minimum
    </Link>
  );
  return (
    <p className="text-sm text-gray-11">
      {bal_cash < threshold ? (
        <>
          Next payout is {day}, if your balance reaches the {min} by then. It's
          at {to_usd(bal_cash, 2)} now.
        </>
      ) : (
        <>
          Next payout is {day}, once {to_usd(bal_cash, 2)} clears the {min}.
        </>
      )}
    </p>
  );
}
