import * as v from "valibot";
import { handle_don_receipt } from "#/routes/api.q-handler.$event/handle-don-receipt";
import { partition_destinations } from "#/routes/api.q-handler.$event/partition-destinations";
import type { IDonation, IDonationSettled, IStock } from "@/donations";
import { bank_transfer_name } from "@/donations/helpers";
import { settle_msgs } from "@/donations/settle";
import { share_count, stock_name, stock_ticker } from "@/donations/stock";
import { report_error } from "@/errors/report";
import { msg } from "@/queue";
import type { IMsg } from "@/queue/types";
import { npo_share, settled_parts } from "@/settlement/plan";
import type { IInput } from "@/types/donation-dist";
import { enqueue } from "$/kit/queue";
import { push_events } from "$/partner/events";
import {
  type IPledgeRow,
  pledge_get,
  has_pledges,
  settle_pledge,
  settled_pledge,
} from "$/partner/pledge";
import { db } from "$/pg/db";
import { is_unique_violation } from "$/pg/errors";
import { donation_get, donation_put } from "$/pg/queries/donation";
import { claim_match_arrival, match_event_get } from "$/pg/queries/match";
import { nav_ltd } from "$/pg/queries/nav";
import { npo_get, npo_lock_many } from "$/pg/queries/npo";
import { partner_gift_url } from "$/pg/queries/partner-payment";
import { DONATION_SETTLEMENTS_STTL_ID_IDX } from "$/pg/schema/donation";
import type { MatchEvent } from "$/pg/schema/match";
import type { ISettlementPreview } from "$/settlement/preview";
import { preview_settlement } from "$/settlement/preview";
import { settle_npo } from "$/settlement/settle-npo";
import type { Route } from "./+types/route";
import { send_match_arrived } from "./send-match-arrived";

/**
 * text whose blank reads as `fallback` — an absent key, "" and whitespace alike.
 *
 * a form posts every key it holds, so a box the admin never touched arrives as
 * "" rather than missing, and `v.optional` only substitutes its default for
 * `undefined`. the blank has to be folded away inside the pipe or the box the
 * ui says is optional refuses the whole settlement.
 */
const text = (fallback: string) =>
  v.optional(
    v.pipe(
      v.string(),
      v.transform((s) => s.trim() || fallback)
    ),
    fallback
  );

/**
 * the one refusal that names no field: a page loaded before the key existed
 * posts none, and the fix is the reload, not a box to correct
 */
const stale_page_msg = "This page is out of date. Reload it and confirm again.";

const no_name = "Anonymous";
const house_email = "settlement@better.giving";

const schema = v.object({
  from: v.optional(
    v.picklist(["cheque", "daf", "stocks", "match", "ach", "wire"]),
    "cheque"
  ),
  /**
   * the nonprofit the admin picked. absent when a matched gift names the
   * recipient instead — a fund gift has no nonprofit of its own to pick.
   */
  npo_id: v.optional(
    v.pipe(
      v.string(),
      v.transform((s) => s.trim()),
      v.transform((s) => (s ? Number(s) : undefined)),
      v.check(
        (n) => n === undefined || (Number.isInteger(n) && n >= 1),
        "not a nonprofit id"
      )
    )
  ),
  donor_name: text(no_name),
  /** checked after the blank is folded away, so an untouched box still passes
   * on the house address while a typed one has to be an address. lower case,
   * as account emails are: a donor's own list matches the two exactly */
  donor_email: v.pipe(text(house_email), v.email(), v.toLowerCase()),
  net: v.optional(v.string()),
  gross: v.optional(v.string()),
  incoming_fee: v.optional(v.string()),
  intermediary_fee: v.optional(v.string()),
  /** YYYY-MM-DD, the day the bank posted the deposit, or stock or a pledged
   * gift came */
  received_on: v.optional(v.string()),
  /** the shares of a stock gift, as they reached our brokerage account */
  stock_name: v.optional(v.string()),
  stock_ticker: v.optional(v.string()),
  stock_shares: v.optional(v.string()),
  /**
   * who a bank gift is receipted to. `donor`: the admin confirmed the named
   * donor gave it directly. `none`: a DAF, another charity, an employer match,
   * or not known yet, so no tax receipt may go out.
   */
  receipt_to: v.optional(v.picklist(["donor", "none"])),
  reference: v.pipe(v.string(), v.nonEmpty()),
  /**
   * the donor's original gift this payment matches — the id the employer was
   * asked to quote, never the employer's own new row. optional: an employer's
   * cheque that names nothing is still money that has to be recorded.
   */
  for_donation_id: v.optional(v.string(), ""),
  /** the donation of the stock, IRA or cheque pledge this money settles. the
   * pledge names its nonprofit and donor, and the donor gets a tax receipt */
  pledge_id: v.optional(v.string(), ""),
  /**
   * minted by the client when the preview opens, so a confirm whose response
   * was lost replays under the same key. the settlement's ids derive from it,
   * and the donation's primary key refuses the second write; a pledge, whose
   * donation exists already, is known by the settlement id it holds.
   *
   * required, with no server-minted fallback: a key minted here is fresh on
   * every post, so the page that lost its response would settle twice. the
   * absent key folds to "" only so the refusal reads as `stale_page_msg` —
   * an object's missing-key issue carries the object's message, not this one's.
   */
  idempotency_key: v.pipe(
    v.optional(v.string(), ""),
    v.nonEmpty(stale_page_msg),
    v.uuid()
  ),
});

