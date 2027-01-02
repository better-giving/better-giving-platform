import { CheckCircle2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  type ShouldRevalidateFunction,
  useFetcher,
  useNavigate,
} from "react-router";
import { RouteModal } from "#/components/route-modal";
import { humanize } from "@/helpers/decimal";
import type { Route } from "./+types/route";
import type { action, loader } from "./api";
import {
  format_usd,
  HOUSE_EMAIL,
  parse_cents,
  resolved_bank_fields,
} from "./bank-amounts";
import { SettleForm } from "./form";
import { Preview } from "./preview";
import {
  type IFormValues,
  is_bank_method,
  type TBankStep,
  takes_pledge,
} from "./types";

export { ErrorModal as ErrorBoundary } from "#/components/error";
export { action, loader } from "./api";

/** the dialog reads the preview it confirmed until it closes, and a pledge has
 * none to load once it is settled */
export const shouldRevalidate: ShouldRevalidateFunction = ({
  formMethod,
  defaultShouldRevalidate,
}) => formMethod !== "POST" && defaultShouldRevalidate;

type Step = "form" | "preview" | "done";

const defaults: IFormValues = {
  from: "cheque",
  npo: undefined,
  donor_name: "",
  donor_email: HOUSE_EMAIL,
  net: "",
  gross: "",
  gross_manual: false,
  incoming_fee: "",
  received_on: "",
  stock_name: "",
  stock_ticker: "",
  stock_shares: "",
  receipt_to: "",
  reference: "",
  for_donation_id: "",
  pledge_id: "",
};

const pledge_of = (form: IFormValues) =>
  takes_pledge(form.from) ? form.pledge_id.trim() : "";

/** exactly what the confirm posts, less the key — so the key can be found by it */
const confirm_body = (form: IFormValues): Record<string, string> => {
  if (is_bank_method(form.from)) {
    const money = resolved_bank_fields(form);
    return {
      from: form.from,
      npo_id: form.npo?.id.toString() ?? "",
      donor_name: form.donor_name.trim(),
      donor_email: form.donor_email.trim(),
      gross: money.gross,
      incoming_fee: money.incoming_fee,
      intermediary_fee: money.intermediary_fee,
      net: money.net,
      received_on: form.received_on,
      receipt_to: form.receipt_to,
      reference: form.reference.trim(),
      for_donation_id: "",
    };
  }
  const pledge_id = pledge_of(form);
  return {
    from: form.from,
    npo_id: form.npo?.id.toString() ?? "",
    donor_name: form.donor_name || "",
    donor_email: form.donor_email,
    net: form.net,
    reference: form.reference,
    for_donation_id: form.for_donation_id,
    ...(pledge_id && { pledge_id, received_on: form.received_on }),
    ...(form.from === "stocks" && {
      received_on: form.received_on,
      stock_name: form.stock_name,
      stock_ticker: form.stock_ticker,
      stock_shares: form.stock_shares,
    }),
  };
};
type IConfirmBody = ReturnType<typeof confirm_body>;

/**
 * the settlement's idempotency key, held in the tab rather than the component.
 *
 * a confirm that fails with a 5xx lands on the route's error boundary, which
 * unmounts the page — a key in component state would be lost, and the admin
 * reopening the dialog for the same cheque would settle it a second time. the
 * values themselves name the entry, so previewing the same settlement again
 * finds its key and any edit is a new settlement. the memory map stands in for
 * a tab whose storage throws (blocked site data), lasting until reload.
 */
const keys_in_memory = new Map<string, string>();
const key_slot = (body: IConfirmBody) =>
  `settlement-idempotency:${JSON.stringify(body)}`;

function held_key(body: IConfirmBody): string {
  const slot = key_slot(body);
  try {
    const held = sessionStorage.getItem(slot);
    if (held) return held;
    const fresh = crypto.randomUUID();
    sessionStorage.setItem(slot, fresh);
    return fresh;
  } catch {
    const fresh = keys_in_memory.get(slot) ?? crypto.randomUUID();
    keys_in_memory.set(slot, fresh);
    return fresh;
  }
}

