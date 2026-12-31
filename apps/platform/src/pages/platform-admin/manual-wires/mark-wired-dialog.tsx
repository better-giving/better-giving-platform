import { Copier, DateField, Field, Modal, Select } from "@better-giving/ui";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { format } from "date-fns";
import {
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
} from "react";
import {
  type Control,
  useController,
  useForm,
  useWatch,
} from "react-hook-form";
import * as v from "valibot";
import { useMoneyInput } from "#/components/money-field";
import { DialogActions } from "#/pages/platform-admin/owed/dialog-actions";
import { use_submit_once } from "#/pages/platform-admin/owed/use-submit-once";
import { toPP } from "@/helpers/date";
import { snap, to_units } from "@/helpers/decimal";
import type { IManualWireRow, IWireDetails, IWirePayout } from "@/manual-wire";
import { WIRE_PROVIDERS } from "@/payouts";
import { usd } from "./wires-table";

export interface IMarkWiredValues {
  /** YYYY-MM-DD */
  wire_date: string;
  wire_fee: number;
  provider: string;
  provider_tx_id: string;
  amount_sent: number;
  /** the payouts the dialog showed at submit: the wire settles these */
  payout_ids: string[];
}

export interface IMarkWiredDialog {
  open: boolean;
  row: IManualWireRow | null;
  /** who the wire can be sent through */
  providers?: readonly string[];
  /** true while the request is in flight: holds the dialog open */
  submitting: boolean;
  /** the refusal the last request came back with */
  error?: string;
  on_submit: (values: IMarkWiredValues) => void;
  on_close: () => void;
  /** see `Modal`'s `returnFocusFallback` */
  return_focus_fallback?: () => HTMLElement | null;
}

/** a deduction as the summary writes it: "−$612.40", "−$0.00" */
const less = (n: number) => `\u2212${usd(n)}`;

/** what the wire must carry: the net total less the fee; a blank fee is $0 */
const to_send = (net: number, fee: string) => snap(net - (Number(fee) || 0));

const required_text = v.pipe(v.string(), v.trim(), v.nonEmpty("required"));

const wired_schema = (net: number, providers: readonly string[]) =>
  v.pipe(
    v.object({
      wire_date: v.pipe(v.string(), v.nonEmpty("required")),
      // money is checked as the plain decimal the mask stores and converted
      // at submit: the resolver's types hand the handler the input shape. the
      // mask refuses a minus, so a fee can't go below zero
      wire_fee: v.pipe(v.string(), v.nonEmpty("required")),
      provider: v.pipe(
        v.string(),
        v.check((p) => providers.includes(p), "required")
      ),
      provider_tx_id: required_text,
      amount_sent: v.pipe(v.string(), v.nonEmpty("required")),
    }),
    v.forward(
      v.partialCheck(
        [["wire_fee"], ["amount_sent"]],
        (x) =>
          to_units(Number(x.amount_sent), 2) ===
          to_units(to_send(net, x.wire_fee), 2),
        (issue) => {
          const fee = (issue.input as { wire_fee: string }).wire_fee;
          return `enter ${usd(to_send(net, fee))}, the net total less the wire fee`;
        }
      ),
      ["amount_sent"]
    )
  );

type TForm = v.InferOutput<ReturnType<typeof wired_schema>>;

/** where focus last was inside the dialog: the element, and how to find the
 * field again if React replaces its element */
export interface ILastFocus {
  el: HTMLElement | null;
  key: string | null;
}

const key_of = (el: HTMLElement) => {
  const name = el.getAttribute("name");
  if (name) return `[name="${CSS.escape(name)}"]`;
  const label = el.getAttribute("aria-label");
  return label ? `[aria-label="${CSS.escape(label)}"]` : null;
};

const last_in = (dialog: HTMLElement, last: ILastFocus) => {
  if (last.el?.isConnected && dialog.contains(last.el)) return last.el;
  return last.key ? dialog.querySelector<HTMLElement>(last.key) : null;
};

