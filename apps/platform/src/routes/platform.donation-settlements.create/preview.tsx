import {
  Actions,
  BareIconButton,
  Tab,
  TabList,
  TabPanel,
  Tabs,
} from "@better-giving/ui";
import {
  AlertCircleIcon,
  CodeIcon,
  MailIcon,
  MailXIcon,
  TableIcon,
  XIcon,
} from "lucide-react";
import { stock_text } from "@/donations/stock";
import { humanize } from "@/helpers/decimal";
import {
  derive_bank_amounts,
  format_iso_day,
  format_usd,
  HOUSE_EMAIL,
  local_today_iso,
} from "./bank-amounts";
import { BankStepper } from "./stepper";
import {
  FROM_LABEL,
  type IFormValues,
  type ISettlementPreview,
  is_bank_method,
  type TBankStep,
} from "./types";

const LABELS: Record<string, string> = {
  tip: "Tip",
  "base-fee": "Base fee",
  "fsa-fee": "FSA fee",
  lock: "Investment",
  liq: "Savings",
};

interface IPreviewProps {
  form: IFormValues;
  /** the donor of the pledge being settled, who the receipt goes to */
  pledge_donor?: { name: string; email: string };
  /** one per destination — a gift to a fund settles across its nonprofits */
  previews: ISettlementPreview[];
  submitting: boolean;
  error: string | null;
  on_back: () => void;
  on_edit_step?: (
    step: TBankStep,
    opts?: { focus_reference?: boolean }
  ) => void;
  on_close: () => void;
  on_confirm: () => void;
}

export function Preview({
  form,
  pledge_donor,
  previews,
  submitting,
  error,
  on_back,
  on_edit_step,
  on_close,
  on_confirm,
}: IPreviewProps) {
  const single = previews.length === 1 ? previews[0] : undefined;
  const bank = is_bank_method(form.from);
  const donor_email = form.donor_email.trim().toLowerCase();
  const has_donor_email = donor_email !== "" && donor_email !== HOUSE_EMAIL;

  if (bank && single) {
    return (
      <BankConfirm
        form={form}
        preview={single}
        submitting={submitting}
        error={error}
        on_back={on_back}
        on_edit_step={on_edit_step}
        on_close={on_close}
        on_confirm={on_confirm}
      />
    );
  }

  return (
    <div>
      <div className="p-5 sm:px-8 sm:py-6 flex flex-col gap-6 sm:gap-7">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-lg font-bold text-gray-12">
              Confirm settlement
            </h3>
            <p className="text-sm text-gray-11 mt-0.5">
              Review the records that will be created
            </p>
          </div>
          <BareIconButton
            aria-label="Close dialog"
            icon={<XIcon aria-hidden="true" />}
            size="sm"
            tip={false}
            disabled={submitting}
            onClick={on_close}
          />
        </div>

        {error && (
          <p role="alert" className="field-err text-destructive-subtle-fg">
            {error}
          </p>
        )}

        <RecordSection title="Donation">
          <KV
            label="Nonprofit"
            value={previews.map((p) => p.npo_name).join(", ")}
          />
          <KV
            label="Donor"
            value={pledge_donor?.name ?? (form.donor_name || "Anonymous")}
          />
          <KV label="Email" value={pledge_donor?.email ?? form.donor_email} />
          <KV label="Reference" value={form.reference} />
          {form.from === "stocks" && (
            <KV
              label="Shares"
              value={stock_text({
                name: form.stock_name,
                ticker: form.stock_ticker,
                shares: Number(form.stock_shares),
              })}
            />
          )}
          {(pledge_donor || form.from === "stocks") && (
            <KV label="Received" value={format_iso_day(form.received_on)} />
          )}
          {(pledge_donor || form.from === "stocks") && (
            <KV
              label="Tax receipt"
              value={
                pledge_donor
                  ? "Emailed to the donor with this date"
                  : has_donor_email
                    ? "Not emailed. A donor with an account under this email can request it."
                    : "Not emailed. Add the donor's email so they can request it from their account."
              }
            />
          )}
        </RecordSection>

        {single ? (
          <RecordsTabs preview={single} />
        ) : (
          previews.map((p, idx) => (
            <div key={idx}>
              <h4 className="text-sm font-semibold text-gray-11 mb-2">
                {p.npo_name}
              </h4>
              <RecordsTabs preview={p} />
            </div>
          ))
        )}
      </div>

      <Actions band>
        <button
          type="button"
          disabled={submitting}
          onClick={on_back}
          className="btn-secondary btn"
        >
          Back
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={on_confirm}
          className="btn btn-primary"
        >
          {submitting ? "Settling..." : "Confirm"}
        </button>
      </Actions>
    </div>
  );
}