/**
 * thrown to roll the settlement back when the arrival claim refuses.
 *
 * the claim is the last write in the transaction and the only one that can
 * decline, so a refusal has to take the employer's donation row and the npo
 * credit down with it — otherwise the admin is told "no" while the money sits
 * recorded. caught immediately outside the transaction; never propagates.
 */
class MatchRefusedError extends Error {}

/** thrown to roll the settlement back when its pledge is settled already */
class PledgeClosedError extends Error {}

interface IPayment {
  gross: number;
  net: number;
  fee: number;
  fee_parts?: Record<string, number>;
}

function cents(value = "") {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return NaN;
  return Number(match[1] + (match[2] ?? "").padEnd(2, "0"));
}

const is_bank = (from = "") => bank_transfer_name(from) !== undefined;
const no_credit =
  "Bank and platform fees leave nothing to credit the nonprofit. Check the posted deposit and incoming bank fee.";

// A new form has a new key, but the posted credit still has one reference.
// Settlement IDs appear in nonprofit exports, so keep the bank reference private.
async function bank_settlement_id(reference: string) {
  const input = new TextEncoder().encode(reference.toUpperCase());
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  return (
    "bank-" +
    Array.from(digest, (x) => x.toString(16).padStart(2, "0")).join("")
  );
}

// Bank statements distinguish the gift from the deposit. An explicit zero
// records a fee-free transfer without assuming a rate for either method.
function payment(fields: {
  from?: string;
  gross?: string;
  incoming_fee?: string;
  intermediary_fee?: string;
  net?: string;
}): IPayment | string {
  if (!is_bank(fields.from)) {
    const net = Number(fields.net);
    if (!Number.isFinite(net) || net < 0.01) return "net: Enter a valid amount";
    return { gross: net, net, fee: 0 };
  }
  const gross_raw = fields.gross?.trim() ?? "";
  if (!gross_raw) return "Enter the gross gift.";
  const gross = cents(gross_raw);
  if (!Number.isSafeInteger(gross) || gross < 1)
    return "Enter a valid gross gift in USD.";

  const incoming_raw = fields.incoming_fee?.trim() ?? "";
  if (!incoming_raw) return "Enter the incoming bank fee.";
  const wise = cents(incoming_raw);
  const intermediary_raw = fields.intermediary_fee?.trim() ?? "";
  const intermediary = intermediary_raw ? cents(intermediary_raw) : 0;
  if (!Number.isSafeInteger(wise))
    return "Enter a valid incoming bank fee in USD.";
  if (!Number.isSafeInteger(intermediary))
    return "Enter a valid intermediary fee in USD.";
  const fee = wise + intermediary;
  if (!Number.isSafeInteger(fee) || fee >= gross)
    return "Bank fees must be less than the gross gift.";

  const net_raw = fields.net?.trim() ?? "";
  if (!net_raw) return "Enter the posted deposit.";
  const net = cents(net_raw);
  if (!Number.isSafeInteger(net) || net < 1)
    return "Enter a valid posted deposit in USD.";
  if (net !== gross - fee)
    return "Posted deposit must equal Gross gift minus bank fees.";
  return {
    gross: gross / 100,
    net: net / 100,
    fee: fee / 100,
    fee_parts: { wise: wise / 100, intermediary: intermediary / 100 },
  };
}

