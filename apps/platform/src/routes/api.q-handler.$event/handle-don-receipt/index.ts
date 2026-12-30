import {
  donation_private_message as dpm,
  donation_tribute_notif as dtn,
} from "emails";
import { type IDonation, is_reversed } from "@/donations";
import { report_error } from "@/errors/report";
import { to_pretty_utc } from "@/helpers/date";
import { to_amount } from "@/helpers/email";
import { from_full } from "@/helpers/name";
import type { IDonFundReceiptPayload } from "@/queue";
import { send_email_or_throw } from "$/email";
import {
  claim_receipt_send,
  donation_get,
  donation_tribute_get,
  mark_receipt_sent,
  release_receipt_send,
} from "$/pg/queries/donation";
import { npo_admins } from "$/pg/queries/user";
import { send_receipts } from "./send-receipt";

export async function handle_don_receipt(don: IDonation) {
  // the stamp goes first and the loser stops here. every provider's settle
  // path queues this message, and a redelivery of it — from qstash or from the
  // provider handler re-queueing after a failed enqueue — would otherwise
  // mail a duplicate receipt, and the private-message and tribute mails below
  // with it.
  //
  // not an error: a redelivery of a message whose receipts already went out.
  // qstash needs a 200 for it or it will keep retrying.
  if (!(await claim_receipt_send(don.id))) return;

  // the claim is a lease, and the "sent" stamp below is what ends it. it is
  // taken before the sends so nothing concurrent can mail the donor twice, and
  // given back if any of them throws — a provider refusal on one mail must not
  // permanently consume the right to send the rest. do not "simplify" the
  // release away, and do not move the stamp back up to the claim: either one
  // makes the first transient failure cost the donor their receipt for good,
  // with the row asserting it was sent.
  //
  // a holder that cannot reach the release at all — a function killed
  // mid-send — is covered by the claim's own expiry, not by anything here.
  //
  // what the lease does not cover: `sends` is several mails and the release is
  // all-or-nothing, so a failure partway through gives back the right to send
  // the ones that already went. a tipped gift with a tribute that dies on the
  // tribute mail re-sends both receipts on the retry. each carries the same
  // number it did the first time — `tax_receipt_id` and `tip_receipt_id` are
  // derived from the donation — so what is left is a duplicate email, not
  // another tax document the donor cannot reconcile against the first.
  try {
    await sends(don);
  } catch (e) {
    // the release is best-effort and the send failure is the one that has to
    // survive: letting a db error thrown here replace it puts the wrong
    // exception in sentry and loses the reason the donor never got the
    // receipt. reported separately because the lease then stays held until it
    // expires, which delays every later attempt at this donation's receipt.
    await release_receipt_send(don.id).catch((re) =>
      report_error(re, { donation_id: don.id, during: "receipt lease release" })
    );
    throw e;
  }

  // outside the try on purpose. inside it, a db failure on this write would
  // land in the catch and *release* the lease — handing the next delivery the
  // right to re-mail receipts that already went out: a duplicate receipt.
  // left here it throws with the lease still held, so nothing re-sends until
  // the expiry, and the mails that did go out stay sent exactly once.
  await stamp_sent(don.id);
}

/**
 * the mails are away and there is no unsend, so this write is the only thing
 * between the donor and a repeat of them once the lease expires.
 *
 * it is retried rather than attempted once because the whole exposure is a
 * transient db failure: smtp offers no idempotency key to dedupe a re-send
 * against, so nothing downstream can absorb one, and there is no atomic step
 * that covers "the mail left" and "the row knows" together. a db that refuses
 * every attempt is one where the redelivery cannot claim the row either, which
 * is the failure that closes itself.
 *
 * the span is sized against the failure this db actually has: the neon
 * websocket pool drops connections and the next query opens a fresh one, so
 * what has to be outlasted is a reconnect, not a blip. five attempts over
 * ~3.7s, well inside the function's budget.
 *
 * it still throws when it cannot write. the lease is left held on the way out
 * — releasing here is what would hand the next delivery the right to re-mail
 * — so the row stays claimed until it expires and the report is what says a
 * receipt went out that the donation does not know about.
 */
async function stamp_sent(donation_id: string, attempts = 5) {
  for (let i = 1; ; i++) {
    try {
      return await mark_receipt_sent(donation_id);
    } catch (e) {
      if (i === attempts) {
        report_error(e, { donation_id, during: "receipt sent stamp" });
        throw e;
      }
      await new Promise((r) =>
        setTimeout(r, Math.min(250 * 2 ** (i - 1), 2e3))
      );
    }
  }
}

/** a fund receipt's wait, scheduled by an earlier build. the payload is only
 * the id, so the donation is read again; the claim dedupes it against the
 * queue send. */
export async function handle_don_fund_receipt(p: IDonFundReceiptPayload) {
  const don = await donation_get(p.id);
  if (!don || is_reversed(don.status)) return;
  await handle_don_receipt(don);
}

async function sends(don: IDonation) {
  // the queued gift may lack the current recipient. read before sending so
  // a failed lookup can retry without repeating a receipt.
  const tribute = await donation_tribute_get(don.id);
  await send_receipts(don);

  // private message email
  if (don.from_private_msg_to_npo) {
    const adms = await npo_admins(+don.to_id).then((as) =>
      as.map((a) => a.email)
    );

    const data: dpm.IData = {
      id: don.id,
      amount: to_amount(
        don.amount.base,
        don.amount.base / don.upusd,
        don.currency
      ),
      date: to_pretty_utc(don.created_at),
      to_name: don.to_name,
      from: {
        first_name: from_full(don.from_name).fn || "Anonymous",
        full_name: don.from_name || "Anonymous",
      },
      message: don.from_private_msg_to_npo,
    };
    const { node, subject } = dpm.template(data);

    const res = await send_email_or_throw({ node, subject, to: adms });
    console.info("sent private message to npo admins:", res.id, don.id);
  }

  if (tribute?.notif_email && !tribute.notif_by_action) {
    const data: dtn.IData = {
      to_name: don.to_name,
      in_honor_of: tribute.name,
      notif_to_full_name: tribute.notif_fullname ?? "",
      from: {
        first_name: from_full(don.from_name).fn ?? "Anonymous",
        full_name: don.from_name ?? "Anonymous",
      },
      from_msg: tribute.notif_msg ?? "",
      amount: to_amount(
        don.amount.base,
        don.amount.base / don.upusd,
        don.currency
      ),
    };
    const { node, subject } = dtn.template(data);

    const res = await send_email_or_throw({
      node,
      to: [tribute.notif_email],
      subject,
    });
    console.info("sent tribute notification:", res.id, don.id);
  }
}