interface IBankConfirmProps {
  form: IFormValues;
  preview: ISettlementPreview;
  submitting: boolean;
  error: string | null;
  on_back: () => void;
  on_edit_step?: (
    step: TBankStep,
    opts?: { focus_reference?: boolean }
  ) => void;
  on_close: () => void;
  on_confirm: () => void;
}

function BankConfirm({
  form,
  preview,
  submitting,
  error,
  on_back,
  on_edit_step,
  on_close,
  on_confirm,
}: IBankConfirmProps) {
  const derived = derive_bank_amounts(form);
  const txs = preview.txs as Record<string, unknown>[];
  const dist = txs.find((t) => t._record === "distribution");
  const fees =
    (dist?.fees as
      | { base?: number; fsa?: number; processing?: number }
      | undefined) ?? {};
  const base_fee = fees.base ?? 0;
  const fsa_fee = fees.fsa ?? 0;
  const credit_net = (dist?.net as number | undefined) ?? 0;

  const bal_txs = txs.filter((t) => t._record === "balance_tx");
  const payout = txs.find((t) => t._record === "payout");
  const is_pending_grant = !!payout && bal_txs.length === 0;

  const gross_display =
    derived.gross_cents !== null
      ? format_usd(derived.gross_cents)
      : `$${humanize(Number(form.gross || 0))}`;
  const incoming_cents = derived.incoming_cents ?? 0;
  const intermediary_cents = derived.intermediary_cents ?? 0;
  const posted_display =
    derived.net_cents !== null
      ? format_usd(derived.net_cents)
      : `$${humanize(Number(form.net || 0))}`;

  const received_label = format_iso_day(form.received_on);
  const settlement_label = format_iso_day(local_today_iso());
  const duplicate_ref = !!error && /already recorded/i.test(error);
  const send_receipt = form.receipt_to === "donor";

  const credit_parts = bal_txs.map((tx) => {
    const account = tx.account as string;
    const acct = LABELS[account] ?? account;
    if (account === "lock") {
      return `${acct} balance: ${humanize(tx.bal_begin as number)} to ${humanize(tx.bal_end as number)} units`;
    }
    return `${acct} balance: $${humanize(tx.bal_begin as number)} to $${humanize(tx.bal_end as number)}`;
  });
  if (payout && bal_txs.length > 0) {
    credit_parts.push(`Pending grant: $${humanize(payout.amount as number)}`);
  }
  const credit_subtitle = is_pending_grant
    ? `${preview.npo_name} · held for payout scheduling`
    : credit_parts.join(" · ");

  return (
    <div>
      <div className="p-5 sm:px-8 sm:py-6 flex flex-col gap-6 sm:gap-7">
        <div className="flex flex-col gap-3 sm:gap-3.5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="text-lg font-bold text-gray-12">
                Confirm settlement
              </h3>
              <p className="text-sm text-gray-11 mt-0.5">
                Review the credit, emails, and accounting records before
                recording.
              </p>
            </div>
            <BareIconButton
              aria-label="Close dialog"
              icon={<XIcon aria-hidden="true" />}
              size="sm"
              tip={false}
              disabled={submitting}
              onClick={on_close}
            />
          </div>
          <BankStepper
            active="confirm"
            on_select={
              submitting ? undefined : (target) => on_edit_step?.(target)
            }
          />
        </div>

        {error && (
          <div
            role="alert"
            className="bg-destructive-subtle border border-destructive-6 rounded p-3.5 flex items-start gap-2.5"
          >
            <AlertCircleIcon
              aria-hidden
              className="icon-sm text-destructive-subtle-fg mt-0.5"
            />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-destructive-subtle-fg">
                {error}
              </p>
              {duplicate_ref && (
                <>
                  <p className="text-xs text-gray-12 mt-0.5">
                    No new donation or credit was created. Your entries are
                    kept.
                  </p>
                  {on_edit_step && (
                    <button
                      type="button"
                      onClick={() =>
                        on_edit_step("bank", { focus_reference: true })
                      }
                      className="link text-xs font-semibold mt-1.5 cursor-pointer"
                    >
                      Edit bank transfer reference
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {/* Deposit to nonprofit credit waterfall */}
        <div className="bg-panel rounded p-4 sm:p-5 flex flex-col gap-3.5 sm:gap-4">
          <h4 className="text-base font-semibold text-gray-12">
            Deposit to nonprofit credit
          </h4>

          <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2.5 items-baseline">
            <span className="text-sm text-gray-11">Gross gift</span>
            <span className="text-sm text-right text-gray-11 figures">
              {gross_display}
            </span>

            <span className="text-sm text-gray-11">Incoming bank fee</span>
            <span className="text-sm text-right text-gray-11 figures">
              {incoming_cents > 0 ? `-${format_usd(incoming_cents)}` : "$0.00"}
            </span>

            <div>
              <div className="text-sm text-gray-11">Intermediary deduction</div>
              <div className="text-xs text-gray-11 mt-0.5">
                Middleman bank fee in transit
              </div>
            </div>
            <span className="text-sm text-right text-gray-11 figures">
              {intermediary_cents > 0
                ? `-${format_usd(intermediary_cents)}`
                : "$0.00"}
            </span>

            <div className="col-span-full border-t border-hairline my-0.5" />

            <div>
              <div className="text-sm font-semibold text-gray-12">
                Posted deposit
              </div>
              <div className="text-xs text-gray-11 mt-0.5">
                Final amount on our bank statement
              </div>
            </div>
            <span className="text-sm font-semibold text-right text-gray-12 figures">
              {posted_display}
            </span>

            {base_fee > 0 || fsa_fee > 0 ? (
              <>
                {base_fee > 0 && (
                  <>
                    <div>
                      <div className="text-sm text-gray-11">
                        Base fee (1.5%)
                      </div>
                      <div className="text-xs text-gray-11 mt-0.5">
                        Standard Better Giving platform fee
                      </div>
                    </div>
                    <span className="text-sm text-right text-gray-11 figures">
                      -${humanize(base_fee)}
                    </span>
                  </>
                )}
                {fsa_fee > 0 && (
                  <>
                    <div>
                      <div className="text-sm text-gray-11">
                        Fiscal sponsorship fee (2.9%)
                      </div>
                      <div className="text-xs text-gray-11 mt-0.5">
                        For nonprofits using Better Giving&apos;s 501(c)(3)
                      </div>
                    </div>
                    <span className="text-sm text-right text-gray-11 figures">
                      -${humanize(fsa_fee)}
                    </span>
                  </>
                )}
              </>
            ) : (
              <>
                <span className="text-sm text-gray-11">Platform fees</span>
                <span className="text-sm text-right text-gray-11 figures">
                  $0.00
                </span>
              </>
            )}

            <div className="col-span-full border-t border-hairline my-0.5" />

            <div>
              <div className="text-base font-bold text-gray-12">
                {is_pending_grant
                  ? "Assigned to pending grant"
                  : `Credited to ${preview.npo_name}`}
              </div>
              {credit_subtitle && (
                <div className="text-xs text-gray-11 mt-0.5">
                  {credit_subtitle}
                </div>
              )}
            </div>
            <span className="text-base font-bold text-right text-gray-12 figures">
              ${humanize(credit_net)}
            </span>
          </div>

          <div className="border-t border-hairline pt-2 text-xs text-gray-11">
            {is_pending_grant
              ? "Pending grant waits for payout scheduling. Future payout costs are separate."
              : "Future payout costs are handled separately when funds are disbursed."}
          </div>
        </div>

        {/* Notifications on confirm */}
        <section className="flex flex-col gap-2.5">
          <h4 className="text-base font-semibold text-gray-12">
            Notifications on confirm
          </h4>
          <div className="bg-card border border-hairline rounded overflow-hidden divide-y divide-hairline">
            <div className="px-3.5 py-3 sm:px-4 flex flex-col sm:flex-row sm:items-start justify-between gap-1.5 sm:gap-3">
              <div className="min-w-0">
                <div className="text-xs text-gray-11">Nonprofit</div>
                <div className="text-sm font-medium text-gray-12">
                  {preview.npo_name}
                </div>
                <div className="text-xs text-gray-11 mt-0.5">
                  Gift notice: confirms the donation was recorded. Not a payout
                  confirmation.
                </div>
              </div>
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success-subtle-fg shrink-0">
                <MailIcon aria-hidden className="icon-sm text-success" />
                Will send
              </span>
            </div>

            <div className="px-3.5 py-3 sm:px-4 flex flex-col sm:flex-row sm:items-start justify-between gap-1.5 sm:gap-3">
              <div className="min-w-0">
                <div className="text-xs text-gray-11">Donor</div>
                <div className="text-sm font-medium text-gray-12">
                  {form.donor_name.trim() || "Anonymous"}
                </div>
                {form.donor_email.trim() && (
                  <div className="text-xs text-gray-11">
                    {form.donor_email.trim()}
                  </div>
                )}
                <div className="text-xs text-gray-11 mt-0.5">
                  {send_receipt
                    ? `Tax receipt for ${gross_display} direct gift, dated ${received_label}.`
                    : "No tax receipt: non-direct gift or pending finance review."}
                </div>
              </div>
              {send_receipt ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success-subtle-fg shrink-0">
                  <MailIcon aria-hidden className="icon-sm text-success" />
                  Will send
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-11 shrink-0">
                  <MailXIcon aria-hidden className="icon-sm text-gray-11" />
                  Will not send
                </span>
              )}
            </div>
          </div>
        </section>

        {/* Record details */}
        <section className="flex flex-col gap-2.5">
          <h4 className="text-base font-semibold text-gray-12">
            Record details
          </h4>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3.5 sm:gap-y-4">
            <DetailItem label="Method" value={FROM_LABEL[form.from]} />
            <DetailItem label="Nonprofit" value={preview.npo_name} />
            <DetailItem
              label="Donor"
              value={form.donor_name.trim() || "Anonymous"}
            />
            <DetailItem
              label="Donor email"
              value={form.donor_email.trim() || "Not provided"}
            />
            <DetailItem
              label="Date received at bank"
              value={<span className="figures">{received_label}</span>}
              sub={
                send_receipt
                  ? "Shown on donor receipt"
                  : "Recorded as donation date"
              }
            />
            <DetailItem
              label="Settlement date"
              value={<span className="figures">{settlement_label}</span>}
              sub={
                is_pending_grant
                  ? "Date recorded for pending grant"
                  : "Date recorded in balances"
              }
            />
            <DetailItem
              label="Bank transfer reference"
              value={
                <span className="inline-flex items-center gap-1.5 flex-wrap">
                  <span
                    className={`font-mono ${
                      duplicate_ref
                        ? "text-destructive-subtle-fg font-semibold"
                        : ""
                    }`}
                  >
                    {form.reference.trim()}
                  </span>
                  <span className="badge-quiet">Private</span>
                </span>
              }
              sub="Internal only, hidden from donor and nonprofit"
            />
            <DetailItem
              label="Tax receipt"
              value={send_receipt ? "Send to named donor" : "Do not send"}
            />
          </dl>
        </section>

        <RecordsTabs preview={preview} />
      </div>

      <Actions band>
        <button
          type="button"
          disabled={submitting}
          onClick={on_back}
          className="btn-secondary btn"
        >
          Back
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={on_confirm}
          className="btn btn-primary"
        >
          {submitting ? "Settling..." : "Confirm"}
        </button>
      </Actions>
    </div>
  );
}

interface IDetailItemProps {
  label: string;
  value: React.ReactNode;
  sub?: string;
}

function DetailItem({ label, value, sub }: IDetailItemProps) {
  return (
    <div className="flex flex-col gap-0.5 min-w-0">
      <dt className="text-xs text-gray-11">{label}</dt>
      <dd className="text-sm text-gray-12 break-words">{value}</dd>
      {sub && <span className="text-xs text-gray-11">{sub}</span>}
    </div>
  );
}

interface IRecordsTabsProps {
  preview: ISettlementPreview;
}

function RecordsTabs({ preview }: IRecordsTabsProps) {
  return (
    <section>
      <Tabs defaultValue="table">
        <TabList aria-label="Records view" size="sm">
          <Tab value="table" classes="gap-1.5">
            <TableIcon aria-hidden className="icon-xs" />
            Records
          </Tab>
          <Tab value="json" classes="gap-1.5">
            <CodeIcon aria-hidden className="icon-xs" />
            JSON
          </Tab>
        </TabList>
        <TabPanel value="table" classes="pt-3">
          {/* bounded shell: inside a dialog, `.table` strips its own outer edge */}
          <div className="bg-card border border-hairline rounded table-scroll">
            <table className="table w-full">
              <thead>
                <tr>
                  <th className="text-left">Name</th>
                  <th className="text-right">Details</th>
                </tr>
              </thead>
              <tbody>
                {preview.txs.map((tx, idx) => (
                  <TxRow
                    key={idx}
                    tx={tx as Record<string, unknown>}
                    nav_price={preview.nav_price}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </TabPanel>

        <TabPanel value="json" classes="pt-3">
          <pre className="text-xs bg-panel rounded p-3 overflow-x-auto max-h-60 overflow-y-auto scrollbars">
            {JSON.stringify(preview.txs, null, 2)}
          </pre>
        </TabPanel>
      </Tabs>
    </section>
  );
}

interface ITxRowProps {
  tx: Record<string, unknown>;
  nav_price: number;
}

function TxRow({ tx, nav_price }: ITxRowProps) {
  const r = tx._record;
  if (r === "distribution") {
    return (
      <tr>
        <td>
          <div>Distribution</div>
          <div className="text-xs text-gray-11">Net donation record</div>
        </td>
        <td className="text-right figures">${humanize(tx.net as number)}</td>
      </tr>
    );
  }
  if (r === "revenue_log") {
    const type = tx.type as string;
    return (
      <tr>
        <td>
          <div>Revenue: {LABELS[type] ?? type}</div>
          {type === "fsa-fee" && (
            <div className="text-xs text-gray-11">Fiscal sponsorship fee</div>
          )}
        </td>
        <td className="text-right figures">
          ${humanize(tx.revenue as number)}
        </td>
      </tr>
    );
  }
  if (r === "commission") {
    return (
      <tr>
        <td>Commission: {(tx.referrer_user ?? tx.referrer_npo) as string}</td>
        <td className="text-right figures">${humanize(tx.amount as number)}</td>
      </tr>
    );
  }
  if (r === "balance_tx") {
    const account = tx.account as string;
    return (
      <tr>
        <td>
          {LABELS[account] ?? account}
          <span className="text-gray-11 ml-1">
            ({humanize(tx.bal_begin as number)} to{" "}
            {humanize(tx.bal_end as number)})
          </span>
        </td>
        <td className="text-right figures">
          +${humanize(tx.amount as number)}
          {account === "lock" && (
            <span className="text-gray-11 ml-1">
              ({humanize(tx.amount_units as number, 6)} units @ $
              {humanize(nav_price)}/unit)
            </span>
          )}
        </td>
      </tr>
    );
  }
  if (r === "payout") {
    return (
      <tr>
        <td>
          <div>Grant (pending)</div>
          <div className="text-xs text-gray-11">Queued for next payout</div>
        </td>
        <td className="text-right figures">${humanize(tx.amount as number)}</td>
      </tr>
    );
  }
  return null;
}

interface IRecordSectionProps {
  title: string;
  children: React.ReactNode;
}

function RecordSection({ title, children }: IRecordSectionProps) {
  return (
    <section>
      <h4 className="text-sm font-semibold text-gray-11 mb-2">{title}</h4>
      <div className="grid gap-1">{children}</div>
    </section>
  );
}

interface IKvProps {
  label: string;
  value: string;
}

function KV({ label, value }: IKvProps) {
  return (
    <div className="flex gap-4 text-sm">
      <span className="text-gray-11 w-20 shrink-0">{label}</span>
      <span>{value}</span>
    </div>
  );
}