/**
 * what the focus trap focuses when it arms, and every time it pulls focus
 * back: wherever focus is now if that is inside the dialog, else where it last
 * was inside the dialog, and only on first open the date's month segment. the
 * trap must never send focus to the date once the admin is in the form: the
 * next keystrokes would land in it, and the wire date is a money record.
 * `dialog` is this dialog's own content, found from its form: the page can
 * hold other `role="dialog"` elements
 */
export function initial_focus(
  dialog: HTMLElement | null,
  last: ILastFocus
): HTMLElement | null {
  if (!dialog) return document.body;
  const active = document.activeElement;
  if (active instanceof HTMLElement && dialog.contains(active)) return active;
  return (
    last_in(dialog, last) ??
    dialog.querySelector<HTMLElement>('[role="spinbutton"]') ??
    dialog
  );
}

export function MarkWiredDialog({
  open,
  row,
  submitting,
  on_close,
  return_focus_fallback,
  providers = WIRE_PROVIDERS,
  ...rest
}: IMarkWiredDialog) {
  const form = useRef<HTMLFormElement>(null);
  const dialog_of = useCallback(
    () => form.current?.closest<HTMLElement>('[role="dialog"]') ?? null,
    []
  );
  const last_focused = useRef<ILastFocus>({ el: null, key: null });
  useEffect(() => {
    if (!open) return;
    last_focused.current = { el: null, key: null };
    const note = (e: FocusEvent) => {
      const el = e.target;
      if (el instanceof HTMLElement && dialog_of()?.contains(el))
        last_focused.current = { el, key: key_of(el) };
    };
    // a field that loses focus to nothing (a blur between two fills, an
    // element replaced under it) gets it back, in a microtask so a focus move
    // already under way wins: only focus left on <body> is put back
    const keep = (e: FocusEvent) => {
      const el = e.target;
      if (e.relatedTarget || !(el instanceof HTMLElement)) return;
      if (!dialog_of()?.contains(el)) return;
      queueMicrotask(() => {
        const dialog = dialog_of();
        if (dialog?.dataset.state !== "open") return;
        if (document.activeElement !== document.body) return;
        last_in(dialog, last_focused.current)?.focus({ preventScroll: true });
      });
    };
    document.addEventListener("focusin", note, true);
    document.addEventListener("focusout", keep, true);
    return () => {
      document.removeEventListener("focusin", note, true);
      document.removeEventListener("focusout", keep, true);
    };
  }, [open, dialog_of]);
  return (
    <Modal
      open={open}
      onClose={on_close}
      busy={submitting}
      initialFocusEl={() => initial_focus(dialog_of(), last_focused.current)}
      returnFocusFallback={return_focus_fallback}
      classes="bg-popover"
    >
      {row && (
        <Body
          // keyed by the nonprofit, not the row object: a revalidated row
          // (its payouts changed) keeps what was typed, and the summary and
          // the amount check follow the new figures
          key={row.npo_id}
          row={row}
          providers={providers}
          submitting={submitting}
          on_close={on_close}
          form_ref={form}
          {...rest}
        />
      )}
    </Modal>
  );
}

interface IBody extends Pick<
  IMarkWiredDialog,
  "submitting" | "error" | "on_submit" | "on_close"
> {
  row: IManualWireRow;
  providers: readonly string[];
  /** the dialog finds its own content through this */
  form_ref: RefObject<HTMLFormElement | null>;
}