/**
 * the gift's timestamp: the bank's day at the clock time it was keyed. midnight
 * for every gift would tie them, and the donation lists page on a strict
 * `created_at <`, so ties can fall between pages.
 */
function received_at(
  day: string | undefined,
  now: string
): { at: string } | { error: string } {
  const trimmed = day?.trim() ?? "";
  if (!trimmed) {
    return { error: "Enter the date the bank received the gift." };
  }
  if (!v.is(v.pipe(v.string(), v.isoDate()), trimmed)) {
    return { error: "Enter a valid date." };
  }
  const at = new Date(trimmed + now.slice(10));
  // an impossible day either fails to parse or rolls into the next month
  if (Number.isNaN(+at) || !at.toISOString().startsWith(trimmed)) {
    return { error: "Enter a valid date." };
  }
  // server has no viewer timezone: allow up to UTC+14's today (matching DateField maxToday)
  // so an east-of-UTC finance admin recording today's gift is not rejected at UTC midnight
  const max_today = new Date(Date.parse(now) + 14 * 3_600_000)
    .toISOString()
    .slice(0, 10);
  if (trimmed > max_today) {
    return { error: "Date can't be later than today." };
  }
  return { at: at.toISOString() };
}

/** the shares a stock gift's receipt names, or why they can't be taken */
function stock_of(name = "", ticker = "", shares = ""): IStock | string {
  const named = v.safeParse(stock_name, name);
  if (!named.success) return named.issues[0].message;
  const symbol = v.safeParse(stock_ticker, ticker);
  if (!symbol.success) return `Ticker: ${symbol.issues[0].message}`;
  const count = v.safeParse(share_count, shares.trim());
  if (!count.success) return `Shares: ${count.issues[0].message}`;
  return {
    name: named.output,
    ticker: symbol.output,
    shares: Number(count.output),
  };
}

// builds the IInput used by both loader (preview) and action (execute)
function build_input(
  npo_id: number,
  npo_name: string,
  money: IPayment,
  nav_price: number,
  sttl_id: string,
  parent_id: string,
  now: string,
  via: string,
  parsed: { donor_email: string; donor_name: string; reference: string }
): IInput {
  return {
    id: npo_id,
    ps: settled_parts(
      { base: money.gross, tip: 0, fee_allowance: 0 },
      1,
      money
    ),
    sttl: { id: sttl_id, date: now, currency: "USD" },
    prnt: {
      id: parent_id,
      to_id: npo_id.toString(),
      to_name: npo_name,
      to_members: [],
      type: "npo",
    },
    source: undefined,
    program: undefined,
    nav_price,
    tx: {
      upusd: 1,
      status: "settled",
      updated_at: now,
      currency: "USD",
      source: "bg-marketplace",
      frequency: "one-time",
      via,
      via_extra: parsed.reference,
      from_email: parsed.donor_email,
      from_name: parsed.donor_name,
      from_public: false,
    },
  };
}

/** where a settlement lands — a gift's recipient, or the nonprofit the admin picked */
type ITo = Pick<
  IDonation,
  "to_id" | "to_name" | "to_type" | "to_members" | "to_tip_allowed"
>;

/**
 * the employer's own donation row, and the parent every destination hangs off.
 *
 * a fund recipient is carried through as a fund: the fan-out to its members is
 * a settlement detail and does not reshape the row the money arrived as.
 */
function build_parent(
  id: string,
  sttl_id: string,
  money: IPayment,
  now: string,
  via: string,
  to: ITo,
  parsed: { donor_email: string; donor_name: string; reference: string },
  given_at = now,
  stock?: IStock
): IDonationSettled {
  return {
    id,
    upusd: 1,
    status: "settled",
    created_at: given_at,
    updated_at: now,
    amount: { base: money.gross, tip: 0, fee_allowance: 0 },
    currency: "USD",
    source: "bg-marketplace",
    frequency: "one-time",
    via,
    via_extra: parsed.reference,
    from_email: parsed.donor_email,
    from_name: parsed.donor_name,
    from_public: false,
    stock,
    ...to,
    settlement: {
      id: sttl_id,
      date: now,
      currency: "USD",
      net: money.net,
      fee: money.fee,
      fee_parts: money.fee_parts,
    },
  };
}