/** a recorded settlement frees its values: the same cheque keyed again is a new one */
function release_key(body: IConfirmBody) {
  const slot = key_slot(body);
  keys_in_memory.delete(slot);
  try {
    sessionStorage.removeItem(slot);
  } catch {}
}

interface IContentProps {
  on_close: () => void;
  has_pledges: boolean;
  submit_fetcher: ReturnType<typeof useFetcher<typeof action>>;
  submitting: boolean;
}

export default function Page({ loaderData }: Route.ComponentProps) {
  const navigate = useNavigate();
  const submit_fetcher = useFetcher<typeof action>();
  const submitting = submit_fetcher.state !== "idle";
  const close = () => {
    if (submitting) return;
    navigate("..", { preventScrollReset: true, replace: true });
  };

  return (
    <RouteModal size="lg" classes="bg-popover" busy={submitting}>
      <Content
        on_close={close}
        has_pledges={!!loaderData.has_pledges}
        submit_fetcher={submit_fetcher}
        submitting={submitting}
      />
    </RouteModal>
  );
}

function Content({
  on_close,
  has_pledges,
  submit_fetcher,
  submitting,
}: IContentProps) {
  const preview_fetcher = useFetcher<typeof loader>();
  const awaiting_preview = useRef<{ before: unknown; started: boolean } | null>(
    null
  );
  const [step, set_step] = useState<Step>("form");
  const [bank_step, set_bank_step] = useState<TBankStep>("bank");
  const [focus_reference, set_focus_reference] = useState(false);
  const [show_submit_error, set_show_submit_error] = useState(false);
  const [show_preview_error, set_show_preview_error] = useState(false);
  const [form, set_form] = useState<IFormValues>(defaults);
  // one per previewed set of values: every confirm of it, retries and reopened
  // dialogs included, is the same settlement to the server
  const [idempotency_key, set_idempotency_key] = useState("");

  const loading_preview = preview_fetcher.state !== "idle";

  useEffect(() => {
    if (step !== "preview" || !submit_fetcher.data?.ok) return;
    release_key(confirm_body(form));
    set_step("done");
  }, [step, submit_fetcher.data, form]);

  // transition to preview when a fresh preview answer arrives. a load that
  // completed with nothing to show keeps the admin on the form, where the
  // loader's reason is rendered — the alternative is a button that silently
  // does nothing.
  useEffect(() => {
    const wait = awaiting_preview.current;
    if (!wait) return;
    if (preview_fetcher.state !== "idle") {
      wait.started = true;
      return;
    }
    if (!preview_fetcher.data) return;
    if (!wait.started && preview_fetcher.data === wait.before) return;
    awaiting_preview.current = null;
    if (!preview_fetcher.data.preview) {
      set_show_preview_error(true);
      return;
    }
    set_idempotency_key(held_key(confirm_body(form)));
    set_step("preview");
  }, [preview_fetcher.data, preview_fetcher.state, form]);

  // a match that names a gift takes its recipient from that gift, so the
  // nonprofit may legitimately be unset — the loader resolves it from the id
  const handle_preview = (values: IFormValues) => {
    const next_form = { ...defaults, ...values };
    set_form(next_form);
    set_focus_reference(false);
    set_show_submit_error(false);
    set_show_preview_error(false);
    const params = new URLSearchParams({
      npo_id: next_form.npo?.id.toString() ?? "",
    });
    if (is_bank_method(next_form.from)) {
      const money = resolved_bank_fields(next_form);
      params.set("from", next_form.from);
      params.set("gross", money.gross);
      params.set("incoming_fee", money.incoming_fee);
      params.set("intermediary_fee", money.intermediary_fee);
      params.set("net", money.net);
    } else {
      const for_donation_id =
        next_form.from === "match" ? next_form.for_donation_id.trim() : "";
      params.set("net", next_form.net);
      if (for_donation_id) params.set("for_donation_id", for_donation_id);
      const pledge_id = pledge_of(next_form);
      if (pledge_id) {
        params.set("from", next_form.from);
        params.set("pledge_id", pledge_id);
      }
    }
    awaiting_preview.current = {
      before: preview_fetcher.data,
      started: false,
    };
    preview_fetcher.load(`?${params}`);
  };

  const previews = preview_fetcher.data?.previews ?? [];
  // what the money actually reached, falling back to the admin's pick only when
  // nothing resolved — naming a nonprofit that received none of it is worse
  // than naming none at all
  const recipients =
    previews.map((p) => p.npo_name).join(", ") || (form.npo?.name ?? "");

  if (step === "done") {
    const net_cents = parse_cents(form.net);
    const amount_display =
      net_cents !== null
        ? format_usd(net_cents)
        : Number.isFinite(Number(form.net))
          ? `$${humanize(Number(form.net))}`
          : `$${form.net}`;
    return (
      <div className="p-6 sm:p-8 text-center">
        <CheckCircle2Icon className="mx-auto mb-3 text-success pictogram-md" />
        <h3 className="text-lg font-bold mb-1">Settlement created</h3>
        <p className="text-sm text-gray-11 mb-4">
          Settlement for {amount_display} to {recipients} has been recorded.
        </p>
        {submit_fetcher.data && "replayed" in submit_fetcher.data && (
          <p className="text-sm text-gray-11 mb-4">
            This settlement was already recorded earlier, so nothing was added
            twice.
          </p>
        )}
        {submit_fetcher.data &&
          "receipt_unsent_id" in submit_fetcher.data &&
          submit_fetcher.data.receipt_unsent_id && (
            <p
              role="alert"
              className="bg-warning-subtle border border-warning-6 rounded p-3.5 text-left text-xs text-warning-subtle-fg mb-4"
            >
              The settlement is recorded, but the donor tax receipt could not be
              sent automatically. Contact support with donation ID{" "}
              <span className="font-mono font-semibold">
                {submit_fetcher.data.receipt_unsent_id}
              </span>{" "}
              to send it. Do not record this transfer again.
            </p>
          )}
        <button type="button" onClick={on_close} className="btn btn-primary">
          Close
        </button>
      </div>
    );
  }

  if (step === "preview") {
    if (!previews.length) return null;
    return (
      <Preview
        form={form}
        pledge_donor={preview_fetcher.data?.donor}
        previews={previews}
        submitting={submitting}
        error={
          !submitting &&
          show_submit_error &&
          submit_fetcher.data &&
          !submit_fetcher.data.ok
            ? submit_fetcher.data.error
            : null
        }
        on_back={() => {
          awaiting_preview.current = null;
          set_bank_step(is_bank_method(form.from) ? "donor" : "bank");
          set_focus_reference(false);
          set_show_submit_error(false);
          set_show_preview_error(false);
          set_step("form");
        }}
        on_edit_step={(target, opts) => {
          awaiting_preview.current = null;
          set_bank_step(target);
          set_focus_reference(!!opts?.focus_reference);
          set_show_submit_error(false);
          set_show_preview_error(false);
          set_step("form");
        }}
        on_close={on_close}
        on_confirm={() => {
          set_show_submit_error(true);
          submit_fetcher.submit(
            { ...confirm_body(form), idempotency_key },
            { method: "post" }
          );
        }}
      />
    );
  }

  return (
    <SettleForm
      defaults={form}
      has_pledges={has_pledges}
      initial_step={bank_step}
      focus_reference={focus_reference}
      on_reference_focused={() => set_focus_reference(false)}
      on_clear_preview_error={() => {
        awaiting_preview.current = null;
        set_show_preview_error(false);
      }}
      loading={loading_preview}
      // why the last load came back with nothing; a load still in flight has
      // not failed yet, so it says nothing
      error={
        !loading_preview && show_preview_error
          ? (preview_fetcher.data?.error ?? null)
          : null
      }
      on_preview={handle_preview}
      on_close={on_close}
    />
  );
}