function Body({
  row,
  providers,
  form_ref,
  submitting,
  error,
  on_submit,
  on_close,
}: IBody) {
  const schema = useMemo(
    () => wired_schema(row.net, providers),
    [row.net, providers]
  );
  const options = useMemo(() => [...providers], [providers]);
  const {
    register,
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<TForm>({
    resolver: valibotResolver(schema),
    defaultValues: {
      wire_date: format(new Date(), "yyyy-MM-dd"),
      wire_fee: "0.00",
      provider: providers.length === 1 ? providers[0] : "",
      provider_tx_id: "",
      amount_sent: "",
    },
  });
  const { field: date } = useController({ control, name: "wire_date" });
  const { field: provider } = useController({ control, name: "provider" });
  const fee = useWatch({ control, name: "wire_fee" });
  const submit_once = use_submit_once(submitting, error);

  return (
    <form
      ref={form_ref}
      onSubmit={handleSubmit((x) =>
        submit_once(() =>
          on_submit({
            ...x,
            wire_fee: Number(x.wire_fee),
            amount_sent: Number(x.amount_sent),
            payout_ids: row.payouts.map((p) => p.id),
          })
        )
      )}
    >
      <div className="p-6 sm:p-8 grid gap-4">
        <h3 className="text-lg font-bold">Mark wired</h3>
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-gray-11">Nonprofit</dt>
          {/* "SXM Paws · 1293826" on one line; below sm the id drops under
              the name as "ID 1293826" */}
          <dd className="font-semibold">
            {row.name}
            <span className="max-sm:block max-sm:text-xs max-sm:font-normal max-sm:text-gray-11">
              <span className="max-sm:hidden"> · </span>
              <span className="sm:hidden">ID </span>
              {row.npo_id}
            </span>
          </dd>
          {!row.details && (
            <>
              <dt className="text-gray-11">Bank account</dt>
              <dd className="font-semibold">{row.bank}</dd>
            </>
          )}
          {/* it can be newer than the saved details, so staff see both */}
          {row.other_bank && (
            <>
              <dt className="text-gray-11">Default bank account</dt>
              <dd className="font-semibold">{row.other_bank}</dd>
            </>
          )}
        </dl>
        {row.details && <WireDetails details={row.details} />}
        <DateField
          label="Wire date"
          required
          value={date.value}
          onChange={date.onChange}
          error={errors.wire_date?.message}
        />
        <MoneyInput
          control={control}
          name="wire_fee"
          label="Wire fee"
          sub="Paid by the nonprofit"
          error={errors.wire_fee?.message}
        />
        <Select
          ref={provider.ref}
          label="Provider"
          required
          value={provider.value || undefined}
          onChange={provider.onChange}
          options={options}
          option_disp={(p) => p}
          error={errors.provider?.message}
        />
        <Field
          {...register("provider_tx_id")}
          label="Transaction id"
          required
          placeholder="Transaction id from the provider"
          classes={{ input: "w-full" }}
          error={errors.provider_tx_id?.message}
        />
        <MoneyInput
          control={control}
          name="amount_sent"
          label="Amount sent"
          suffix="USD"
          placeholder="0.00"
          error={errors.amount_sent?.message}
        />
        <Payouts payouts={row.payouts} />
        <dl
          aria-label="Summary"
          className="bg-panel rounded p-4 grid gap-1 text-sm figures"
        >
          <SumRow label="Pending" value={usd(row.gross)} />
          {row.owed > 0 && (
            <SumRow label="Owed, deducted" value={less(row.owed)} />
          )}
          <SumRow label="Net total" value={usd(row.net)} />
          <SumRow label="Wire fee" value={less(Number(fee) || 0)} />
          <SumRow
            label="Amount to send"
            value={usd(to_send(row.net, fee))}
            total
          />
          <SumRow label="Balance debit" value={usd(row.gross)} />
        </dl>
      </div>
      {/* a refusal quotes the provider's transaction id, one unbroken run */}
      <div className="wrap-anywhere">
        <DialogActions
          submitting={submitting}
          error={error}
          label="Mark wired"
          busy_label="Marking wired…"
          tone="btn-primary"
          on_close={on_close}
        />
      </div>
    </form>
  );
}

/** in the order a bank's wire form asks for them */
const DETAILS: [keyof IWireDetails, string][] = [
  ["account_holder", "Account holder name"],
  ["account_number", "Account number or IBAN"],
  ["swift_bic", "SWIFT / BIC"],
  ["routing_number", "Routing number"],
  ["bank_name", "Bank name"],
  ["bank_address", "Bank address"],
  ["holder_address", "Account holder address"],
  ["intermediary_bank", "Intermediary bank"],
  ["currency", "Currency"],
  ["note", "Note"],
];

interface IWireDetailsList {
  details: IWireDetails;
}

/** where to wire, each detail on file with a button to copy it. the note is
 * for staff to read, so it has none */
function WireDetails({ details }: IWireDetailsList) {
  const id = useId();
  return (
    <section>
      <h4 id={id} className="text-sm font-semibold mb-2">
        Wire details
      </h4>
      <dl
        aria-labelledby={id}
        className="bg-panel rounded p-4 grid grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[max-content_minmax(0,1fr)_auto] gap-x-4 gap-y-2 text-sm"
      >
        {DETAILS.map(([key, label]) => {
          const value = details[key];
          if (!value) return null;
          return (
            <div
              key={key}
              className="grid grid-cols-subgrid col-span-full gap-y-0"
            >
              <dt className="text-gray-11 max-sm:col-span-full">{label}</dt>
              <dd className="grid grid-cols-subgrid col-span-2">
                <span className="wrap-anywhere">{value}</span>
                {key !== "note" && (
                  <Copier
                    text={value}
                    label={`Copy ${label}`}
                    classes={{
                      container:
                        "flex h-lh items-center text-gray-11 hover:text-gray-12 before:absolute before:-inset-x-1.25 before:-inset-y-0.5",
                      icon: "icon-sm",
                    }}
                  />
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

interface IMoneyInput {
  control: Control<TForm>;
  name: "wire_fee" | "amount_sent";
  label: string;
  sub?: string;
  suffix?: string;
  placeholder?: string;
  error?: string;
}

/** `MoneyField` with the "$" prefix, which `MoneyField` doesn't pass through */
function MoneyInput({ control, name, ...props }: IMoneyInput) {
  const { field } = useController({
    control,
    name,
    // the amount's check reads the fee: a fee edit re-checks it, once the
    // form has been submitted
    rules: name === "wire_fee" ? { deps: ["amount_sent"] } : undefined,
  });
  const money = useMoneyInput({
    value: field.value,
    onChange: field.onChange,
    ref: field.ref,
  });
  return (
    <Field
      {...props}
      {...money}
      required
      prefix="$"
      classes={{ input: "w-full" }}
      name={name}
      onBlur={field.onBlur}
    />
  );
}

interface ISumRow {
  label: string;
  value: string;
  /** the figure the wire carries: ruled off and bold, label in full ink */
  total?: boolean;
}

function SumRow({ label, value, total }: ISumRow) {
  return (
    <div
      className={
        total
          ? "flex justify-between gap-4 border-t border-hairline pt-2 mt-1 font-bold"
          : "flex justify-between gap-4"
      }
    >
      <dt className={total ? undefined : "text-gray-11"}>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

interface IPayouts {
  payouts: IWirePayout[];
}

/** the payouts this wire settles; past about six rows the list scrolls, the
 * half row at its foot saying so */
function Payouts({ payouts }: IPayouts) {
  return (
    <section>
      <h4 className="text-sm font-semibold mb-2">
        Payouts settled{" "}
        <span className="ms-1 font-normal text-gray-11">{payouts.length}</span>
      </h4>
      <div className="border border-hairline rounded bg-surface overflow-hidden">
        <ul
          aria-label="Payouts settled"
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling list takes focus so a keyboard can scroll it
          tabIndex={0}
          className="max-h-56 sm:max-h-51 overflow-y-auto scrollbars text-sm figures focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2"
        >
          {payouts.map((p) => (
            <li
              key={p.id}
              className="grid grid-cols-[auto_1fr_auto] sm:grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-3 gap-y-0.5 px-3 py-1.5 border-t border-hairline first:border-t-0"
            >
              <span className="contents sm:flex sm:min-w-0 sm:items-baseline sm:gap-2">
                <span className="col-span-full truncate" title={p.label}>
                  {p.label}
                </span>
                <span className="shrink-0 text-xs text-gray-11">{p.ref}</span>
              </span>
              <span className="text-gray-11 max-sm:text-xs">
                {toPP(p.date)}
              </span>
              <span className="text-right">{usd(p.amount)}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