/**
 * one sentence for both steps.
 *
 * the preview reaches this state as readily as the confirm does, and an admin
 * told two different things about the same settlement has to guess which is
 * true — so the refusal is written once and read from both.
 */
const no_destinations_msg = (gift: {
  id: string;
  to_name: string;
  to_type: string;
}) =>
  gift.to_type === "fund"
    ? `Donation ${gift.id} went to ${gift.to_name}, which has no active nonprofits left — there is nowhere to settle its match`
    : `Donation ${gift.id} went to ${gift.to_name}, which is no longer active — there is nowhere to settle its match`;

const not_found_msg = (id: string) => `Donation ${id} not found`;

const pledge_closed_msg = (id: string) =>
  `Donation ${id} is already recorded, so nothing was added.`;

interface IPledged {
  don: IDonation;
  row: IPledgeRow;
}

/** the pledge a settlement names, or why it can't take the money */
async function pledged(
  id: string,
  npo_id: number | undefined,
  from: string | undefined
): Promise<IPledged | string> {
  const don = await donation_get(id);
  if (!don) return not_found_msg(id);
  const row = await pledge_get(db, don.id);
  if (!row) return `Donation ${id} is not a stock, IRA or cheque pledge.`;
  // the form opens on Cheque, which asks for no shares
  const is_stock = row.pledge.method === "stock";
  if (is_stock !== (from === "stocks")) {
    if (is_stock) {
      return `Donation ${id} is a stock pledge, so set the method to Stocks.`;
    }
    const kind = row.pledge.method === "check" ? "a cheque" : "an IRA";
    return `Donation ${id} is ${kind} pledge, so set the method to Cheque.`;
  }
  if (npo_id && Number(don.to_id) !== npo_id) {
    return `Donation ${id} is for ${don.to_name}, not the nonprofit picked here.`;
  }
  return { don, row };
}

/**
 * read from both steps, for the same reason `no_destinations_msg` is.
 *
 * the selector only ever lists active nonprofits, so one reaching here
 * deactivated while the form was open. it has to be refused rather than passed
 * on: `settle_npo` treats an inactive nonprofit as a no-op, so the settlement
 * would record the money against nobody and report success.
 */
const inactive_npo_msg = (npo: { name: string }) =>
  `${npo.name} is no longer active — there is nowhere to settle this`;

/**
 * a fund gift already names its recipient, so a nonprofit picked beside it is a
 * mis-keyed form — the same reading the npo case takes of a nonprofit that
 * disagrees with the gift's. dropping it instead would leave that nonprofit's
 * name on the success screen having been sent nothing.
 */
const fund_gift_npo_msg = (gift: { id: string; to_name: string }) =>
  `Donation ${gift.id} went to ${gift.to_name} — a match follows the fund the gift was given to, not a nonprofit picked beside it`;

interface ILoaded {
  preview: ISettlementPreview | null;
  previews: ISettlementPreview[];
  error: string | null;
  /** a pledge's, who its receipt goes to */
  donor?: { name: string; email: string };
  /** read as the dialog opens: the form asks for a pledge once one was made. a
   * settled one counts, so that staff can still name it, and be refused */
  has_pledges?: boolean;
}

export const loader = async ({ url }: Route.LoaderArgs): Promise<ILoaded> => {
  const { searchParams: s } = url;
  const npo_id = Number(s.get("npo_id"));
  const fields = Object.fromEntries(s);
  const bank = is_bank(fields.from);
  const money = payment(fields);
  /**
   * the gift an employer's payment matches. added alongside `npo_id`/`net`,
   * never in place of them — a preview keyed on a nonprofit still works on its
   * own, which is the only thing older bundles know how to ask for.
   */
  const for_id = bank ? "" : (s.get("for_donation_id") ?? "").trim();

  /**
   * `error` says why a *completed* load produced no records — a null preview on
   * its own is a dead end, since the form has nothing to transition to and
   * nothing to show. null while the admin has simply not asked for anything yet.
   */
  const none = (error: string | null = null): ILoaded => ({
    preview: null,
    previews: [],
    error,
  });
  if (typeof money === "string") {
    return {
      ...none(bank ? money : null),
      has_pledges: await has_pledges(db),
    };
  }

  const now = new Date().toISOString();

  const pledge_id = bank ? "" : (s.get("pledge_id") ?? "").trim();
  if (pledge_id) {
    const pledge = await pledged(pledge_id, npo_id, fields.from);
    if (typeof pledge === "string") return none(pledge);
    const { don, row } = pledge;
    if (don.status !== "intent") return none(pledge_closed_msg(don.id));
    const { destinations } = await partition_destinations(
      settled_pledge(don, row, {
        usd: money.net,
        received_at: now,
        sttl_id: "preview",
        now,
        reference: "",
      })
    );
    const preview = destinations[0]
      ? await preview_settlement(destinations[0])
      : null;
    if (!preview) return none(inactive_npo_msg({ name: don.to_name }));
    return {
      preview,
      previews: [preview],
      error: null,
      donor: { name: don.from_name || no_name, email: don.from_email },
    };
  }

  const gift = for_id ? await donation_get(for_id) : undefined;
  if (for_id && !gift) return none(not_found_msg(for_id));

  // told here as well as at confirm: an admin who has picked a nonprofit and
  // typed a fund's gift id should find out before reviewing records that will
  // be refused
  if (gift && gift.to_type === "fund" && npo_id > 0) {
    return none(fund_gift_npo_msg(gift));
  }

  if (gift) {
    // the gift decides the recipient, so a fund's members each get a preview
    const parent = build_parent(
      "preview",
      "preview",
      money,
      now,
      "match",
      {
        to_id: gift.to_id,
        to_name: gift.to_name,
        to_type: gift.to_type,
        to_members: gift.to_members,
        to_tip_allowed: gift.to_tip_allowed,
      },
      { donor_email: "", donor_name: "", reference: "" }
    );
    const { destinations } = await partition_destinations(parent);
    if (destinations.length === 0) return none(no_destinations_msg(gift));

    const previews = (
      await Promise.all(destinations.map((d) => preview_settlement(d)))
    ).filter((p): p is ISettlementPreview => p != null);
    // every destination priced to nothing is the same dead end as having none:
    // the filter above must not be able to empty the list silently
    if (previews.length === 0) return none(no_destinations_msg(gift));

    // `preview` is the field every bundle before this one reads, so it keeps
    // carrying the first destination rather than going null on a fund
    return { preview: previews[0] ?? null, previews, error: null };
  }

  if (!npo_id) return none();

  const nav = await nav_ltd();
  const npo = await npo_get(npo_id);
  if (!npo) return none("NPO not found");
  if (npo.active === false) return none(inactive_npo_msg(npo));

  const input = build_input(
    npo_id,
    npo.name,
    money,
    nav.price,
    "preview",
    "preview",
    now,
    bank ? fields.from! : "cheque",
    {
      donor_email: "",
      donor_name: "",
      reference: "",
    }
  );

  if (money.fee > 0 && npo_share(input.ps, npo).net <= 0)
    return none(no_credit);
  const preview = await preview_settlement(input);
  return { preview, previews: preview ? [preview] : [], error: null };
};

export const action = async ({ request }: Route.ActionArgs) => {
  const fd = await request.formData();
  const result = v.safeParse(schema, Object.fromEntries(fd));
  if (!result.success) {
    // outranks every field: nothing on a stale page is worth correcting, and the
    // pipe goes on to report the blank key as a bad uuid beside it
    if (result.issues.some((i) => i.message === stale_page_msg)) {
      return { ok: false as const, error: stale_page_msg };
    }
    // named, not "Invalid input": the submit happens from the preview step where
    // nothing is editable, so the field is the only thing that tells an admin
    // holding a cheque which box to go back and fix
    return {
      ok: false as const,
      error: result.issues
        // `getDotPath` is null for an issue raised on the object itself, which
        // has no field to name
        .map((i) => `${v.getDotPath(i) ?? "form"}: ${i.message}`)
        .join("; "),
    };
  }
  const parsed = result.output;
  const bank = is_bank(parsed.from);
  if (bank) {
    parsed.reference = parsed.reference.trim();
    if (!parsed.reference)
      return {
        ok: false as const,
        error: "Enter the bank transfer reference.",
      };
  }
  const money = payment(parsed);
  if (typeof money === "string") return { ok: false as const, error: money };

  const now = new Date().toISOString();
  const takes_pledge = parsed.from === "cheque" || parsed.from === "stocks";
  const pledge_id = takes_pledge ? parsed.pledge_id.trim() : "";
  const stock =
    parsed.from === "stocks"
      ? stock_of(parsed.stock_name, parsed.stock_ticker, parsed.stock_shares)
      : undefined;
  if (typeof stock === "string") return { ok: false as const, error: stock };
  let given_at = now;
  if (bank || pledge_id || stock) {
    const rec = received_at(parsed.received_on, now);
    if ("error" in rec) return { ok: false as const, error: rec.error };
    given_at = rec.at;
  }
  if (bank && !parsed.receipt_to)
    return {
      ok: false as const,
      error: "Choose whether to send the donor a tax receipt.",
    };
  const bank_receipt = bank && parsed.receipt_to === "donor";
  if (bank_receipt) {
    const missing_name =
      parsed.donor_name.toLowerCase() === no_name.toLowerCase();
    const missing_email = parsed.donor_email === house_email;
    if (missing_name && missing_email)
      return {
        ok: false as const,
        error: "Enter the donor's name and email to send a tax receipt.",
      };
    if (missing_name)
      return { ok: false as const, error: "Enter the donor's name." };
    if (missing_email)
      return {
        ok: false as const,
        error: "Enter the donor's own email to send a tax receipt.",
      };
  }

  // only a match attaches to anything; the field is inert for the other
  // sources, and an empty box is the same as an unnamed employer cheque, not a
  // bad id
  const for_id = parsed.from === "match" ? parsed.for_donation_id.trim() : "";

  // `donation_get` also resolves legacy v1 ids, so every write below keys off
  // the returned row's own id — that is what the event's foreign key points at.
  const gift = for_id ? await donation_get(for_id) : undefined;
  if (for_id && !gift) {
    return { ok: false as const, error: not_found_msg(for_id) };
  }
  // read before the money moves: a failed read after the commit would show the
  // admin a failure for a settlement that worked
  const gift_url = gift && (await partner_gift_url(gift.id));

  // the match follows the gift, not the form: an employer matches the donation
  // they were shown, so the beneficiary is the original's. a form that names a
  // different nonprofit is a mis-keyed id rather than a second intent, and is
  // refused instead of quietly reconciled either way.
  //
  // only checkable for a gift that went to one nonprofit — a fund gift's
  // `to_id` is a fund id, so there is nothing to compare a nonprofit against,
  // and the form stops asking for one once a donation id is filled in.
  if (
    gift &&
    gift.to_type === "npo" &&
    parsed.npo_id != null &&
    Number(gift.to_id) !== parsed.npo_id
  ) {
    return {
      ok: false as const,
      error: `Donation ${gift.id} went to ${gift.to_name} — a match goes to the same nonprofit as the gift it matches`,
    };
  }

  // the other half of the same rule: a fund gift names its recipient too, so a
  // nonprofit picked beside it disagrees with the gift just as surely
  if (gift && gift.to_type === "fund" && parsed.npo_id != null) {
    return { ok: false as const, error: fund_gift_npo_msg(gift) };
  }

  const pledge = pledge_id
    ? await pledged(pledge_id, parsed.npo_id, parsed.from)
    : undefined;
  if (typeof pledge === "string") return { ok: false as const, error: pledge };
  const send_receipt = bank_receipt || !!pledge;

  // a fund gift resolves to no single nonprofit; its members are found below
  const npo_id = gift
    ? gift.to_type === "npo"
      ? Number(gift.to_id)
      : undefined
    : pledge
      ? Number(pledge.don.to_id)
      : parsed.npo_id;
  if (!gift && npo_id == null) {
    return { ok: false as const, error: "Select a nonprofit" };
  }

  const npo = npo_id == null ? undefined : await npo_get(npo_id);
  if (npo_id != null && !npo) {
    return { ok: false as const, error: "NPO not found" };
  }
  // only the directly picked nonprofit needs this. a gift's recipient goes
  // through `partition_destinations`, which drops inactive npos and fund
  // members alike, and the empty result it leaves is refused below with the
  // sentence that explains the match.
  if (!gift && npo?.active === false) {
    return { ok: false as const, error: inactive_npo_msg(npo) };
  }

  const via = parsed.from;
  // the employer's name as the donor typed it, falling back to whatever the
  // admin read off the payment. the employer is not a donor: `donor_email`
  // keeps its settlement placeholder, because no address for them is held.
  const from_name = gift
    ? gift.from_company_name || parsed.reference
    : parsed.donor_name;
  const parent_id = pledge?.don.id ?? parsed.idempotency_key;
  const sttl_id = bank
    ? await bank_settlement_id(parsed.reference)
    : `${parsed.from}-${parsed.idempotency_key}`;

  const parent_don = pledge
    ? settled_pledge(pledge.don, pledge.row, {
        usd: money.net,
        received_at: given_at,
        sttl_id,
        now,
        reference: parsed.reference,
        stock,
      })
    : build_parent(
        parent_id,
        sttl_id,
        money,
        now,
        via,
        npo
          ? {
              to_id: npo.id.toString(),
              to_name: npo.name,
              to_type: "npo",
              to_tip_allowed: npo.hide_bg_tip ?? false,
              to_members: [],
            }
          : {
              to_id: gift!.to_id,
              to_name: gift!.to_name,
              to_type: gift!.to_type,
              to_tip_allowed: gift!.to_tip_allowed,
              to_members: gift!.to_members,
            },
        { ...parsed, donor_name: from_name },
        given_at,
        stock
      );

  // a matched gift settles through the same fan-out the queue runs for the gift
  // itself, so a fund's match reaches each of its active members. a pledge goes
  // through it too, so its contribution is split off. every other settlement
  // keeps its single npo destination.
  //
  // resolved before the transaction opens: it is all reads, and they run on the
  // shared connection rather than the tx handle.
  let inputs: IInput[];
  if (gift || pledge) {
    inputs = (await partition_destinations(parent_don)).destinations;
  } else {
    // only this branch prices in nav — `partition_destinations` fetches its own
    const nav = await nav_ltd();
    inputs = [
      build_input(
        npo_id!,
        npo!.name,
        money,
        nav.price,
        sttl_id,
        parent_id,
        now,
        via,
        { ...parsed, donor_name: from_name }
      ),
    ];
  }

  if (!gift && money.fee > 0 && npo_share(inputs[0]!.ps, npo!).net <= 0)
    return { ok: false as const, error: no_credit };

  // a fund whose members have all gone inactive has nowhere to put the money.
  // refused rather than recorded against no recipient: an employer's row with
  // no distribution behind it is a credit nobody can be shown to have received.
  if (inputs.length === 0) {
    return {
      ok: false as const,
      error: gift ? no_destinations_msg(gift) : inactive_npo_msg(npo!),
    };
  }

  /**
   * the notifications the settlement owes, carried out of the transaction.
   *
   * returned from the callback rather than pushed into an outer array: on the
   * refusal path the callback throws, so there is no committed value to read
   * and nothing can be sent about money that rolled back.
   */
  let matched: MatchEvent | null;
  let msgs: IMsg[];
  let events: IMsg[] = [];
  try {
    ({ matched, msgs } = await db.transaction(async (tx) => {
      const msgs: IMsg[] = [];
      if (pledge) {
        const r = await settle_pledge(tx, pledge.row, parent_don);
        if (r.kind !== "settled") throw new PledgeClosedError(r.kind);
        events = r.events;
        // the split runs here and the receipt is queued below
        msgs.push(
          ...settle_msgs(parent_don, { match: true }).filter(
            (m) => m.id === "don-match"
          )
        );
      } else {
        await donation_put(tx, parent_don);
      }
      // pre-lock every destination npo in ascending id order before any
      // per-member settle_npo takes nav_lock so multi-member fund settlements
      // preserve the global `npos (asc id) -> nav_lock` lock order
      if (inputs.length > 1) {
        await npo_lock_many(
          tx,
          inputs.map((i) => +i.id)
        );
      }
      // every destination's msgs, not just the last: a fund's match settles
      // several nonprofits and each is owed its own `don-dist`
      for (const i of inputs) msgs.push(...(await settle_npo(tx, i)).msgs);
      if (!gift) return { matched: null, msgs };
      // last, because the stamp points at the employer's row and that row has to
      // exist first. same `now` and same handle as the money: two clocks would
      // date the arrival differently from the gift recording it.
      const row = await claim_match_arrival(tx, gift.id, parent_id, now);
      if (!row) throw new MatchRefusedError();
      return { matched: row, msgs };
    }));
  } catch (err) {
    // the parent donation row is the transaction's first write and, but for a
    // pledge's, is keyed by the idempotency key, so a replay fails there and
    // rolls back before any credit. reported as the success it already was: a
    // refusal sends the admin back to preview again under a new key, which
    // settles the money twice.
    if (is_unique_violation(err, "donations_pkey")) {
      return { ok: true as const, replayed: true as const };
    }
    if (bank && is_unique_violation(err, DONATION_SETTLEMENTS_STTL_ID_IDX)) {
      return {
        ok: false as const,
        error:
          "A donation with this bank transfer reference is already recorded.",
      };
    }
    if (err instanceof PledgeClosedError) {
      return err.message === "replayed"
        ? { ok: true as const, replayed: true as const }
        : { ok: false as const, error: pledge_closed_msg(parent_id) };
    }
    if (!(err instanceof MatchRefusedError)) throw err;
    // the claim gates on two things and says which by way of the row it left
    // behind — a null return can only come from a row that already existed,
    // since an unstamped one is opened by the claim itself. an admin holding a
    // cheque needs to know which of the two happened.
    const evt = await match_event_get(gift!.id);
    return {
      ok: false as const,
      error: evt?.voided_at
        ? `Donation ${gift!.id} was refunded — there is nothing left to match`
        : `A match is already recorded for donation ${gift!.id}`,
    };
  }

  // after the commit, never inside it: a refused mail must not roll back money
  // that has already moved. sent only on a claim that actually won, so a
  // resubmitted form cannot mail the donor twice.
  //
  // the employer gets nothing at all — no receipt, no acknowledgement. they are
  // not the donor, we hold no address or consent for them, and the gift is not
  // theirs to deduct. that is deliberate; it is not an omission to fix.
  if (matched && gift) {
    await send_match_arrived(gift, money.net, gift_url ?? undefined);
  }
  await push_events(events);

  /**
   * the same handover the queue path makes after settling a nonprofit: without
   * it a manually settled npo is never mailed, no country metric moves and no
   * webhook fires, for money already in its balance.
   *
   * swallowed, unlike the queue path where a throw means qstash redelivers.
   * this rail has no retry and the money is committed, so a qstash outage would
   * otherwise show the admin a failure for a settlement that worked and invite
   * them to re-key a payment already recorded. logged loudly instead — the
   * missing notification is recoverable by hand, a double settlement is not.
   *
   * `send_match_arrived` above needs no such wrapper: `send_email` never
   * throws, and it already logs its own provider refusals.
   */
  if (msgs.length) {
    try {
      await enqueue(...msgs);
    } catch (err) {
      report_error(err, {
        donation_id: parent_id,
        sttl_id,
        during: "settlement dist enqueue",
      });
      console.error("settlement msgs NOT enqueued:", parent_id, sttl_id, err);
    }
  }

  let receipt_failed = false;
  if (send_receipt) {
    try {
      await enqueue(msg("don-sttl-receipt", parent_don));
    } catch (err) {
      report_error(err, {
        donation_id: parent_id,
        sttl_id,
        send_receipt: true,
        during: "settlement receipt enqueue",
      });
      console.error(
        "settlement receipt NOT enqueued:",
        parent_id,
        sttl_id,
        err
      );
      // queue handoff failed after commit: run the idempotent receipt handler
      // directly so the donor still receives the receipt and `receipt_sent_at`
      // is stamped (avoiding an unrecoverable silent drop)
      try {
        await handle_don_receipt(parent_don);
      } catch (fallback_err) {
        receipt_failed = true;
        report_error(fallback_err, {
          donation_id: parent_id,
          sttl_id,
          send_receipt: true,
          during: "settlement receipt fallback",
        });
        console.error(
          "settlement receipt fallback FAILED:",
          parent_id,
          sttl_id,
          fallback_err
        );
      }
    }
  }

  return receipt_failed
    ? { ok: true as const, receipt_unsent_id: parent_id }
    : { ok: true as const };
};
